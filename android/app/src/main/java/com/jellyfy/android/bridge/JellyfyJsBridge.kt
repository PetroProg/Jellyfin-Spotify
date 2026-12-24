package com.jellyfy.android.bridge

import android.webkit.JavascriptInterface
import com.jellyfy.android.BuildConfig

interface NativeAudioBridgeHandler {
    fun onBridgeSetQueue(payloadJson: String)
    fun onBridgeUpdateQueue(payloadJson: String)
    fun onBridgePlay()
    fun onBridgePause()
    fun onBridgeStop()
    fun onBridgeSeekTo(positionMs: Long)
    fun onBridgeNext()
    fun onBridgePrev()
    fun onBridgeSetRepeatMode(mode: String)
    fun onBridgeSetVolume(volume: Float)
    fun onBridgeSetEqualizer(bandsJson: String, normalizerEnabled: Boolean)
    fun onBridgeRequestStateSync()
    fun onBridgeOpenServerSettings()
    fun onBridgeIsIgnoringBatteryOptimizations(): Boolean
    fun onBridgeRequestIgnoreBatteryOptimizations()
    fun onBridgeCanInstallPackages(): Boolean
    fun onBridgeInstallUpdate(payloadJson: String)
    fun onBridgeCancelUpdateDownload()
}

class JellyfyJsBridge(
    private val handler: NativeAudioBridgeHandler
) {
    @JavascriptInterface
    fun isAvailable(): Boolean = true

    @JavascriptInterface
    fun getAppVersion(): String = BuildConfig.VERSION_NAME

    @JavascriptInterface
    fun getAppVersionCode(): Int = BuildConfig.VERSION_CODE

    @JavascriptInterface
    fun setQueue(payloadJson: String) {
        handler.onBridgeSetQueue(payloadJson)
    }

    @JavascriptInterface
    fun updateQueue(payloadJson: String) {
        handler.onBridgeUpdateQueue(payloadJson)
    }

    @JavascriptInterface
    fun play() {
        handler.onBridgePlay()
    }

    @JavascriptInterface
    fun pause() {
        handler.onBridgePause()
    }

    @JavascriptInterface
    fun stop() {
        handler.onBridgeStop()
    }

    @JavascriptInterface
    fun seekTo(positionMs: Long) {
        handler.onBridgeSeekTo(positionMs)
    }

    @JavascriptInterface
    fun next() {
        handler.onBridgeNext()
    }

    @JavascriptInterface
    fun prev() {
        handler.onBridgePrev()
    }

    @JavascriptInterface
    fun setRepeatMode(mode: String) {
        handler.onBridgeSetRepeatMode(mode)
    }

    @JavascriptInterface
    fun setVolume(volume: Float) {
        handler.onBridgeSetVolume(volume)
    }

    @JavascriptInterface
    fun setEqualizer(bandsJson: String, normalizerEnabled: Boolean) {
        handler.onBridgeSetEqualizer(bandsJson, normalizerEnabled)
    }

    @JavascriptInterface
    fun requestStateSync() {
        handler.onBridgeRequestStateSync()
    }

    @JavascriptInterface
    fun openServerSettings() {
        handler.onBridgeOpenServerSettings()
    }

    @JavascriptInterface
    fun isIgnoringBatteryOptimizations(): Boolean {
        return handler.onBridgeIsIgnoringBatteryOptimizations()
    }

    @JavascriptInterface
    fun requestIgnoreBatteryOptimizations() {
        handler.onBridgeRequestIgnoreBatteryOptimizations()
    }

    @JavascriptInterface
    fun canInstallPackages(): Boolean {
        return handler.onBridgeCanInstallPackages()
    }

    @JavascriptInterface
    fun installUpdate(payloadJson: String) {
        handler.onBridgeInstallUpdate(payloadJson)
    }

    @JavascriptInterface
    fun cancelUpdateDownload() {
        handler.onBridgeCancelUpdateDownload()
    }
}
