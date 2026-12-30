package com.jellyfy.android.audio

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import androidx.annotation.OptIn
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.cache.CacheWriter
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.upstream.BandwidthMeter
import androidx.media3.exoplayer.upstream.DefaultBandwidthMeter
import androidx.media3.session.CommandButton
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import androidx.media3.session.MediaStyleNotificationHelper
import androidx.media3.session.SessionCommand
import androidx.media3.session.SessionResult
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import com.jellyfy.android.MainActivity
import com.jellyfy.android.R
import okhttp3.Request
import org.json.JSONArray
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

@OptIn(UnstableApi::class)
class JellyfyPlaybackService : MediaSessionService() {

    private lateinit var player: ExoPlayer
    private var bandwidthMeter: DefaultBandwidthMeter? = null
    private var mediaSession: MediaSession? = null
    private val dsp = NativeAudioDsp()
    private val mainHandler = Handler(Looper.getMainLooper())
    private val artworkExecutor = Executors.newSingleThreadExecutor()
    private val preloadExecutor = Executors.newSingleThreadExecutor()
    private val preloadGeneration = AtomicInteger(0)
    private val activeCacheWriterRef = AtomicReference<CacheWriter?>(null)
    private var pendingPreloadRunnable: Runnable? = null

    @Volatile
    private var userRequestedClose = false

    @Volatile
    private var isForegroundActive = false

    @Volatile
    private var isCurrentTrackBufferHealthy = false

    @Volatile
    private var cachedArtworkUrl: String = ""

    @Volatile
    private var cachedArtworkBitmap: Bitmap? = null

    private val bandwidthListener = BandwidthMeter.EventListener { _, bytesTransferred, bitrateEstimate ->
        if (bytesTransferred >= 16_384L && bitrateEstimate > 0L) {
            AudioCacheHolder.updateEstimatedBitrate(bitrateEstimate)
        }
    }

    override fun onCreate() {
        super.onCreate()

        AudioCacheHolder.init(this)
        ensureNotificationChannel()

        val loadControl = DefaultLoadControl.Builder()
            .setBufferDurationsMs(
                /* minBufferMs = */ 25_000,
                /* maxBufferMs = */ 90_000,
                /* bufferForPlaybackMs = */ 1_500,
                /* bufferForPlaybackAfterRebufferMs = */ 3_000
            )
            .setPrioritizeTimeOverSizeThresholds(true)
            .build()

        val audioAttributes = AudioAttributes.Builder()
            .setUsage(C.USAGE_MEDIA)
            .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
            .build()

        val mediaSourceFactory = DefaultMediaSourceFactory(this)
            .setDataSourceFactory(AudioCacheHolder.buildDataSourceFactory(this))

        val meter = DefaultBandwidthMeter.Builder(this).build().also {
            it.addEventListener(mainHandler, bandwidthListener)
            bandwidthMeter = it
        }

        player = ExoPlayer.Builder(this)
            .setMediaSourceFactory(mediaSourceFactory)
            .setLoadControl(loadControl)
            .setBandwidthMeter(meter)
            .setAudioAttributes(audioAttributes, /* handleAudioFocus = */ true)
            .setHandleAudioBecomingNoisy(true)
            .setWakeMode(C.WAKE_MODE_NETWORK)
            .build()

        player.addListener(object : Player.Listener {
            override fun onAudioSessionIdChanged(audioSessionId: Int) {
                dsp.attachToSession(audioSessionId)
            }

            override fun onIsPlayingChanged(isPlaying: Boolean) {
                if (isPlaying) {
                    userRequestedClose = false
                    dsp.attachToSession(player.audioSessionId)
                    scheduleUpcomingPreload(delayMs = 2_500L)
                }
                refreshPersistentNotification(forceStartForeground = isPlaying)
            }

            override fun onPlaybackStateChanged(playbackState: Int) {
                isCurrentTrackBufferHealthy = playbackState == Player.STATE_READY
                if (playbackState == Player.STATE_READY && player.playWhenReady) {
                    scheduleUpcomingPreload(delayMs = 1_500L)
                }
                refreshPersistentNotification(forceStartForeground = false)
            }

            override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
                maybeLoadArtwork(mediaItem?.mediaMetadata?.artworkUri?.toString().orEmpty())
                refreshPersistentNotification(forceStartForeground = false)
                scheduleUpcomingPreload(delayMs = 2_000L)
            }

            override fun onMediaMetadataChanged(mediaMetadata: MediaMetadata) {
                maybeLoadArtwork(mediaMetadata.artworkUri?.toString().orEmpty())
                refreshPersistentNotification(forceStartForeground = false)
            }
        })

