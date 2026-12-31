package com.jellyfy.android

import android.Manifest
import android.annotation.SuppressLint
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.net.http.SslError
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.view.View
import android.view.inputmethod.InputMethodManager
import android.webkit.ConsoleMessage
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.SslErrorHandler
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.OptIn
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.lifecycleScope
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.HttpDataSource
import androidx.media3.session.MediaController
import androidx.media3.session.SessionCommand
import androidx.media3.session.SessionToken
import com.google.common.util.concurrent.ListenableFuture
import com.google.common.util.concurrent.MoreExecutors
import com.jellyfy.android.audio.AudioCacheHolder
import com.jellyfy.android.audio.JellyfyPlaybackService
import com.jellyfy.android.audio.NativeOfflineStore
import com.jellyfy.android.bridge.JellyfyJsBridge
import com.jellyfy.android.bridge.NativeAudioBridgeHandler
import com.jellyfy.android.update.ApkUpdater
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

@OptIn(UnstableApi::class)
class MainActivity : AppCompatActivity(), NativeAudioBridgeHandler {

    private lateinit var rootContainer: View
    private lateinit var webView: WebView
    private lateinit var loadingOverlay: LinearLayout
    private lateinit var loadingSubtitle: TextView
    private lateinit var setupOverlay: LinearLayout
    private lateinit var errorOverlay: LinearLayout
    private lateinit var serverUrlInput: EditText
    private lateinit var setupErrorText: TextView
    private lateinit var errorSubtitle: TextView

    private var controllerFuture: ListenableFuture<MediaController>? = null
    private var mediaController: MediaController? = null
    private val pendingControllerActions = ArrayDeque<(MediaController) -> Unit>()

    private var positionTickerJob: Job? = null
    private var loadWatchdogJob: Job? = null
    private var rootMountCheckJob: Job? = null
    private var configuredServerUrl: String = ""
    private var isPageReady: Boolean = false
    private var mainFrameLoadFailed: Boolean = false
    private var lastJsError: String? = null
    private lateinit var apkUpdater: ApkUpdater

    private val notificationPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { /* Permission result handled gracefully; playback still works */ }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        WindowCompat.setDecorFitsSystemWindows(window, true)
        window.statusBarColor = Color.parseColor("#090B10")
        window.navigationBarColor = Color.parseColor("#090B10")

        setContentView(R.layout.activity_main)

        rootContainer = findViewById(R.id.rootContainer)
        webView = findViewById(R.id.webView)
        loadingOverlay = findViewById(R.id.loadingOverlay)
        loadingSubtitle = findViewById(R.id.loadingSubtitle)
        setupOverlay = findViewById(R.id.setupOverlay)
        errorOverlay = findViewById(R.id.errorOverlay)
        serverUrlInput = findViewById(R.id.serverUrlInput)
        setupErrorText = findViewById(R.id.setupErrorText)
        errorSubtitle = findViewById(R.id.errorSubtitle)

        ViewCompat.setOnApplyWindowInsetsListener(rootContainer) { v, insets ->
            val sysBars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            v.setPadding(sysBars.left, sysBars.top, sysBars.right, sysBars.bottom)
            insets
        }

        findViewById<Button>(R.id.connectButton).setOnClickListener {
            handleServerSetupSubmit()
        }
        findViewById<Button>(R.id.retryButton).setOnClickListener {
            errorOverlay.visibility = View.GONE
            if (configuredServerUrl.isNotEmpty()) {
                loadConfiguredServer()
            } else {
                showServerSetup()
            }
        }
        findViewById<Button>(R.id.changeServerButton).setOnClickListener {
            errorOverlay.visibility = View.GONE
            loadingOverlay.visibility = View.GONE
            showServerSetup()
        }
        findViewById<Button>(R.id.loadingChangeServerButton).setOnClickListener {
            loadWatchdogJob?.cancel()
            rootMountCheckJob?.cancel()
            loadingOverlay.visibility = View.GONE
            showServerSetup()
        }

        apkUpdater = ApkUpdater(
            context = this,
            scope = lifecycleScope,
            isAllowedOrigin = { uri -> isAllowedServerOrigin(uri) },
            emitEvent = { payload -> emitJsEvent(payload) }
        )

