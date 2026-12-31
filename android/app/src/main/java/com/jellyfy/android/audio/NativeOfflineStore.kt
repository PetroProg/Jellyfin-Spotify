package com.jellyfy.android.audio

import android.content.Context
import android.net.Uri
import okhttp3.Call
import okhttp3.Request
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.ConcurrentHashMap

/**
 * Permanent original-quality offline audio storage for ExoPlayer.
 * Stored inside filesDir/jellyfy_offline_tracks so Android cache eviction and SimpleCache LRU
 * never delete user-downloaded offline playlists.
 */
object NativeOfflineStore {
    private const val DIR_NAME = "jellyfy_offline_tracks"
    private const val MIN_VALID_BYTES = 1024L

    private val cachedTrackIds = ConcurrentHashMap.newKeySet<Long>()
    private val activeCalls = ConcurrentHashMap<String, Call>()
    private val trackLocks = ConcurrentHashMap<Long, Any>()

    @Volatile
    private var initialized = false

    private fun getOfflineDir(context: Context): File {
        val dir = File(context.applicationContext.filesDir, DIR_NAME)
        if (!dir.exists()) {
            dir.mkdirs()
        }
        return dir
    }

    private fun fileForTrack(context: Context, trackId: Long): File {
        return File(getOfflineDir(context), "track_${trackId}.audio")
    }

    fun init(context: Context) {
        if (initialized) return
        synchronized(this) {
            if (initialized) return
            val dir = getOfflineDir(context)
            dir.listFiles()?.forEach { file ->
                val name = file.name
                if (name.endsWith(".tmp")) {
                    runCatching { file.delete() }
                } else if (name.startsWith("track_") && name.endsWith(".audio")) {
                    val idStr = name.removePrefix("track_").removeSuffix(".audio")
                    val id = idStr.toLongOrNull()
                    if (id != null && id > 0L && file.isFile && file.length() > MIN_VALID_BYTES) {
                        cachedTrackIds.add(id)
                    } else {
                        runCatching { file.delete() }
                    }
                }
            }
            initialized = true
        }
    }

    fun hasTrack(context: Context, trackId: Long): Boolean {
        if (trackId <= 0L) return false
        init(context)
        if (!cachedTrackIds.contains(trackId)) return false
        val f = fileForTrack(context, trackId)
        if (f.isFile && f.length() > MIN_VALID_BYTES) {
            return true
        }
        cachedTrackIds.remove(trackId)
        return false
    }

    fun getOfflineFile(context: Context, trackId: Long): File? {
        if (trackId <= 0L) return null
        init(context)
        if (!cachedTrackIds.contains(trackId)) return null
        val f = fileForTrack(context, trackId)
        return if (f.isFile && f.length() > MIN_VALID_BYTES) {
            f
        } else {
            cachedTrackIds.remove(trackId)
            null
        }
    }

    fun getCachedTrackIds(context: Context): List<Long> {
        init(context)
        return cachedTrackIds.toList()
    }

    fun removeTrack(context: Context, trackId: Long) {
        if (trackId <= 0L) return
        init(context)
        cachedTrackIds.remove(trackId)
        runCatching { fileForTrack(context, trackId).delete() }
    }

    fun clearAll(context: Context) {
        init(context)
        activeCalls.values.forEach { call -> runCatching { call.cancel() } }
        activeCalls.clear()
        cachedTrackIds.clear()
        val dir = getOfflineDir(context)
        dir.listFiles()?.forEach { file ->
            runCatching { file.delete() }
        }
    }

    fun cancelDownload(requestId: String) {
        val call = activeCalls.remove(requestId)
        if (call != null) {
            runCatching { call.cancel() }
        }
    }

    /**
     * Downloads a track in original quality atomically into permanent offline storage.
     * Caller MUST invoke off the main thread.
     */
    fun downloadTrack(
        context: Context,
        requestId: String,
        trackId: Long,
        streamUrl: String,
        token: String,
        isAllowedOrigin: (Uri) -> Boolean
    ): Boolean {
        if (trackId <= 0L || streamUrl.isBlank()) return false
        init(context)

        val parsedUri = runCatching { Uri.parse(streamUrl) }.getOrNull() ?: return false
        if (!isAllowedOrigin(parsedUri)) return false

        if (hasTrack(context, trackId)) {
            return true
        }

        val lock = trackLocks.computeIfAbsent(trackId) { Any() }
        synchronized(lock) {
            if (hasTrack(context, trackId)) {
                return true
            }

            AudioCacheHolder.updateAuth(token, streamUrl)

            val targetFile = fileForTrack(context, trackId)
            val tmpFile = File(getOfflineDir(context), "track_${trackId}_${System.nanoTime()}.tmp")

            val reqBuilder = Request.Builder()
                .url(streamUrl)
                .header("User-Agent", "JellyfyAndroid/1.0")
            if (token.isNotBlank()) {
                reqBuilder.header("Authorization", "Bearer $token")
            }

            val call = AudioCacheHolder.getOkHttpClient().newCall(reqBuilder.build())
            activeCalls[requestId] = call

            return try {
                call.execute().use { resp ->
                    if (!resp.isSuccessful || resp.code != 200) {
                        return false
                    }
                    if (resp.header("X-Stream-Partial") == "1") {
                        return false
                    }
                    val body = resp.body ?: return false
                    val contentLength = body.contentLength()
                    if (contentLength in 1..MIN_VALID_BYTES) {
                        return false
                    }

                    var totalWritten = 0L
                    body.byteStream().use { input ->
                        FileOutputStream(tmpFile).use { output ->
                            val buffer = ByteArray(64 * 1024)
                            while (true) {
                                if (call.isCanceled()) {
                                    return false
                                }
                                val read = input.read(buffer)
                                if (read <= 0) break
                                output.write(buffer, 0, read)
                                totalWritten += read
                            }
                            output.flush()
                        }
                    }

                    if (call.isCanceled() || totalWritten <= MIN_VALID_BYTES) {
                        return false
                    }
                    if (contentLength > 0L && totalWritten < contentLength) {
                        return false
                    }

                    // POSIX atomic replace: never delete targetFile before rename so concurrent readers never see a gap
                    if (!tmpFile.renameTo(targetFile)) {
                        tmpFile.copyTo(targetFile, overwrite = true)
                        tmpFile.delete()
                    }
                    cachedTrackIds.add(trackId)
                    true
                }
            } catch (_: Exception) {
                false
            } finally {
                activeCalls.remove(requestId)
                if (tmpFile.exists()) {
                    runCatching { tmpFile.delete() }
                }
            }
        }
    }
}
