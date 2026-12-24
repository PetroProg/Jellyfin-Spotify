import React from 'react';
import { Download, RefreshCw, X, AlertTriangle, ShieldCheck } from 'lucide-react';
import { useAndroidUpdateStore, formatApkSize } from '../store/androidUpdateStore';
import { useI18nStore } from '../store/i18nStore';
import { isNativeAndroidAudio } from '../utils/nativeAudioBridge';

export const AndroidUpdateBanner: React.FC = () => {
  const { t } = useI18nStore();
  const {
    latestRelease,
    hasUpdate,
    status,
    progress,
    statusMessage,
    error,
    dismissedVersionCode,
    supportsInAppUpdate,
    startUpdate,
    cancelUpdate,
    dismissBanner,
  } = useAndroidUpdateStore();

  if (!isNativeAndroidAudio()) return null;
  if (!hasUpdate || !latestRelease?.available || !latestRelease.versionCode) return null;
  if (dismissedVersionCode === latestRelease.versionCode && status === 'idle') return null;

  const isBusy = status === 'downloading' || status === 'verifying';
  const sizeLabel = formatApkSize(latestRelease.sizeBytes);

  return (
    <div
      className="fixed top-3 left-3 right-3 z-[85] max-w-md mx-auto pointer-events-auto"
      role="status"
      aria-live="polite"
    >
      <div className="bg-cat-mantle/95 backdrop-blur-xl border border-cat-green/45 rounded-2xl p-3.5 shadow-2xl">
        <div className="flex items-start gap-3">
          <div className="p-2 rounded-xl bg-cat-green/20 text-cat-green shrink-0 mt-0.5">
            {status === 'verifying' ? (
              <ShieldCheck className="w-4 h-4 animate-pulse" />
            ) : status === 'error' ? (
              <AlertTriangle className="w-4 h-4 text-cat-red" />
            ) : (
              <Download className="w-4 h-4" />
            )}
          </div>

          <div className="flex-1 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-bold text-cat-text truncate">
                {t(
                  `Jellyfy v${latestRelease.versionName} available`,
                  `Доступно обновление v${latestRelease.versionName}`
                )}
                {sizeLabel ? <span className="text-cat-subtext0 font-normal"> • {sizeLabel}</span> : null}
              </p>
              {!isBusy && (
                <button
                  type="button"
                  onClick={dismissBanner}
                  aria-label={t('Dismiss', 'Скрыть')}
                  className="p-1 -mr-1 text-cat-subtext0 hover:text-cat-text rounded-lg"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            {latestRelease.releaseNotes && status === 'idle' && (
              <p className="text-[11px] text-cat-subtext0 mt-0.5 line-clamp-2">
                {latestRelease.releaseNotes}
              </p>
            )}

            {isBusy && (
              <div className="mt-2">
                <div className="flex items-center justify-between text-[11px] text-cat-subtext0 mb-1">
                  <span>
                    {status === 'verifying'
                      ? t('Verifying SHA-256...', 'Проверка SHA-256...')
                      : t('Downloading update...', 'Загрузка обновления...')}
                  </span>
                  <span className="font-mono font-semibold text-cat-text">{progress}%</span>
                </div>
                <div className="h-1.5 w-full bg-cat-surface0 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-cat-green transition-all duration-150"
                    style={{ width: `${Math.max(4, Math.min(100, progress))}%` }}
                  />
                </div>
              </div>
            )}

            {status === 'permission_required' && (
              <p className="text-[11px] text-cat-yellow mt-1">
                {statusMessage ||
                  t(
                    'Allow app installs from Jellyfy in Android settings, then return here.',
                    'Разрешите установку обновлений из Jellyfy и вернитесь назад — установка продолжится.'
                  )}
              </p>
            )}

            {status === 'installing' && (
              <p className="text-[11px] text-cat-green mt-1">
                {t(
                  'Confirm installation in the Android dialog.',
                  'Подтвердите установку в системном окне Android.'
                )}
              </p>
            )}

            {status === 'error' && error && (
              <p className="text-[11px] text-cat-red mt-1 break-words">{error}</p>
            )}

            <div className="flex items-center gap-2 mt-2.5">
              {isBusy ? (
                <button
                  type="button"
                  onClick={cancelUpdate}
                  className="px-3 py-1.5 rounded-xl text-[11px] font-bold bg-cat-surface0 hover:bg-cat-surface1 text-cat-text"
                >
                  {t('Cancel', 'Отмена')}
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => startUpdate()}
                    className="px-3.5 py-1.5 rounded-xl text-[11px] font-bold bg-cat-green text-cat-base hover:opacity-90 flex items-center gap-1.5"
                  >
                    {status === 'error' ? (
                      <>
                        <RefreshCw className="w-3.5 h-3.5" />
                        {t('Retry', 'Повторить')}
                      </>
                    ) : supportsInAppUpdate ? (
                      <>
                        <Download className="w-3.5 h-3.5" />
                        {t('Update now', 'Обновить')}
                      </>
                    ) : (
                      <>
                        <Download className="w-3.5 h-3.5" />
                        {t('Download APK', 'Скачать APK')}
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={dismissBanner}
                    className="px-3 py-1.5 rounded-xl text-[11px] font-semibold bg-cat-surface0/80 hover:bg-cat-surface1 text-cat-subtext0"
                  >
                    {t('Later', 'Позже')}
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
