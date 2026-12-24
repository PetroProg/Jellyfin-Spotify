# Jellyfy Android (Kotlin + Media3 / ExoPlayer)

Нативная Android-обёртка для Jellyfy, решающая проблему Chrome `FREEZE` и выгрузки фонового плеера на паузе:

- **UI (`WebView`)**: загружает текущий веб-интерфейс Jellyfy с вашего сервера (обновления UI применяются без пересборки APK).
- **Аудиодвижок (`JellyfyPlaybackService`)**: нативный Android `MediaSessionService` (`FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK`) поверх `ExoPlayer` (`androidx.media3`).
  - Удерживает процесс и шторку плеера активными даже на длительной паузе — до явного закрытия приложения пользователем (смахивание из Recents или кнопка «Закрыть» в уведомлении).
  - Нативный `AudioFocus` (звонки, мессенджеры, видео), Bluetooth-гарнитура, экран блокировки, `SimpleCache` (512 МБ LRU на диске) и 5-полосный эквалайзер (`DynamicsProcessing`) с headroom и true-peak лимитером.

## Сборка APK

### 1. Через GitHub Actions (самый простой способ)
Откройте вкладку **Actions → Build Jellyfy Android APK → Run workflow** (при желании укажите HTTPS-адрес сервера в параметре `server_url`, либо введите его при первом запуске приложения) и скачайте артефакт `app-release.apk` / `app-debug.apk`.

### 2. Локально через Docker (без установки Android Studio)
```bash
docker run --rm \
  -u "$(id -u):$(id -g)" \
  -e HOME=/tmp \
  -e GRADLE_USER_HOME=/tmp/.gradle \
  -v "$(pwd)/android:/workspace" \
  -w /workspace \
  -e JELLYFY_SERVER_URL="https://your-server.ts.net:10443" \
  ghcr.io/cirruslabs/android-sdk:35 \
  ./gradlew assembleDebug assembleRelease --no-daemon
```
Готовый APK появится в `android/app/build/outputs/apk/release/app-release.apk` (и `debug/app-debug.apk`).

### 3. В Android Studio
Откройте папку `android/` в Android Studio (JDK 17, Android SDK 35) и запустите **Build → Build APK(s)**.
При желании можно указать адрес сервера по умолчанию в `android/local.properties` (файл в `.gitignore`):
```properties
jellyfy.serverUrl=https://your-server.ts.net:10443
```