        val openAppIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val sessionActivityIntent = PendingIntent.getActivity(
            this,
            0,
            openAppIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val closeButton = CommandButton.Builder()
            .setDisplayName(getString(R.string.notification_close))
            .setIconResId(R.drawable.ic_close_notification)
            .setSessionCommand(SessionCommand(CMD_CLOSE_PLAYER, Bundle.EMPTY))
            .build()

        mediaSession = MediaSession.Builder(this, player)
            .setSessionActivity(sessionActivityIntent)
            .setCallback(JellyfySessionCallback())
            .setCustomLayout(listOf(closeButton))
            .build()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_PREV -> {
                if (player.currentPosition > 3_000L) {
                    player.seekTo(0L)
                } else if (player.hasPreviousMediaItem()) {
                    player.seekToPreviousMediaItem()
                } else {
                    player.seekTo(0L)
                }
                refreshPersistentNotification(forceStartForeground = false)
            }
            ACTION_PLAY_PAUSE -> {
                if (player.isPlaying) {
                    player.pause()
                } else {
                    userRequestedClose = false
                    player.play()
                }
                refreshPersistentNotification(forceStartForeground = player.playWhenReady)
            }
            ACTION_NEXT -> {
                if (player.hasNextMediaItem()) {
                    player.seekToNextMediaItem()
                }
                refreshPersistentNotification(forceStartForeground = false)
            }
            ACTION_CLOSE -> {
                stopPlaybackAndShutdown()
                return START_NOT_STICKY
            }
            ACTION_PROMOTE_FOREGROUND -> {
                userRequestedClose = false
                refreshPersistentNotification(forceStartForeground = true)
            }
            else -> {
                // Route MEDIA_BUTTON / Bluetooth hardware intents into MediaSessionService
                super.onStartCommand(intent, flags, startId)
                if (!userRequestedClose && (isForegroundActive || player.mediaItemCount > 0)) {
                    refreshPersistentNotification(forceStartForeground = !isForegroundActive)
                }
            }
        }
        return START_STICKY
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? {
        return mediaSession
    }

    /**
     * Intentionally bypasses Media3's default MediaNotificationManager which calls
     * stopForeground(STOP_FOREGROUND_DETACH) on pause (causing Android LMKD/Doze to kill
     * the process 2-3 minutes after pausing).
     *
     * Instead, we manage the MediaStyle foreground notification directly and NEVER call
     * stopForeground until the user explicitly closes the app (Recents swipe or Close action).
     */
    override fun onUpdateNotification(
        session: MediaSession,
        startInForegroundRequired: Boolean
    ) {
        refreshPersistentNotification(forceStartForeground = startInForegroundRequired)
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        // User explicitly swiped the app away from Recent Apps -> stop cleanly
        stopPlaybackAndShutdown()
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        cancelActivePreload()
        preloadExecutor.shutdownNow()
        artworkExecutor.shutdownNow()
        bandwidthMeter?.removeEventListener(bandwidthListener)
        bandwidthMeter = null
        dsp.release()
        mediaSession?.run {
            player.release()
            release()
        }
        mediaSession = null
        super.onDestroy()
    }

    private fun cancelActivePreload() {
        preloadGeneration.incrementAndGet()
        pendingPreloadRunnable?.let { mainHandler.removeCallbacks(it) }
        pendingPreloadRunnable = null
        activeCacheWriterRef.getAndSet(null)?.let { writer ->
            runCatching { writer.cancel() }
        }
    }

