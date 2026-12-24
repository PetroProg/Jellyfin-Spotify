package com.jellyfy.android.audio

import android.media.audiofx.DynamicsProcessing
import android.os.Build
import kotlin.math.abs
import kotlin.math.max

/**
 * Native 5-band Equalizer + Headroom + True-Peak Limiter attached directly to ExoPlayer's
 * audioSessionId. Mirrors Jellyfy's studio sound profile ([60, 230, 910, 3600, 14000] Hz).
 */
class NativeAudioDsp {
    private var dynamicsProcessing: DynamicsProcessing? = null
    private var boundSessionId: Int = 0
    private var currentBands: FloatArray = floatArrayOf(0f, 0f, 0f, 0f, 0f)
    private var normalizerEnabled: Boolean = false

    fun attachToSession(audioSessionId: Int) {
        if (audioSessionId <= 0) return
        if (boundSessionId == audioSessionId && dynamicsProcessing != null) {
            applyCurrentSettings()
            return
        }
        release()
        boundSessionId = audioSessionId
        applyCurrentSettings()
    }

    fun updateSettings(bands: FloatArray, normalizer: Boolean) {
        currentBands = FloatArray(5) { idx ->
            bands.getOrElse(idx) { 0f }.coerceIn(-12f, 12f)
        }
        normalizerEnabled = normalizer
        applyCurrentSettings()
    }

    private fun isBitPerfectFlat(): Boolean {
        if (normalizerEnabled) return false
        return currentBands.all { abs(it) < 0.05f }
    }

    private fun applyCurrentSettings() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return
        if (boundSessionId <= 0) return

        // True bit-perfect hardware bypass when flat & normalizer disabled
        if (isBitPerfectFlat()) {
            runCatching { dynamicsProcessing?.enabled = false }
            return
        }

        try {
            val dp = dynamicsProcessing ?: createDynamicsProcessing(boundSessionId)?.also {
                dynamicsProcessing = it
            } ?: return

            // Prevent clipping when boosting bands: match Jellyfy's headroom + limiter approach
            val maxBoost = currentBands.maxOrNull()?.coerceAtLeast(0f) ?: 0f
            val headroomDb = -max(1.5f, maxBoost).coerceAtMost(12f)
            dp.setInputGainAllChannelsTo(headroomDb)

            for (i in CUTOFF_FREQUENCIES_HZ.indices) {
                val band = DynamicsProcessing.EqBand(true, CUTOFF_FREQUENCIES_HZ[i], currentBands[i])
                dp.setPreEqBandAllChannelsTo(i, band)
            }

            // Limiter prevents digital clipping; normalizer adds gentle upward lift into the limiter
            val postGain = if (normalizerEnabled) 3.0f else 0.0f
            val limiter = DynamicsProcessing.Limiter(
                /* inUse = */ true,
                /* enabled = */ true,
                /* linkGroup = */ 0,
                /* attackTime = */ 1.0f,
                /* releaseTime = */ 60.0f,
                /* ratio = */ 10.0f,
                /* threshold = */ -1.5f,
                /* postGain = */ postGain
            )
            dp.setLimiterAllChannelsTo(limiter)
            dp.enabled = true
        } catch (_: Throwable) {
            // Some OEM Android audio HALs reject DynamicsProcessing; never fail playback.
            release()
        }
    }

    private fun createDynamicsProcessing(sessionId: Int): DynamicsProcessing? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return null
        return try {
            val config = DynamicsProcessing.Config.Builder(
                DynamicsProcessing.VARIANT_FAVOR_FREQUENCY_RESOLUTION,
                /* channelCount = */ 2,
                /* preEqInUse = */ true,
                /* preEqBandCount = */ CUTOFF_FREQUENCIES_HZ.size,
                /* mbcInUse = */ false,
                /* mbcBandCount = */ 0,
                /* postEqInUse = */ false,
                /* postEqBandCount = */ 0,
                /* limiterInUse = */ true
            ).build()
            DynamicsProcessing(0, sessionId, config)
        } catch (_: Throwable) {
            null
        }
    }

    fun release() {
        runCatching { dynamicsProcessing?.release() }
        dynamicsProcessing = null
    }

    companion object {
        // Upper cutoff frequencies corresponding to Jellyfy's 5 bands (60, 230, 910, 3600, 14000 Hz)
        private val CUTOFF_FREQUENCIES_HZ = floatArrayOf(120f, 460f, 1800f, 7200f, 20000f)
    }
}
