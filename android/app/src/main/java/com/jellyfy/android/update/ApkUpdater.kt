package com.jellyfy.android.update

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.core.content.FileProvider
import com.jellyfy.android.BuildConfig
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.security.MessageDigest
import java.util.concurrent.TimeUnit

class ApkUpdater(
    private val context: Context,
    private val scope: CoroutineScope,
    private val isAllowedOrigin: (Uri) -> Boolean,
    private val emitEvent: (JSONObject) -> Unit
) {
    private val httpClient: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .writeTimeout(15, TimeUnit.SECONDS)
        .callTimeout(180, TimeUnit.SECONDS)
        .followRedirects(false)
        .followSslRedirects(false)
        .build()

    @Volatile
    private var activeJob: Job? = null

    @Volatile
    private var activeCall: Call? = null

    private val updatesDir: File
        get() = File(context.cacheDir, UPDATES_DIR_NAME).apply { mkdirs() }

    private val finalApkFile: File
        get() = File(updatesDir, FINAL_APK_NAME)

    private val partApkFile: File
        get() = File(updatesDir, PART_APK_NAME)

    fun canRequestPackageInstalls(): Boolean {
        return runCatching { context.packageManager.canRequestPackageInstalls() }.getOrDefault(false)
    }

    fun startUpdate(
        downloadUrl: String,
        expectedSha256: String,
        targetVersionCode: Int,
        targetVersionName: String,
        authToken: String
    ) {
        val cleanSha = expectedSha256.trim().lowercase()
        if (!SHA256_REGEX.matches(cleanSha)) {
            emitState("error", message = "Некорректная контрольная сумма обновления")
            return
        }
        if (targetVersionCode <= BuildConfig.VERSION_CODE) {
            emitState("error", message = "Эта или более новая версия уже установлена")
            return
        }
        val uri = runCatching { Uri.parse(downloadUrl.trim()) }.getOrNull()
        if (uri == null || !uri.scheme.equals("https", ignoreCase = true) || !isAllowedOrigin(uri)) {
            emitState("error", message = "Загрузка APK разрешена только с вашего HTTPS-сервера")
            return
        }

        if (activeJob?.isActive == true) {
            return
        }

        activeJob = scope.launch(Dispatchers.IO) {
            try {
                emitState("downloading", progress = 0, versionName = targetVersionName)

                // Reuse already downloaded verified APK if SHA-256 matches
                if (finalApkFile.exists() && computeFileSha256(finalApkFile) == cleanSha) {
                    emitState("verifying", progress = 100, versionName = targetVersionName)
                    withContext(Dispatchers.Main) {
                        proceedToInstall(finalApkFile, targetVersionCode, cleanSha, targetVersionName)
                    }
                    return@launch
                }

                cleanupFiles(keepFinal = false)

                val reqBuilder = Request.Builder()
                    .url(downloadUrl.trim())
                    .header("Accept", "application/vnd.android.package-archive")
                    .header("Accept-Encoding", "identity")
                if (authToken.isNotBlank()) {
                    reqBuilder.header("Authorization", "Bearer ${authToken.trim()}")
                }

                val call = httpClient.newCall(reqBuilder.build())
                activeCall = call

                call.execute().use { response ->
                    if (!response.isSuccessful) {
                        emitState(
                            "error",
                            message = "Сервер вернул ошибку HTTP ${response.code}",
                            versionName = targetVersionName
                        )
                        return@launch
                    }

                    val body = response.body ?: run {
                        emitState("error", message = "Пустой ответ сервера", versionName = targetVersionName)
                        return@launch
                    }

                    val totalBytes = body.contentLength()
                    if (totalBytes > MAX_APK_BYTES) {
                        emitState("error", message = "APK превышает допустимый размер", versionName = targetVersionName)
                        return@launch
                    }

                    val digest = MessageDigest.getInstance("SHA-256")
                    var downloaded = 0L
                    var lastEmitMs = 0L
                    var lastProgress = -1

                    FileOutputStream(partApkFile).use { out ->
                        body.byteStream().use { input ->
                            val buffer = ByteArray(16 * 1024)
                            while (true) {
                                val read = input.read(buffer)
                                if (read == -1) break
                                downloaded += read
                                if (downloaded > MAX_APK_BYTES) {
                                    throw IllegalStateException("APK превышает лимит размера")
                                }
                                digest.update(buffer, 0, read)
                                out.write(buffer, 0, read)

                                val now = System.currentTimeMillis()
                                val pct = if (totalBytes > 0) {
                                    ((downloaded * 100L) / totalBytes).toInt().coerceIn(0, 100)
                                } else {
                                    -1
                                }
                                if (now - lastEmitMs >= 150L || (pct >= 0 && pct - lastProgress >= 2)) {
                                    lastEmitMs = now
                                    lastProgress = pct
                                    emitState(
                                        status = "downloading",
                                        progress = if (pct >= 0) pct else 0,
                                        downloadedBytes = downloaded,
                                        totalBytes = totalBytes.coerceAtLeast(0L),
                                        versionName = targetVersionName
                                    )
                                }
                            }
                            out.fd.sync()
                        }
                    }

                    emitState(
                        status = "verifying",
                        progress = 100,
                        downloadedBytes = downloaded,
                        totalBytes = totalBytes.coerceAtLeast(downloaded),
                        versionName = targetVersionName
                    )

                    val actualSha = digest.digest().joinToString("") { "%02x".format(it) }
                    if (actualSha != cleanSha) {
                        partApkFile.delete()
                        emitState(
                            "error",
                            message = "Контрольная сумма APK (SHA-256) не совпала. Установка отменена.",
                            versionName = targetVersionName
                        )
                        return@launch
                    }

                    if (finalApkFile.exists()) {
                        finalApkFile.delete()
                    }
                    if (!partApkFile.renameTo(finalApkFile)) {
                        partApkFile.copyTo(finalApkFile, overwrite = true)
                        partApkFile.delete()
                    }

                    withContext(Dispatchers.Main) {
                        proceedToInstall(finalApkFile, targetVersionCode, cleanSha, targetVersionName)
                    }
                }
            } catch (e: CancellationException) {
                partApkFile.delete()
                emitState("idle")
                throw e
            } catch (e: Exception) {
                partApkFile.delete()
                emitState(
                    "error",
                    message = e.message?.take(200) ?: "Ошибка загрузки обновления",
                    versionName = targetVersionName
                )
            } finally {
                activeCall = null
            }
        }
    }

    fun cancelDownload() {
        runCatching { activeCall?.cancel() }
        activeJob?.cancel()
        activeJob = null
        activeCall = null
        partApkFile.delete()
        clearPendingInstall()
        emitState("idle")
    }

    fun resumePendingInstallIfPermitted() {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val pendingVersionCode = prefs.getInt(KEY_PENDING_VERSION_CODE, 0)
        val pendingSha = prefs.getString(KEY_PENDING_SHA256, "").orEmpty()
        val pendingVersionName = prefs.getString(KEY_PENDING_VERSION_NAME, "").orEmpty()

        if (pendingVersionCode <= 0 || pendingSha.isBlank()) return

        if (pendingVersionCode <= BuildConfig.VERSION_CODE) {
            clearPendingInstall()
            cleanupFiles(keepFinal = false)
            return
        }

        if (!canRequestPackageInstalls()) return

        // Consume pending flag immediately so canceling the Android prompt won't loop
        clearPendingInstall()

        val apk = finalApkFile
        if (!apk.exists()) return

        scope.launch(Dispatchers.IO) {
            val actualSha = runCatching { computeFileSha256(apk) }.getOrNull()
            if (actualSha == pendingSha) {
                withContext(Dispatchers.Main) {
                    launchSystemInstaller(apk, pendingVersionName)
                }
            } else {
                apk.delete()
                emitState("error", message = "Файл обновления повреждён, повторите загрузку")
            }
        }
    }

    fun cleanupStaleFilesOnStartup() {
        scope.launch(Dispatchers.IO) {
            partApkFile.delete()
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val pendingVersionCode = prefs.getInt(KEY_PENDING_VERSION_CODE, 0)
            if (pendingVersionCode <= BuildConfig.VERSION_CODE) {
                clearPendingInstall()
                cleanupFiles(keepFinal = false)
            }
        }
    }

    private fun proceedToInstall(
        apkFile: File,
        targetVersionCode: Int,
        sha256: String,
        versionName: String
    ) {
        if (!canRequestPackageInstalls()) {
            savePendingInstall(targetVersionCode, sha256, versionName)
            emitState(
                status = "permission_required",
                progress = 100,
                versionName = versionName,
                message = "Разрешите установку обновлений из Jellyfy — затем вернитесь назад"
            )
            val intent = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES).apply {
                data = Uri.parse("package:${context.packageName}")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            val launched = runCatching {
                context.startActivity(intent)
                true
            }.getOrDefault(false)
            if (!launched) {
                emitState(
                    "error",
                    message = "Не удалось открыть настройки разрешения установки приложений"
                )
            }
            return
        }

        clearPendingInstall()
        launchSystemInstaller(apkFile, versionName)
    }

    private fun launchSystemInstaller(apkFile: File, versionName: String) {
        val contentUri = runCatching {
            FileProvider.getUriForFile(
                context,
                "${context.packageName}.fileprovider",
                apkFile
            )
        }.getOrNull()

        if (contentUri == null) {
            emitState("error", message = "Не удалось подготовить файл APK к установке")
            return
        }

        val installIntent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(contentUri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }

        val launched = runCatching {
            context.startActivity(installIntent)
            true
        }.getOrDefault(false)

        if (launched) {
            emitState("installing", progress = 100, versionName = versionName)
        } else {
            emitState("error", message = "Не удалось открыть системный установщик Android")
        }
    }

    private fun savePendingInstall(versionCode: Int, sha256: String, versionName: String) {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putInt(KEY_PENDING_VERSION_CODE, versionCode)
            .putString(KEY_PENDING_SHA256, sha256)
            .putString(KEY_PENDING_VERSION_NAME, versionName)
            .apply()
    }

    private fun clearPendingInstall() {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .remove(KEY_PENDING_VERSION_CODE)
            .remove(KEY_PENDING_SHA256)
            .remove(KEY_PENDING_VERSION_NAME)
            .apply()
    }

    private fun cleanupFiles(keepFinal: Boolean) {
        partApkFile.delete()
        if (!keepFinal) {
            finalApkFile.delete()
        }
    }

    private fun computeFileSha256(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        FileInputStream(file).use { input ->
            val buf = ByteArray(16 * 1024)
            while (true) {
                val read = input.read(buf)
                if (read == -1) break
                digest.update(buf, 0, read)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    private fun emitState(
        status: String,
        progress: Int = 0,
        downloadedBytes: Long = 0L,
        totalBytes: Long = 0L,
        versionName: String = "",
        message: String? = null
    ) {
        val obj = JSONObject().apply {
            put("type", "updateState")
            put("status", status)
            put("progress", progress)
            put("downloadedBytes", downloadedBytes)
            put("totalBytes", totalBytes)
            if (versionName.isNotEmpty()) put("versionName", versionName)
            if (!message.isNullOrBlank()) put("message", message)
        }
        emitEvent(obj)
    }

    companion object {
        private const val PREFS_NAME = "jellyfy_apk_updater"
        private const val KEY_PENDING_VERSION_CODE = "pending_version_code"
        private const val KEY_PENDING_SHA256 = "pending_sha256"
        private const val KEY_PENDING_VERSION_NAME = "pending_version_name"
        private const val UPDATES_DIR_NAME = "apk_updates"
        private const val FINAL_APK_NAME = "jellyfy-update.apk"
        private const val PART_APK_NAME = "jellyfy-update.apk.part"
        private const val MAX_APK_BYTES = 150L * 1024L * 1024L
        private val SHA256_REGEX = Regex("^[0-9a-f]{64}$")
    }
}