    /**
     * Preloads +1..+2 upcoming queue tracks directly into ExoPlayer's SimpleCache at the exact
     * queue URL (zero quality downgrade) once the active track is ready, yielding immediately
     * if the user skips tracks or closes playback.
     */
    private fun scheduleUpcomingPreload(delayMs: Long) {
        if (userRequestedClose) return
        val gen = preloadGeneration.incrementAndGet()
        pendingPreloadRunnable?.let { mainHandler.removeCallbacks(it) }
        activeCacheWriterRef.getAndSet(null)?.let { writer ->
            runCatching { writer.cancel() }
        }

        val task = Runnable {
            pendingPreloadRunnable = null
            if (gen != preloadGeneration.get() || userRequestedClose) return@Runnable
            if (!player.playWhenReady || player.mediaItemCount <= 1) return@Runnable

            val curIdx = player.currentMediaItemIndex
            if (curIdx < 0) return@Runnable

            // Wait until the current track has buffered ahead before using WAN bandwidth for lookahead
            val bufferedAheadMs = (player.bufferedPosition - player.currentPosition).coerceAtLeast(0L)
            if (player.playbackState != Player.STATE_READY || (bufferedAheadMs < 8_000L && player.bufferedPercentage < 35)) {
                if (gen == preloadGeneration.get()) {
                    scheduleUpcomingPreload(delayMs = 2_000L)
                }
                return@Runnable
            }

            val candidates = ArrayList<Pair<Long, android.net.Uri>>(2)
            val total = player.mediaItemCount
            for (offset in 1..2) {
                val targetIdx = when {
                    curIdx + offset < total -> curIdx + offset
                    player.repeatMode == Player.REPEAT_MODE_ALL && total > 1 -> (curIdx + offset) % total
                    else -> -1
                }
                if (targetIdx < 0 || targetIdx == curIdx) continue
                val item = player.getMediaItemAt(targetIdx)
                val uri = item.localConfiguration?.uri ?: continue
                val scheme = uri.scheme?.lowercase() ?: continue
                if (scheme != "http" && scheme != "https") continue
                val trackId = item.mediaId.toLongOrNull() ?: AudioCacheHolder.extractTrackIdFromUri(uri)
                if (candidates.none { it.second == uri }) {
                    candidates.add(trackId to uri)
                }
            }

            if (candidates.isEmpty()) return@Runnable

            preloadExecutor.execute {
                val cache = AudioCacheHolder.getSimpleCache(applicationContext) ?: return@execute
                for ((trackId, uri) in candidates) {
                    if (gen != preloadGeneration.get() || userRequestedClose) break
                    if (trackId > 0L && NativeOfflineStore.hasTrack(applicationContext, trackId)) {
                        continue
                    }
                    val cacheKey = uri.toString()
                    val alreadyCachedBytes = runCatching {
                        cache.getCachedBytes(cacheKey, 0L, Long.MAX_VALUE)
                    }.getOrDefault(0L)
                    if (alreadyCachedBytes >= 256L * 1024L) {
                        continue
                    }

                    val cacheDataSource = AudioCacheHolder.buildPreloadCacheDataSource(applicationContext)
                        ?: break
                    val dataSpec = DataSpec.Builder()
                        .setUri(uri)
                        .setKey(cacheKey)
                        .build()
                    val writer = CacheWriter(cacheDataSource, dataSpec, null, null)
                    activeCacheWriterRef.set(writer)
                    try {
                        if (gen == preloadGeneration.get() && !userRequestedClose) {
                            writer.cache()
                        }
                    } catch (_: Exception) {
                        // Cancellation or transient network error — non-fatal
                    } finally {
                        activeCacheWriterRef.compareAndSet(writer, null)
                    }
                }
            }
        }
        pendingPreloadRunnable = task
        mainHandler.postDelayed(task, delayMs)
    }

