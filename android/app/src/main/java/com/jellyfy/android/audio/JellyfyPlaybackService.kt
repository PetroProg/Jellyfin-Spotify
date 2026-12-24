package com.jellyfy.android.audio

import android.app.PendingIntent
import android.content.Intent
import android.os.Bundle
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.session.CommandButton
import androidx.media3.session.DefaultMediaNotificationProvider
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import androidx.media3.session.SessionCommand
import androidx.media3.session.SessionResult
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import com.jellyfy.android.MainActivity
import com.jellyfy.android.R
import org.json.JSONArray

@OptIn(UnstableApi::class)
class JellyfyPlaybackService : MediaSessionService() {

    private lateinit var player: ExoPlayer
    private var mediaSession: MediaSession? = null
    private val dsp = NativeAudioDsp()

    @Volatile
    private var userRequestedClose = false

    @Volatile
    private var hasEnteredForeground = false

    override fun onCreate() {
        super.onCreate()

        AudioCacheHolder.init(this)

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

        player = ExoPlayer.Builder(this)
            .setMediaSourceFactory(mediaSourceFactory)
            .setLoadControl(loadControl)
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
                }
            }
        })

        val notificationProvider = DefaultMediaNotificationProvider.Builder(this)
            .setChannelId(NOTIFICATION_CHANNEL_ID)
            .setNotificationId(NOTIFICATION_ID)
            .build()
        notificationProvider.setSmallIcon(R.drawable.ic_notification_music)
        setMediaNotificationProvider(notificationProvider)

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

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? {
        return mediaSession
    }

    /**
     * Core guarantee: keep the MediaSessionService in foreground even when paused,
     * so Android LMKD / Doze never kills the player process or dismisses Bluetooth/lockscreen
     * controls until the user explicitly closes the app (Recents swipe or Close button).
     */
    override fun onUpdateNotification(
        session: MediaSession,
        startInForegroundRequired: Boolean
    ) {
        val hasLoadedTrack = player.mediaItemCount > 0
        val shouldKeepForeground = !userRequestedClose && hasLoadedTrack &&
            (startInForegroundRequired || hasEnteredForeground || player.playWhenReady)

        try {
            super.onUpdateNotification(session, shouldKeepForeground)
            if (shouldKeepForeground) {
                hasEnteredForeground = true
            }
        } catch (_: IllegalStateException) {
            // Android 12+ ForegroundServiceStartNotAllowedException fallback if called from background
            runCatching { super.onUpdateNotification(session, startInForegroundRequired) }
        }
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        // User explicitly swiped the app away from Recent Apps -> stop cleanly
        stopPlaybackAndShutdown()
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        dsp.release()
        mediaSession?.run {
            player.release()
            release()
        }
        mediaSession = null
        super.onDestroy()
    }

    private fun stopPlaybackAndShutdown() {
        userRequestedClose = true
        hasEnteredForeground = false
        runCatching {
            player.playWhenReady = false
            player.stop()
            player.clearMediaItems()
        }
        runCatching {
            stopForeground(STOP_FOREGROUND_REMOVE)
        }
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
            // Current track is no longer in the new queue; keep playing it and replace upcoming items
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
        // Now the active track sits at index 0
        if (matchNewIdx > 0) {
            player.addMediaItems(0, newItems.subList(0, matchNewIdx))
        }
        if (matchNewIdx + 1 < newItems.size) {
            player.addMediaItems(matchNewIdx + 1, newItems.subList(matchNewIdx + 1, newItems.size))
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
                    hasEnteredForeground = false
                    player.playWhenReady = false
                    player.stop()
                    player.clearMediaItems()
                    runCatching { stopForeground(STOP_FOREGROUND_REMOVE) }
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
