package com.jellyfy.android.audio

import android.content.Context
import android.net.Uri
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.database.StandaloneDatabaseProvider
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.FileDataSource
import androidx.media3.datasource.TransferListener
import androidx.media3.datasource.cache.CacheDataSource
import androidx.media3.datasource.cache.LeastRecentlyUsedCacheEvictor
import androidx.media3.datasource.cache.SimpleCache
import androidx.media3.datasource.okhttp.OkHttpDataSource
import okhttp3.ConnectionPool
import okhttp3.OkHttpClient
import java.io.File
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

@OptIn(UnstableApi::class)
object AudioCacheHolder {
    private const val MAX_CACHE_BYTES: Long = 1536L * 1024L * 1024L // 1.5 GB LRU disk stream cache
    private val STREAM_TRACK_REGEX = Regex("/api/stream/(\\d+)")

    private val authTokenRef = AtomicReference<String>("")
    private val allowedAuthHostRef = AtomicReference<String>("")
    private val estimatedBitrateBpsRef = AtomicLong(0L)

    @Volatile
    private var simpleCache: SimpleCache? = null

    @Volatile
    private var okHttpClient: OkHttpClient? = null

    fun init(context: Context) {
        NativeOfflineStore.init(context)
        if (simpleCache == null) {
            synchronized(this) {
                if (simpleCache == null) {
                    val cacheDir = File(context.applicationContext.cacheDir, "jellyfy_audio_cache")
                    val evictor = LeastRecentlyUsedCacheEvictor(MAX_CACHE_BYTES)
                    val dbProvider = StandaloneDatabaseProvider(context.applicationContext)
                    simpleCache = SimpleCache(cacheDir, evictor, dbProvider)
                }
            }
        }
    }

    fun getSimpleCache(context: Context): SimpleCache? {
        init(context)
        return simpleCache
    }

    fun updateEstimatedBitrate(bitrateBps: Long) {
        if (bitrateBps in 32_000L..200_000_000L) {
            estimatedBitrateBpsRef.set(bitrateBps)
        }
    }

    fun getEstimatedBitrateKbps(): Int {
        val bps = estimatedBitrateBpsRef.get()
        return if (bps > 0L) (bps / 1000L).toInt() else 0
    }

    fun extractTrackIdFromUri(uri: Uri?): Long {
        val path = uri?.path ?: return 0L
        val match = STREAM_TRACK_REGEX.find(path) ?: return 0L
        return match.groupValues.getOrNull(1)?.toLongOrNull() ?: 0L
    }

    fun updateAuth(token: String?, serverUrl: String?) {
        if (!token.isNullOrBlank()) {
            authTokenRef.set(token.trim())
        }
        if (!serverUrl.isNullOrBlank()) {
            val host = runCatching { Uri.parse(serverUrl).host?.lowercase().orEmpty() }.getOrDefault("")
            if (host.isNotEmpty()) {
                allowedAuthHostRef.set(host)
            }
        }
    }

    fun getOkHttpClient(): OkHttpClient {
        val existing = okHttpClient
        if (existing != null) return existing
        return synchronized(this) {
            okHttpClient ?: OkHttpClient.Builder()
                .connectionPool(ConnectionPool(8, 5, TimeUnit.MINUTES))
                .connectTimeout(15, TimeUnit.SECONDS)
                .readTimeout(30, TimeUnit.SECONDS)
                .writeTimeout(15, TimeUnit.SECONDS)
                .retryOnConnectionFailure(true)
                .addInterceptor { chain ->
                    val req = chain.request()
                    val token = authTokenRef.get()
                    val allowedHost = allowedAuthHostRef.get()
                    val reqHost = req.url.host.lowercase()
                    val shouldAttachToken = token.isNotEmpty() &&
                        allowedHost.isNotEmpty() &&
                        reqHost == allowedHost &&
                        req.header("Authorization") == null

                    val finalReq = if (shouldAttachToken) {
                        req.newBuilder()
                            .header("Authorization", "Bearer $token")
                            .build()
                    } else {
                        req
                    }
                    chain.proceed(finalReq)
                }
                .build()
                .also { okHttpClient = it }
        }
    }

    fun buildPreloadCacheDataSource(context: Context): CacheDataSource? {
        val cache = getSimpleCache(context) ?: return null
        val upstreamFactory = OkHttpDataSource.Factory(getOkHttpClient())
            .setUserAgent("JellyfyAndroid/1.0")
        return CacheDataSource.Factory()
            .setCache(cache)
            .setUpstreamDataSourceFactory(upstreamFactory)
            .setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR)
            .createDataSourceForDownloading()
    }

    fun buildDataSourceFactory(context: Context): DataSource.Factory {
        val appContext = context.applicationContext
        init(appContext)
        val upstreamFactory = OkHttpDataSource.Factory(getOkHttpClient())
            .setUserAgent("JellyfyAndroid/1.0")

        val cache = simpleCache
        val networkFactory: DataSource.Factory = if (cache != null) {
            CacheDataSource.Factory()
                .setCache(cache)
                .setUpstreamDataSourceFactory(upstreamFactory)
                .setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR)
        } else {
            upstreamFactory
        }

        return DataSource.Factory {
            OfflineFirstDataSource(
                appContext = appContext,
                fileDataSource = FileDataSource(),
                networkDataSource = networkFactory.createDataSource()
            )
        }
    }

    /**
     * Serves permanently downloaded offline tracks straight from local disk (0ms, original quality,
     * works in Airplane Mode) and routes all other streams through SimpleCache + OkHttp.
     * Deliberately attaches ExoPlayer's BandwidthMeter TransferListener only to networkDataSource
     * so local disk reads never distort network throughput estimates.
     */
    private class OfflineFirstDataSource(
        private val appContext: Context,
        private val fileDataSource: FileDataSource,
        private val networkDataSource: DataSource
    ) : DataSource {
        private var active: DataSource? = null

        override fun addTransferListener(transferListener: TransferListener) {
            networkDataSource.addTransferListener(transferListener)
        }

        override fun open(dataSpec: DataSpec): Long {
            val trackId = extractTrackIdFromUri(dataSpec.uri)
            val offlineFile = if (trackId > 0L) NativeOfflineStore.getOfflineFile(appContext, trackId) else null
            return if (offlineFile != null) {
                val localSpec = dataSpec.buildUpon()
                    .setUri(Uri.fromFile(offlineFile))
                    .setKey(null)
                    .build()
                active = fileDataSource
                fileDataSource.open(localSpec)
            } else {
                active = networkDataSource
                networkDataSource.open(dataSpec)
            }
        }

        override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
            return active?.read(buffer, offset, length) ?: C.RESULT_END_OF_INPUT
        }

        override fun getUri(): Uri? = active?.uri

        override fun getResponseHeaders(): Map<String, List<String>> {
            return active?.responseHeaders ?: emptyMap()
        }

        override fun close() {
            try {
                active?.close()
            } finally {
                active = null
            }
        }
    }
}