    private fun ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(NotificationManager::class.java) ?: return
            if (nm.getNotificationChannel(NOTIFICATION_CHANNEL_ID) == null) {
                val channel = NotificationChannel(
                    NOTIFICATION_CHANNEL_ID,
                    "Воспроизведение Jellyfy",
                    NotificationManager.IMPORTANCE_LOW
                ).apply {
                    description = "Управление плеером и удержание процесса в фоне"
                    setShowBadge(false)
                    lockscreenVisibility = Notification.VISIBILITY_PUBLIC
                }
                nm.createNotificationChannel(channel)
            }
        }
    }

    private fun refreshPersistentNotification(forceStartForeground: Boolean) {
        val session = mediaSession ?: return
        if (userRequestedClose) {
            detachAndCancelNotification()
            return
        }

        val hasMedia = player.mediaItemCount > 0 && player.currentMediaItem != null
        if (!hasMedia && !forceStartForeground && !isForegroundActive) {
            return
        }

        val notification = buildMediaNotification(session)

        if (!isForegroundActive || forceStartForeground) {
            val started = runCatching {
                ServiceCompat.startForeground(
                    this,
                    NOTIFICATION_ID,
                    notification,
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
                    } else {
                        0
                    }
                )
                isForegroundActive = true
                true
            }.getOrDefault(false)

            if (!started) {
                // Fallback if called from restricted background state
                runCatching {
                    NotificationManagerCompat.from(this).notify(NOTIFICATION_ID, notification)
                }
            }
        } else {
            // Update active foreground notification in-place WITHOUT EVER calling stopForeground!
            runCatching {
                NotificationManagerCompat.from(this).notify(NOTIFICATION_ID, notification)
            }
        }
    }

    private fun buildMediaNotification(session: MediaSession): Notification {
        val meta = player.currentMediaItem?.mediaMetadata
        val title = meta?.title?.toString()?.takeIf { it.isNotBlank() } ?: getString(R.string.app_name)
        val artist = meta?.artist?.toString()?.takeIf { it.isNotBlank() } ?: "Пауза"
        val isPlayingNow = player.isPlaying || (player.playWhenReady && player.playbackState == Player.STATE_BUFFERING)

        val openAppIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val contentIntent = PendingIntent.getActivity(
            this,
            10,
            openAppIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val prevAction = NotificationCompat.Action(
            R.drawable.ic_skip_previous,
            "Предыдущий",
            serviceActionPendingIntent(ACTION_PREV, 11)
        )
        val playPauseAction = NotificationCompat.Action(
            if (isPlayingNow) R.drawable.ic_pause else R.drawable.ic_play,
            if (isPlayingNow) "Пауза" else "Воспроизвести",
            serviceActionPendingIntent(ACTION_PLAY_PAUSE, 12)
        )
        val nextAction = NotificationCompat.Action(
            R.drawable.ic_skip_next,
            "Следующий",
            serviceActionPendingIntent(ACTION_NEXT, 13)
        )
        val closeAction = NotificationCompat.Action(
            R.drawable.ic_close_notification,
            getString(R.string.notification_close),
            serviceActionPendingIntent(ACTION_CLOSE, 14)
        )

        val builder = NotificationCompat.Builder(this, NOTIFICATION_CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notification_music)
            .setContentTitle(title)
            .setContentText(artist)
            .setContentIntent(contentIntent)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setCategory(NotificationCompat.CATEGORY_TRANSPORT)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setOngoing(true)
            .addAction(prevAction)
            .addAction(playPauseAction)
            .addAction(nextAction)
            .addAction(closeAction)
            .setStyle(
                MediaStyleNotificationHelper.MediaStyle(session)
                    .setShowActionsInCompactView(0, 1, 2)
            )

        val artUrl = meta?.artworkUri?.toString().orEmpty()
        if (artUrl.isNotEmpty() && artUrl == cachedArtworkUrl && cachedArtworkBitmap != null) {
            builder.setLargeIcon(cachedArtworkBitmap)
        }

        return builder.build()
    }

    private fun serviceActionPendingIntent(action: String, requestCode: Int): PendingIntent {
        val intent = Intent(this, JellyfyPlaybackService::class.java).apply {
            this.action = action
        }
        return PendingIntent.getService(
            this,
            requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    private fun maybeLoadArtwork(url: String) {
        if (url.isBlank() || url == cachedArtworkUrl) return
        if (!url.startsWith("https://") && !url.startsWith("http://")) return
        cachedArtworkUrl = url
        cachedArtworkBitmap = null

        artworkExecutor.execute {
            val bmp = runCatching {
                val req = Request.Builder().url(url).build()
                AudioCacheHolder.getOkHttpClient().newCall(req).execute().use { resp ->
                    if (!resp.isSuccessful) return@use null
                    val bytes = resp.body?.bytes() ?: return@use null
                    BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
                }
            }.getOrNull()

            if (bmp != null && url == cachedArtworkUrl) {
                cachedArtworkBitmap = bmp
                mainHandler.post {
                    if (!userRequestedClose && player.mediaItemCount > 0) {
                        refreshPersistentNotification(forceStartForeground = false)
                    }
                }
            }
        }
    }

    private fun detachAndCancelNotification() {
        isForegroundActive = false
        runCatching {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        }
        runCatching {
            NotificationManagerCompat.from(this).cancel(NOTIFICATION_ID)
        }
    }

    private fun stopPlaybackAndShutdown() {
        userRequestedClose = true
        cancelActivePreload()
        runCatching {
            player.playWhenReady = false
            player.stop()
            player.clearMediaItems()
        }
        detachAndCancelNotification()
        stopSelf()
    }

    private fun handleSetQueue(json: String) {
        val payload = SetQueueCommandPayload.parse(json) ?: return
        if (payload.items.isEmpty()) return

        userRequestedClose = false
        val firstStreamUrl = payload.items.firstOrNull { it.streamUrl.startsWith("http") }?.streamUrl
        AudioCacheHolder.updateAuth(payload.token, firstStreamUrl)

        val mediaItems = payload.items.map { it.toMediaItem() }
        val safeStartIndex = payload.startIndex.coerceIn(0, mediaItems.lastIndex)

        player.repeatMode = parseRepeatMode(payload.repeatMode)
        player.volume = payload.volume
        player.setMediaItems(mediaItems, safeStartIndex, payload.startPositionMs)
        player.prepare()
        player.playWhenReady = payload.autoPlay
        dsp.attachToSession(player.audioSessionId)
        maybeLoadArtwork(payload.items[safeStartIndex].artworkUrl)
        refreshPersistentNotification(forceStartForeground = true)
        if (payload.autoPlay) {
            scheduleUpcomingPreload(delayMs = 2_500L)
        }
    }

    private fun handleUpdateQueue(json: String) {
        val payload = UpdateQueueCommandPayload.parse(json) ?: return
        if (payload.items.isEmpty()) return

        val firstStreamUrl = payload.items.firstOrNull { it.streamUrl.startsWith("http") }?.streamUrl
        AudioCacheHolder.updateAuth(payload.token, firstStreamUrl)

        val newItems = payload.items.map { it.toMediaItem() }
        val activeMediaId = player.currentMediaItem?.mediaId
        val activeIdx = player.currentMediaItemIndex

        if (activeMediaId == null || player.mediaItemCount == 0 || activeIdx < 0) {
            val safeIdx = payload.currentIndex.coerceIn(0, newItems.lastIndex)
            player.setMediaItems(newItems, safeIdx, 0L)
            player.prepare()
            return
        }

        val targetIdStr = payload.currentTrackId.toString()
        val matchNewIdx = if (
            payload.currentIndex in newItems.indices &&
            newItems[payload.currentIndex].mediaId == activeMediaId
        ) {
            payload.currentIndex
        } else {
            newItems.indexOfFirst { it.mediaId == activeMediaId || it.mediaId == targetIdStr }
        }

        if (matchNewIdx < 0) {
            if (activeIdx + 1 < player.mediaItemCount) {
                player.removeMediaItems(activeIdx + 1, player.mediaItemCount)
            }
            if (newItems.isNotEmpty()) {
                player.addMediaItems(activeIdx + 1, newItems)
            }
            return
        }

        // Seamless in-place update around currently playing track (zero audio interruption)
        if (activeIdx + 1 < player.mediaItemCount) {
            player.removeMediaItems(activeIdx + 1, player.mediaItemCount)
        }
        if (activeIdx > 0) {
            player.removeMediaItems(0, activeIdx)
        }
        if (matchNewIdx > 0) {
            player.addMediaItems(0, newItems.subList(0, matchNewIdx))
        }
        if (matchNewIdx + 1 < newItems.size) {
            player.addMediaItems(matchNewIdx + 1, newItems.subList(matchNewIdx + 1, newItems.size))
        }
        if (player.playWhenReady) {
            scheduleUpcomingPreload(delayMs = 2_000L)
        }
    }

    private fun handleSetEqualizer(bandsJson: String, normalizerEnabled: Boolean) {
        val bands = FloatArray(5) { 0f }
        runCatching {
            val arr = JSONArray(bandsJson)
            for (i in 0 until minOf(5, arr.length())) {
                bands[i] = arr.optDouble(i, 0.0).toFloat()
            }
        }
        dsp.attachToSession(player.audioSessionId)
        dsp.updateSettings(bands, normalizerEnabled)
    }

    private fun parseRepeatMode(mode: String): Int {
        return when (mode) {
            "one" -> Player.REPEAT_MODE_ONE
            "all" -> Player.REPEAT_MODE_ALL
            else -> Player.REPEAT_MODE_OFF
        }
    }

    private inner class JellyfySessionCallback : MediaSession.Callback {
        override fun onConnect(
            session: MediaSession,
            controller: MediaSession.ControllerInfo
        ): MediaSession.ConnectionResult {
            val sessionCommands = MediaSession.ConnectionResult.DEFAULT_SESSION_COMMANDS
                .buildUpon()
                .add(SessionCommand(CMD_SET_QUEUE, Bundle.EMPTY))
                .add(SessionCommand(CMD_UPDATE_QUEUE, Bundle.EMPTY))
                .add(SessionCommand(CMD_SET_EQUALIZER, Bundle.EMPTY))
                .add(SessionCommand(CMD_STOP_PLAYBACK, Bundle.EMPTY))
                .add(SessionCommand(CMD_CLOSE_PLAYER, Bundle.EMPTY))
                .build()

            return MediaSession.ConnectionResult.AcceptedResultBuilder(session)
                .setAvailableSessionCommands(sessionCommands)
                .build()
        }

        override fun onCustomCommand(
            session: MediaSession,
            controller: MediaSession.ControllerInfo,
            customCommand: SessionCommand,
            args: Bundle
        ): ListenableFuture<SessionResult> {
            when (customCommand.customAction) {
                CMD_SET_QUEUE -> {
                    val json = args.getString(ARG_JSON).orEmpty()
                    handleSetQueue(json)
                }
                CMD_UPDATE_QUEUE -> {
                    val json = args.getString(ARG_JSON).orEmpty()
                    handleUpdateQueue(json)
                }
                CMD_SET_EQUALIZER -> {
                    val bandsJson = args.getString(ARG_BANDS_JSON).orEmpty()
                    val normalizer = args.getBoolean(ARG_NORMALIZER, false)
                    handleSetEqualizer(bandsJson, normalizer)
                }
                CMD_STOP_PLAYBACK -> {
                    userRequestedClose = true
                    player.playWhenReady = false
                    player.stop()
                    player.clearMediaItems()
                    detachAndCancelNotification()
                }
                CMD_CLOSE_PLAYER -> {
                    stopPlaybackAndShutdown()
                }
            }
            return Futures.immediateFuture(SessionResult(SessionResult.RESULT_SUCCESS))
        }
    }

    companion object {
        const val NOTIFICATION_CHANNEL_ID = "jellyfy_playback_channel"
        const val NOTIFICATION_ID = 1001

        const val ACTION_PREV = "com.jellyfy.android.ACTION_PREV"
        const val ACTION_PLAY_PAUSE = "com.jellyfy.android.ACTION_PLAY_PAUSE"
        const val ACTION_NEXT = "com.jellyfy.android.ACTION_NEXT"
        const val ACTION_CLOSE = "com.jellyfy.android.ACTION_CLOSE"
        const val ACTION_PROMOTE_FOREGROUND = "com.jellyfy.android.ACTION_PROMOTE_FOREGROUND"

        const val CMD_SET_QUEUE = "com.jellyfy.android.CMD_SET_QUEUE"
        const val CMD_UPDATE_QUEUE = "com.jellyfy.android.CMD_UPDATE_QUEUE"
        const val CMD_SET_EQUALIZER = "com.jellyfy.android.CMD_SET_EQUALIZER"
        const val CMD_STOP_PLAYBACK = "com.jellyfy.android.CMD_STOP_PLAYBACK"
        const val CMD_CLOSE_PLAYER = "com.jellyfy.android.CMD_CLOSE_PLAYER"

        const val ARG_JSON = "json"
        const val ARG_BANDS_JSON = "bands_json"
        const val ARG_NORMALIZER = "normalizer"
    }
}
