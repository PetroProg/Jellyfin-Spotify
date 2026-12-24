import { create } from 'zustand';
import { apiRequest, getToken } from '../api/client';
import { toast } from './toastStore';
import { tr } from './i18nStore';
import {
  getNativeAppVersion,
  getNativeAppVersionCode,
  isNativeAndroidAudio,
  nativeCancelUpdateDownload,
  nativeInstallUpdate,
  NativeUpdateStatus,
  registerNativeAudioListener,
  supportsNativeInAppUpdates,
} from '../utils/nativeAudioBridge';

export interface AndroidReleaseMetadata {
  available: boolean;
  versionCode?: number;
  versionName?: string;
  sha256?: string;
  sizeBytes?: number;
  publishedAt?: string | null;
  releaseNotes?: string;
  downloadUrl?: string;
}

interface AndroidUpdateStore {
  latestRelease: AndroidReleaseMetadata | null;
  currentVersion: string | null;
  currentVersionCode: number;
  supportsInAppUpdate: boolean;
  hasUpdate: boolean;
  checking: boolean;
  lastCheckedAt: number | null;
  status: NativeUpdateStatus;
  progress: number;
  downloadedBytes: number;
  totalBytes: number;
  statusMessage: string | null;
  error: string | null;
  dismissedVersionCode: number | null;
  listenerInitialized: boolean;

  initListener: () => void;
  checkForUpdate: (opts?: { silent?: boolean }) => Promise<void>;
  startUpdate: () => Promise<void>;
  downloadApkInBrowser: () => Promise<void>;
  cancelUpdate: () => void;
  dismissBanner: () => void;
}

export function formatApkSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export const useAndroidUpdateStore = create<AndroidUpdateStore>((set, get) => ({
  latestRelease: null,
  currentVersion: getNativeAppVersion(),
  currentVersionCode: getNativeAppVersionCode(),
  supportsInAppUpdate: supportsNativeInAppUpdates(),
  hasUpdate: false,
  checking: false,
  lastCheckedAt: null,
  status: 'idle',
  progress: 0,
  downloadedBytes: 0,
  totalBytes: 0,
  statusMessage: null,
  error: null,
  dismissedVersionCode: null,
  listenerInitialized: false,

  initListener: () => {
    if (get().listenerInitialized) return;
    set({
      listenerInitialized: true,
      currentVersion: getNativeAppVersion(),
      currentVersionCode: getNativeAppVersionCode(),
      supportsInAppUpdate: supportsNativeInAppUpdates(),
    });
    if (!isNativeAndroidAudio()) return;

    registerNativeAudioListener((event) => {
      if (event.type !== 'updateState') return;
      if (event.status === 'error') {
        set({
          status: 'error',
          error: event.message || tr('Failed to download update', 'Не удалось загрузить обновление'),
          statusMessage: null,
        });
      } else {
        set({
          status: event.status,
          progress: typeof event.progress === 'number' ? event.progress : get().progress,
          downloadedBytes: typeof event.downloadedBytes === 'number' ? event.downloadedBytes : get().downloadedBytes,
          totalBytes: typeof event.totalBytes === 'number' ? event.totalBytes : get().totalBytes,
          statusMessage: event.message || null,
          error: null,
        });
      }
    });
  },

  checkForUpdate: async (opts) => {
    const silent = Boolean(opts?.silent);
    if (get().checking) return;

    const currentVersion = getNativeAppVersion();
    const currentVersionCode = getNativeAppVersionCode();
    const supportsInAppUpdate = supportsNativeInAppUpdates();

    set({
      checking: true,
      error: null,
      currentVersion,
      currentVersionCode,
      supportsInAppUpdate,
    });

    try {
      const data = await apiRequest<AndroidReleaseMetadata>('/android/latest');
      const isNative = isNativeAndroidAudio();
      let hasUpdate = false;

      if (data?.available && data.versionCode && data.versionName && data.sha256) {
        if (isNative) {
          if (currentVersionCode > 0) {
            hasUpdate = data.versionCode > currentVersionCode;
          } else if (currentVersion) {
            // Older APK (e.g. v1.0.1) without getAppVersionCode()
            hasUpdate = data.versionName !== currentVersion;
          }
        }
      }

      set({
        latestRelease: data?.available ? data : null,
        hasUpdate,
        checking: false,
        lastCheckedAt: Date.now(),
      });

      if (!silent) {
        if (!data?.available) {
          toast.info(tr('No APK release published on the server yet', 'На сервере пока не опубликован APK-релиз'));
        } else if (hasUpdate) {
          toast.success(
            tr(
              `Version v${data.versionName} is available`,
              `Доступна версия v${data.versionName}`
            ),
            tr('Update Available', 'Доступно обновление')
          );
        } else if (isNative) {
          toast.success(
            tr(
              `You have the latest version (v${currentVersion || data.versionName})`,
              `У вас установлена последняя версия (v${currentVersion || data.versionName})`
            )
          );
        }
      }
    } catch (err: any) {
      set({ checking: false });
      if (!silent) {
        toast.error(
          err?.message || tr('Failed to check for updates', 'Не удалось проверить обновления')
        );
      }
    }
  },

  startUpdate: async () => {
    const { latestRelease, supportsInAppUpdate } = get();
    if (!latestRelease?.available || !latestRelease.downloadUrl || !latestRelease.sha256 || !latestRelease.versionCode || !latestRelease.versionName) {
      return;
    }

    if (supportsInAppUpdate) {
      set({
        status: 'downloading',
        progress: 0,
        downloadedBytes: 0,
        totalBytes: latestRelease.sizeBytes || 0,
        error: null,
        statusMessage: null,
      });
      const started = nativeInstallUpdate({
        downloadUrl: latestRelease.downloadUrl,
        sha256: latestRelease.sha256,
        versionCode: latestRelease.versionCode,
        versionName: latestRelease.versionName,
      });
      if (!started) {
        set({
          status: 'error',
          error: tr('Failed to launch native updater', 'Не удалось запустить установщик обновлений'),
        });
      }
      return;
    }

    // Fallback for web browser or older APK (v1.0.1) without native installUpdate bridge
    await get().downloadApkInBrowser();
  },

  downloadApkInBrowser: async () => {
    const { latestRelease } = get();
    if (!latestRelease?.available || !latestRelease.downloadUrl) return;
    const token = getToken();
    set({ status: 'downloading', progress: 0, error: null, statusMessage: null });
    try {
      const res = await fetch(latestRelease.downloadUrl, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `jellyfy-v${latestRelease.versionName || 'latest'}.apk`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      set({ status: 'idle', progress: 100 });
      toast.success(
        tr('APK downloaded. Open it to install.', 'APK скачан. Откройте файл для установки.')
      );
    } catch (err: any) {
      set({
        status: 'error',
        error: err?.message || tr('Failed to download APK', 'Не удалось скачать APK'),
      });
    }
  },

  cancelUpdate: () => {
    nativeCancelUpdateDownload();
    set({
      status: 'idle',
      progress: 0,
      downloadedBytes: 0,
      totalBytes: 0,
      statusMessage: null,
      error: null,
    });
  },

  dismissBanner: () => {
    const code = get().latestRelease?.versionCode ?? null;
    set({ dismissedVersionCode: code });
  },
}));
