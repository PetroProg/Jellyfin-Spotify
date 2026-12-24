package com.jellyfy.android.audio

import android.net.Uri
import android.os.Bundle
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import org.json.JSONArray
import org.json.JSONObject

data class QueueTrackPayload(
    val id: Long,
    val title: String,
    val artist: String,
    val album: String,
    val artworkUrl: String,
    val streamUrl: String,
    val durationMs: Long
) {
    fun toMediaItem(): MediaItem {
        val extras = Bundle().apply {
            putLong(EXTRA_TRACK_ID, id)
            putLong(EXTRA_DURATION_MS, durationMs)
        }
        val metadataBuilder = MediaMetadata.Builder()
            .setTitle(title)
            .setArtist(artist)
            .setAlbumTitle(album)
            .setExtras(extras)

        if (artworkUrl.isNotBlank()) {
            metadataBuilder.setArtworkUri(Uri.parse(artworkUrl))
        }

        return MediaItem.Builder()
            .setMediaId(id.toString())
            .setUri(Uri.parse(streamUrl))
            .setMediaMetadata(metadataBuilder.build())
            .build()
    }

    companion object {
        const val EXTRA_TRACK_ID = "jellyfy_track_id"
        const val EXTRA_DURATION_MS = "jellyfy_duration_ms"

        fun parseList(array: JSONArray?): List<QueueTrackPayload> {
            if (array == null) return emptyList()
            val out = ArrayList<QueueTrackPayload>(array.length())
            for (i in 0 until array.length()) {
                val obj = array.optJSONObject(i) ?: continue
                val streamUrl = obj.optString("streamUrl", "").trim()
                if (streamUrl.isEmpty()) continue
                out.add(
                    QueueTrackPayload(
                        id = obj.optLong("id", 0L),
                        title = obj.optString("title", "Unknown Title"),
                        artist = obj.optString("artist", "Unknown Artist"),
                        album = obj.optString("album", "Jellyfy"),
                        artworkUrl = obj.optString("artworkUrl", ""),
                        streamUrl = streamUrl,
                        durationMs = obj.optLong("durationMs", 0L).coerceAtLeast(0L)
                    )
                )
            }
            return out
        }
    }
}

data class SetQueueCommandPayload(
    val items: List<QueueTrackPayload>,
    val startIndex: Int,
    val startPositionMs: Long,
    val autoPlay: Boolean,
    val repeatMode: String,
    val volume: Float,
    val token: String
) {
    companion object {
        fun parse(json: String): SetQueueCommandPayload? {
            return try {
                val obj = JSONObject(json)
                val items = QueueTrackPayload.parseList(obj.optJSONArray("items"))
                SetQueueCommandPayload(
                    items = items,
                    startIndex = obj.optInt("startIndex", 0),
                    startPositionMs = obj.optLong("startPositionMs", 0L).coerceAtLeast(0L),
                    autoPlay = obj.optBoolean("autoPlay", true),
                    repeatMode = obj.optString("repeatMode", "off"),
                    volume = obj.optDouble("volume", 1.0).toFloat().coerceIn(0f, 1f),
                    token = obj.optString("token", "")
                )
            } catch (_: Exception) {
                null
            }
        }
    }
}

data class UpdateQueueCommandPayload(
    val items: List<QueueTrackPayload>,
    val currentIndex: Int,
    val currentTrackId: Long,
    val token: String
) {
    companion object {
        fun parse(json: String): UpdateQueueCommandPayload? {
            return try {
                val obj = JSONObject(json)
                val items = QueueTrackPayload.parseList(obj.optJSONArray("items"))
                UpdateQueueCommandPayload(
                    items = items,
                    currentIndex = obj.optInt("currentIndex", 0),
                    currentTrackId = obj.optLong("currentTrackId", 0L),
                    token = obj.optString("token", "")
                )
            } catch (_: Exception) {
                null
            }
        }
    }
}