        setupBackNavigation()
        setupWebView()
        clearStaleWebCacheOnAppUpgrade()
        apkUpdater.cleanupStaleFilesOnStartup()
        requestNotificationPermissionIfNeeded()
        connectMediaController()

        configuredServerUrl = loadSavedServerUrl()
        if (configuredServerUrl.isNotEmpty()) {
            loadConfiguredServer()
        } else {
            showServerSetup()
        }
    }

    override fun onResume() {
        super.onResume()
        startPositionTicker()
        emitStateSnapshot()
        apkUpdater.resumePendingInstallIfPermitted()
    }

    override fun onPause() {
        super.onPause()
        positionTickerJob?.cancel()
        positionTickerJob = null
    }

    override fun onDestroy() {
        positionTickerJob?.cancel()
        loadWatchdogJob?.cancel()
        rootMountCheckJob?.cancel()
        controllerFuture?.let { MediaController.releaseFuture(it) }
        controllerFuture = null
        mediaController = null
        webView.destroy()
        super.onDestroy()
    }

    private fun setupBackNavigation() {
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (setupOverlay.visibility == View.VISIBLE && configuredServerUrl.isNotEmpty()) {
                    setupOverlay.visibility = View.GONE
                    return
                }
                if (webView.canGoBack()) {
                    webView.goBack()
                } else {
                    // Minimize instead of finishing so Activity & WebView stay warm
                    moveTaskToBack(true)
                }
            }
        })
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun setupWebView() {
        webView.setBackgroundColor(Color.parseColor("#090B10"))
        val settings = webView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.databaseEnabled = true
        settings.mediaPlaybackRequiresUserGesture = false
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        settings.cacheMode = WebSettings.LOAD_DEFAULT
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        settings.userAgentString = "${settings.userAgentString} JellyfyAndroid/${BuildConfig.VERSION_NAME}"

        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, false)

        webView.addJavascriptInterface(JellyfyJsBridge(this), "JellyfyNativeAudio")
        webView.webChromeClient = object : WebChromeClient() {
            override fun onConsoleMessage(consoleMessage: ConsoleMessage?): Boolean {
                if (consoleMessage?.messageLevel() == ConsoleMessage.MessageLevel.ERROR) {
                    val msg = consoleMessage.message().orEmpty().trim()
                    if (msg.isNotEmpty()) {
                        lastJsError = msg.take(240)
                    }
                }
                return super.onConsoleMessage(consoleMessage)
            }
        }
        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(
                view: WebView?,
                request: WebResourceRequest?
            ): Boolean {
                val uri = request?.url ?: return false
                if (isAllowedServerOrigin(uri)) {
                    return false
                }
                // Open external links outside the privileged WebView
                if (uri.scheme == "https" || uri.scheme == "http") {
                    runCatching { startActivity(Intent(Intent.ACTION_VIEW, uri)) }
                }
                return true
            }

            override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                super.onPageStarted(view, url, favicon)
                if (url != null && !url.startsWith("chrome-error://")) {
                    mainFrameLoadFailed = false
                    lastJsError = null
                    errorOverlay.visibility = View.GONE
                }
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                loadWatchdogJob?.cancel()
                if (mainFrameLoadFailed || url == null || url.startsWith("chrome-error://") || url == "about:blank") {
                    loadingOverlay.visibility = View.GONE
                    return
                }
                isPageReady = true
                errorOverlay.visibility = View.GONE
                emitStateSnapshot()
                verifyAppMounted()
            }

            override fun onReceivedError(
                view: WebView?,
                request: WebResourceRequest?,
                error: WebResourceError?
            ) {
                super.onReceivedError(view, request, error)
                if (request?.isForMainFrame == true) {
                    val desc = error?.description?.toString().orEmpty()
                    val code = error?.errorCode
                    val detail = buildString {
                        if (desc.isNotBlank()) append(desc)
                        if (code != null) {
                            if (isNotEmpty()) append(" ")
                            append("(code $code)")
                        }
                    }
                    showLoadError(detail)
                }
            }

            override fun onReceivedHttpError(
                view: WebView?,
                request: WebResourceRequest?,
                errorResponse: WebResourceResponse?
            ) {
                super.onReceivedHttpError(view, request, errorResponse)
                val status = errorResponse?.statusCode ?: return
                if (request?.isForMainFrame == true && status >= 400) {
                    val reason = errorResponse.reasonPhrase.orEmpty()
                    showLoadError("HTTP $status $reason".trim())
                }
            }

            override fun onReceivedSslError(
                view: WebView?,
                handler: SslErrorHandler?,
                error: SslError?
            ) {
                handler?.cancel()
                val code = error?.primaryError
                showLoadError("Ошибка SSL-сертификата (code $code)")
            }

            override fun onRenderProcessGone(
                view: WebView?,
                detail: RenderProcessGoneDetail?
            ): Boolean {
                showLoadError("WebView остановлен системой")
                return true
            }
        }
    }

    private fun showLoadError(detail: String) {
        mainFrameLoadFailed = true
        isPageReady = false
        loadWatchdogJob?.cancel()
        rootMountCheckJob?.cancel()
        loadingOverlay.visibility = View.GONE
        errorSubtitle.text = buildString {
            append(getString(R.string.error_subtitle))
            if (configuredServerUrl.isNotEmpty()) {
                append("\n")
                append(configuredServerUrl)
            }
            if (detail.isNotBlank()) {
                append("\n(")
                append(detail)
                append(")")
            }
        }
        errorOverlay.visibility = View.VISIBLE
    }

    private fun verifyAppMounted() {
        rootMountCheckJob?.cancel()
        rootMountCheckJob = lifecycleScope.launch {
            // Poll briefly until React renders into #root (up to 6s)
            repeat(20) { attempt ->
                if (mainFrameLoadFailed || isDestroyed) return@launch
                var mounted = false
                webView.evaluateJavascript(
                    "(function(){var r=document.getElementById('root');return r && r.childElementCount > 0 ? '1' : '0';})();"
                ) { result ->
                    if (result == "\"1\"" || result == "1") {
                        mounted = true
                        loadingOverlay.visibility = View.GONE
                    }
                }
                delay(if (attempt == 0) 150L else 300L)
                if (mounted) return@launch
            }
            // If #root is still empty after 6 seconds, surface diagnostic info instead of a black screen
            if (!mainFrameLoadFailed && !isDestroyed && loadingOverlay.visibility == View.VISIBLE) {
                val jsInfo = lastJsError?.let { "JS: $it" } ?: "Страница не отрендерилась (пустой #root)"
                showLoadError(jsInfo)
            }
        }
    }

    private fun clearStaleWebCacheOnAppUpgrade() {
        val prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
        val lastVer = prefs.getInt(KEY_LAST_VERSION_CODE, 0)
        if (lastVer != BuildConfig.VERSION_CODE) {
            runCatching { webView.clearCache(true) }
            prefs.edit().putInt(KEY_LAST_VERSION_CODE, BuildConfig.VERSION_CODE).apply()
        }
    }

    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) {
                notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
    }

    private fun connectMediaController() {
        val sessionToken = SessionToken(
            this,
            ComponentName(this, JellyfyPlaybackService::class.java)
        )
        val future = MediaController.Builder(this, sessionToken).buildAsync()
        controllerFuture = future
        future.addListener({
            val controller = runCatching { future.get() }.getOrNull() ?: return@addListener
            mediaController = controller
            controller.addListener(playerListener)

            while (pendingControllerActions.isNotEmpty()) {
                val action = pendingControllerActions.removeFirst()
                runCatching { action(controller) }
            }
            emitStateSnapshot()
        }, MoreExecutors.directExecutor())
    }

    private val playerListener = object : Player.Listener {
        override fun onIsPlayingChanged(isPlaying: Boolean) {
            emitStateSnapshot()
        }

        override fun onPlaybackStateChanged(playbackState: Int) {
            emitStateSnapshot()
            val c = mediaController ?: return
            if (playbackState == Player.STATE_ENDED && c.repeatMode == Player.REPEAT_MODE_OFF) {
                emitJsEvent(JSONObject().apply {
                    put("type", "queueEnded")
                })
            }
        }

        override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
            val c = mediaController ?: return
            val trackId = mediaItem?.mediaId?.toLongOrNull() ?: return
            val durationSec = resolveDurationSec(c)
            emitJsEvent(JSONObject().apply {
                put("type", "trackChanged")
                put("currentIndex", c.currentMediaItemIndex)
                put("trackId", trackId)
                put("duration", durationSec)
                put("isPlaying", c.playWhenReady)
            })
            emitStateSnapshot()
        }

        override fun onRepeatModeChanged(repeatMode: Int) {
            emitStateSnapshot()
        }

        override fun onPlayerError(error: PlaybackException) {
            val c = mediaController
            val trackId = c?.currentMediaItem?.mediaId?.toLongOrNull() ?: 0L
            val httpStatus = (error.cause as? HttpDataSource.InvalidResponseCodeException)?.responseCode
            emitJsEvent(JSONObject().apply {
                put("type", "error")
                put("trackId", trackId)
                put("message", error.message ?: "Playback error")
                if (httpStatus != null) {
                    put("httpStatus", httpStatus)
                }
            })
            emitStateSnapshot()
        }
    }

    private fun startPositionTicker() {
        positionTickerJob?.cancel()
        positionTickerJob = lifecycleScope.launch {
            while (isActive) {
                val c = mediaController
                if (c != null && c.mediaItemCount > 0 && (c.isPlaying || c.playbackState == Player.STATE_BUFFERING)) {
                    emitStateSnapshot()
                }
                delay(500L)
            }
        }
    }

    private fun resolveDurationSec(c: MediaController): Double {
        val durMs = c.duration
        if (durMs != C.TIME_UNSET && durMs > 0) {
            return durMs / 1000.0
        }
        val extraMs = c.currentMediaItem?.mediaMetadata?.extras?.getLong("jellyfy_duration_ms", 0L) ?: 0L
        return if (extraMs > 0) extraMs / 1000.0 else 0.0
    }

    private fun emitStateSnapshot() {
        val c = mediaController ?: return
        val hasMedia = c.mediaItemCount > 0 && c.currentMediaItem != null
        val trackId = c.currentMediaItem?.mediaId?.toLongOrNull() ?: 0L
        val repeatStr = when (c.repeatMode) {
            Player.REPEAT_MODE_ONE -> "one"
            Player.REPEAT_MODE_ALL -> "all"
            else -> "off"
        }
        val payload = JSONObject().apply {
            put("type", "state")
            put("hasMedia", hasMedia)
            put("isPlaying", c.isPlaying || (c.playWhenReady && c.playbackState == Player.STATE_BUFFERING))
            put("isBuffering", c.playbackState == Player.STATE_BUFFERING)
            put("currentTime", (c.currentPosition.coerceAtLeast(0L)) / 1000.0)
            put("duration", resolveDurationSec(c))
            put("bufferedEnd", (c.bufferedPosition.coerceAtLeast(0L)) / 1000.0)
            put("currentIndex", c.currentMediaItemIndex.coerceAtLeast(0))
            put("trackId", trackId)
            put("repeatMode", repeatStr)
            val estKbps = AudioCacheHolder.getEstimatedBitrateKbps()
            if (estKbps > 0) {
                put("estimatedKbps", estKbps)
            }
        }
        emitJsEvent(payload)
    }

    private fun emitJsEvent(payload: JSONObject, allowBeforePageFinished: Boolean = false) {
        if (!isPageReady && (!allowBeforePageFinished || mainFrameLoadFailed)) return
        val escaped = JSONObject.quote(payload.toString())
        runOnUiThread {
            if (!isDestroyed) {
                webView.evaluateJavascript(
                    "window.__jellyfyNativeEvent && window.__jellyfyNativeEvent($escaped);",
                    null
                )
            }
        }
    }

    private fun withTrustedController(ensureForeground: Boolean = false, block: (MediaController) -> Unit) {
        runOnUiThread {
            val currentUrl = webView.url?.let { runCatching { Uri.parse(it) }.getOrNull() }
            if (currentUrl == null || !isAllowedServerOrigin(currentUrl)) {
                return@runOnUiThread
            }
            if (ensureForeground) {
                runCatching {
                    val intent = Intent(this, JellyfyPlaybackService::class.java).apply {
                        action = JellyfyPlaybackService.ACTION_PROMOTE_FOREGROUND
                    }
                    ContextCompat.startForegroundService(this, intent)
                }
            }
            val c = mediaController
            if (c != null) {
                block(c)
            } else {
                pendingControllerActions.addLast(block)
            }
        }
    }

    // === NativeAudioBridgeHandler implementations ===

    override fun onBridgeSetQueue(payloadJson: String) {
        val autoPlay = runCatching { JSONObject(payloadJson).optBoolean("autoPlay", true) }.getOrDefault(true)
        withTrustedController(ensureForeground = autoPlay) { c ->
            val args = Bundle().apply {
                putString(JellyfyPlaybackService.ARG_JSON, payloadJson)
            }
            c.sendCustomCommand(SessionCommand(JellyfyPlaybackService.CMD_SET_QUEUE, Bundle.EMPTY), args)
        }
    }

    override fun onBridgeUpdateQueue(payloadJson: String) {
        withTrustedController { c ->
            val args = Bundle().apply {
                putString(JellyfyPlaybackService.ARG_JSON, payloadJson)
            }
            c.sendCustomCommand(SessionCommand(JellyfyPlaybackService.CMD_UPDATE_QUEUE, Bundle.EMPTY), args)
        }
    }

    override fun onBridgePlay() {
        withTrustedController(ensureForeground = true) { c ->
            c.play()
        }
    }

    override fun onBridgePause() {
        withTrustedController { c ->
            c.pause()
        }
    }

    override fun onBridgeStop() {
        withTrustedController { c ->
            c.sendCustomCommand(SessionCommand(JellyfyPlaybackService.CMD_STOP_PLAYBACK, Bundle.EMPTY), Bundle.EMPTY)
        }
    }

    override fun onBridgeSeekTo(positionMs: Long) {
        withTrustedController { c ->
            c.seekTo(positionMs.coerceAtLeast(0L))
            emitStateSnapshot()
        }
    }

    override fun onBridgeNext() {
        withTrustedController(ensureForeground = true) { c ->
            if (c.hasNextMediaItem()) {
                c.seekToNextMediaItem()
                c.play()
            }
        }
    }

    override fun onBridgePrev() {
        withTrustedController(ensureForeground = true) { c ->
            if (c.currentPosition > 3_000L) {
                c.seekTo(0L)
            } else if (c.hasPreviousMediaItem()) {
                c.seekToPreviousMediaItem()
                c.play()
            } else {
                c.seekTo(0L)
            }
        }
    }

    override fun onBridgeSetRepeatMode(mode: String) {
        withTrustedController { c ->
            c.repeatMode = when (mode) {
                "one" -> Player.REPEAT_MODE_ONE
                "all" -> Player.REPEAT_MODE_ALL
                else -> Player.REPEAT_MODE_OFF
            }
        }
    }

    override fun onBridgeSetVolume(volume: Float) {
        withTrustedController { c ->
            c.volume = volume.coerceIn(0f, 1f)
        }
    }

    override fun onBridgeSetEqualizer(bandsJson: String, normalizerEnabled: Boolean) {
        withTrustedController { c ->
            val args = Bundle().apply {
                putString(JellyfyPlaybackService.ARG_BANDS_JSON, bandsJson)
                putBoolean(JellyfyPlaybackService.ARG_NORMALIZER, normalizerEnabled)
            }
            c.sendCustomCommand(SessionCommand(JellyfyPlaybackService.CMD_SET_EQUALIZER, Bundle.EMPTY), args)
        }
    }

    override fun onBridgeRequestStateSync() {
        withTrustedController {
            emitStateSnapshot()
        }
    }

    override fun onBridgeOpenServerSettings() {
        runOnUiThread {
            val currentUrl = webView.url?.let { runCatching { Uri.parse(it) }.getOrNull() }
            if (currentUrl != null && isAllowedServerOrigin(currentUrl)) {
                showServerSetup()
            }
        }
    }

    override fun onBridgeIsIgnoringBatteryOptimizations(): Boolean {
        val pm = getSystemService(PowerManager::class.java) ?: return false
        return pm.isIgnoringBatteryOptimizations(packageName)
    }

    @SuppressLint("BatteryLife")
    override fun onBridgeRequestIgnoreBatteryOptimizations() {
        runOnUiThread {
            val currentUrl = webView.url?.let { runCatching { Uri.parse(it) }.getOrNull() }
            if (currentUrl == null || !isAllowedServerOrigin(currentUrl)) {
                return@runOnUiThread
            }
            val pm = getSystemService(PowerManager::class.java)
            if (pm != null && pm.isIgnoringBatteryOptimizations(packageName)) {
                return@runOnUiThread
            }
            val directIntent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                data = Uri.parse("package:$packageName")
            }
            val launched = runCatching {
                startActivity(directIntent)
                true
            }.getOrDefault(false)
            if (!launched) {
                runCatching {
                    startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
                }
            }
        }
    }

    override fun onBridgeCanInstallPackages(): Boolean {
        return apkUpdater.canRequestPackageInstalls()
    }

    override fun onBridgeInstallUpdate(payloadJson: String) {
        runOnUiThread {
            val currentUrl = webView.url?.let { runCatching { Uri.parse(it) }.getOrNull() }
            if (currentUrl == null || !isAllowedServerOrigin(currentUrl)) {
                return@runOnUiThread
            }
            val obj = runCatching { JSONObject(payloadJson) }.getOrNull() ?: return@runOnUiThread
            val downloadUrl = obj.optString("downloadUrl", "").trim()
            val sha256 = obj.optString("sha256", "").trim()
            val versionCode = obj.optInt("versionCode", 0)
            val versionName = obj.optString("versionName", "").trim()
            val token = obj.optString("token", "").trim()
            apkUpdater.startUpdate(
                downloadUrl = downloadUrl,
                expectedSha256 = sha256,
                targetVersionCode = versionCode,
                targetVersionName = versionName,
                authToken = token
            )
        }
    }

    override fun onBridgeCancelUpdateDownload() {
        runOnUiThread {
            val currentUrl = webView.url?.let { runCatching { Uri.parse(it) }.getOrNull() }
            if (currentUrl == null || !isAllowedServerOrigin(currentUrl)) {
                return@runOnUiThread
            }
            apkUpdater.cancelDownload()
        }
    }

    override fun onBridgeCacheOfflineTrack(
        requestId: String,
        trackId: Long,
        streamUrl: String,
        token: String
    ) {
        runOnUiThread {
            val currentUrl = webView.url?.let { runCatching { Uri.parse(it) }.getOrNull() }
            if (currentUrl == null || !isAllowedServerOrigin(currentUrl)) {
                emitJsEvent(
                    JSONObject().apply {
                        put("type", "offlineTrackResult")
                        put("requestId", requestId)
                        put("trackId", trackId)
                        put("ok", false)
                    },
                    allowBeforePageFinished = true
                )
                return@runOnUiThread
            }
            lifecycleScope.launch(Dispatchers.IO) {
                val ok = NativeOfflineStore.downloadTrack(
                    context = applicationContext,
                    requestId = requestId,
                    trackId = trackId,
                    streamUrl = streamUrl,
                    token = token,
                    isAllowedOrigin = { uri -> isAllowedServerOrigin(uri) }
                )
                emitJsEvent(
                    JSONObject().apply {
                        put("type", "offlineTrackResult")
                        put("requestId", requestId)
                        put("trackId", trackId)
                        put("ok", ok)
                    },
                    allowBeforePageFinished = true
                )
            }
        }
    }

    override fun onBridgeCancelOfflineTrack(requestId: String) {
        NativeOfflineStore.cancelDownload(requestId)
    }

    override fun onBridgeRemoveOfflineTrack(trackId: Long) {
        runOnUiThread {
            val currentUrl = webView.url?.let { runCatching { Uri.parse(it) }.getOrNull() }
            if (currentUrl == null || !isAllowedServerOrigin(currentUrl)) return@runOnUiThread
            lifecycleScope.launch(Dispatchers.IO) {
                NativeOfflineStore.removeTrack(applicationContext, trackId)
            }
        }
    }

    override fun onBridgeClearOfflineTracks() {
        runOnUiThread {
            val currentUrl = webView.url?.let { runCatching { Uri.parse(it) }.getOrNull() }
            if (currentUrl == null || !isAllowedServerOrigin(currentUrl)) return@runOnUiThread
            lifecycleScope.launch(Dispatchers.IO) {
                NativeOfflineStore.clearAll(applicationContext)
            }
        }
    }

    override fun onBridgeIsTrackCachedOffline(trackId: Long): Boolean {
        return NativeOfflineStore.hasTrack(applicationContext, trackId)
    }

    override fun onBridgeGetOfflineCachedTrackIds(): String {
        val ids = NativeOfflineStore.getCachedTrackIds(applicationContext)
        val arr = JSONArray()
        for (id in ids) arr.put(id)
        return arr.toString()
    }

    // === Server URL Management ===

    private fun loadSavedServerUrl(): String {
        val prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
        val saved = prefs.getString(KEY_SERVER_URL, "").orEmpty().trim().trimEnd('/')
        if (saved.isNotEmpty() && isValidServerUrl(saved)) {
            return saved
        }
        val builtIn = BuildConfig.DEFAULT_SERVER_URL.trim().trimEnd('/')
        if (builtIn.isNotEmpty() && isValidServerUrl(builtIn)) {
            return builtIn
        }
        return ""
    }

    private fun showServerSetup() {
        loadWatchdogJob?.cancel()
        rootMountCheckJob?.cancel()
        loadingOverlay.visibility = View.GONE
        errorOverlay.visibility = View.GONE
        serverUrlInput.setText(configuredServerUrl)
        setupErrorText.visibility = View.GONE
        setupOverlay.visibility = View.VISIBLE
    }

    private fun handleServerSetupSubmit() {
        val raw = serverUrlInput.text?.toString().orEmpty().trim().trimEnd('/')
        if (!isValidServerUrl(raw)) {
            setupErrorText.text = "Укажите корректный HTTPS-адрес (например, https://server.ts.net:10443)"
            setupErrorText.visibility = View.VISIBLE
            return
        }
        setupErrorText.visibility = View.GONE
        runCatching {
            val imm = getSystemService(InputMethodManager::class.java)
            imm?.hideSoftInputFromWindow(serverUrlInput.windowToken, 0)
        }
        configuredServerUrl = raw
        getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
            .edit()
            .putString(KEY_SERVER_URL, raw)
            .apply()
        setupOverlay.visibility = View.GONE
        loadConfiguredServer()
    }

    private fun loadConfiguredServer() {
        mainFrameLoadFailed = false
        lastJsError = null
        isPageReady = false
        errorOverlay.visibility = View.GONE
        loadingSubtitle.text = "${getString(R.string.loading_server)}\n$configuredServerUrl"
        loadingOverlay.visibility = View.VISIBLE

        loadWatchdogJob?.cancel()
        rootMountCheckJob?.cancel()
        loadWatchdogJob = lifecycleScope.launch {
            delay(20_000L)
            if (!isPageReady && !mainFrameLoadFailed && !isDestroyed) {
                showLoadError("Таймаут подключения (20 сек)")
            }
        }

        webView.loadUrl(configuredServerUrl)
    }

    private fun isValidServerUrl(url: String): Boolean {
        val uri = runCatching { Uri.parse(url) }.getOrNull() ?: return false
        val scheme = uri.scheme?.lowercase() ?: return false
        val host = uri.host?.lowercase() ?: return false
        return scheme == "https" && host.isNotBlank() && !host.contains(" ")
    }

    private fun isAllowedServerOrigin(uri: Uri): Boolean {
        if (configuredServerUrl.isEmpty()) return false
        val serverUri = runCatching { Uri.parse(configuredServerUrl) }.getOrNull() ?: return false
        val uriPort = if (uri.port > 0) uri.port else defaultPortForScheme(uri.scheme)
        val serverPort = if (serverUri.port > 0) serverUri.port else defaultPortForScheme(serverUri.scheme)
        return uri.scheme.equals(serverUri.scheme, ignoreCase = true) &&
            uri.host.equals(serverUri.host, ignoreCase = true) &&
            uriPort == serverPort
    }

    private fun defaultPortForScheme(scheme: String?): Int {
        return when (scheme?.lowercase()) {
            "https" -> 443
            "http" -> 80
            else -> -1
        }
    }

    companion object {
        private const val PREFS_NAME = "jellyfy_android_prefs"
        private const val KEY_SERVER_URL = "server_url"
        private const val KEY_LAST_VERSION_CODE = "last_version_code"
    }
}
