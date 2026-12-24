package com.jellyfy.android.audio

import android.content.Context
import android.net.Uri
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.database.StandaloneDatabaseProvider
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.cache.CacheDataSource
import androidx.media3.datasource.cache.LeastRecentlyUsedCacheEvictor
import androidx.media3.datasource.cache.SimpleCache
import androidx.media3.datasource.okhttp.OkHttpDataSource
import okhttp3.OkHttpClient
import java.io.File
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

@OptIn(UnstableApi::class)
object AudioCacheHolder {
    private const val MAX_CACHE_BYTES: Long = 512L * 1024L * 1024L // 512 MB LRU disk cache

    private val authTokenRef = AtomicReference<String>("")
    private val allowedAuthHostRef = AtomicReference<String>("")

    @Volatile
    private var simpleCache: SimpleCache? = null

    @Volatile
    private var okHttpClient: OkHttpClient? = null

    fun init(context: Context) {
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

    fun buildDataSourceFactory(context: Context): DataSource.Factory {
        init(context)
        val upstreamFactory = OkHttpDataSource.Factory(getOkHttpClient())
            .setUserAgent("JellyfyAndroid/1.0")

        val cache = simpleCache ?: return upstreamFactory
        return CacheDataSource.Factory()
            .setCache(cache)
            .setUpstreamDataSourceFactory(upstreamFactory)
            .setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR)
    }
}
