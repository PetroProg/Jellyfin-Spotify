import React, { useState, useEffect } from 'react';
import { Loader2, ArrowRight, HardDriveDownload, CloudUpload, RefreshCw } from 'lucide-react';
import { DownloadJob } from '../types';
import { apiRequest } from '../api/client';
import { useOfflineStore } from '../store/offlineStore';
import { usePlayerStore } from '../store/playerStore';
import { useI18nStore } from '../store/i18nStore';
import { useThemeStore } from '../store/themeStore';
import { subscribeOutbox, drainOutbox } from '../utils/outbox';

interface GlobalDownloadBarProps {
  onOpenPlaylist: (id: number) => void;
  onOpenLiked?: () => void;
  currentPlaylistId?: number | null;
  currentTab?: string;
}

export const GlobalDownloadBar: React.FC<GlobalDownloadBarProps> = React.memo(({
  onOpenPlaylist,
  onOpenLiked,
}) => {
  const t = useI18nStore((s) => s.t);
  const td = useI18nStore((s) => s.td);
  const isGlass = useThemeStore((s) => s.theme === 'liquid-glass');
  const hasCurrentTrack = usePlayerStore((s) => Boolean(s.currentTrack));
  const [backendJobs, setBackendJobs] = useState<DownloadJob[]>([]);
  const offlineProgressMap = useOfflineStore((s) => s.progress);
  const [pendingOutbox, setPendingOutbox] = useState(0);

  useEffect(() => {
    return subscribeOutbox((count) => setPendingOutbox(count));
  }, []);

  const hasActiveBackendJob = backendJobs.some((j) => j.status === 'downloading' || j.status === 'pending');

  const pollJobs = React.useCallback(async () => {
    if (typeof document !== 'undefined' && document.hidden) return;
    try {
      const data = await apiRequest<{ jobs: DownloadJob[] }>('/spotify/jobs');
      const nextJobs = data.jobs || [];
      setBackendJobs((prev) => {
        if (prev.length === nextJobs.length) {
          let same = true;
          for (let i = 0; i < prev.length; i++) {
            const a = prev[i];
            const b = nextJobs[i];
            if (
              a.id !== b.id ||
              a.status !== b.status ||
              a.downloaded_tracks !== b.downloaded_tracks ||
              a.total_tracks !== b.total_tracks ||
              a.current_track !== b.current_track
            ) {
              same = false;
              break;
            }
          }
          if (same) return prev;
        }
        return nextJobs;
      });
    } catch {
      // Ignore background poll errors (e.g. if not logged in or network blip)
    }
  }, []);

  useEffect(() => {
    pollJobs();
    const intervalMs = hasActiveBackendJob ? 3000 : 15000;
    const interval = setInterval(pollJobs, intervalMs);
    const onSoftRefresh = () => {
      pollJobs();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        pollJobs();
      }
    };
    window.addEventListener('jellyfy:soft_refresh', onSoftRefresh);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      clearInterval(interval);
      window.removeEventListener('jellyfy:soft_refresh', onSoftRefresh);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [pollJobs, hasActiveBackendJob]);

  const activeBackendJob = backendJobs.find((j) => j.status === 'downloading');

  // Check if any offline download is active
  const activeOfflineEntry = Object.entries(offlineProgressMap).find(
    ([_, p]) => p && p.inProgress
  );

  const hasBackend = !!activeBackendJob;
  const hasOffline = !!activeOfflineEntry;

  const mobileMarginClass = isGlass
    ? hasCurrentTrack
      ? 'mb-[calc(138px+max(10px,env(safe-area-inset-bottom)))] mx-3 rounded-2xl md:mb-2 md:mx-3'
      : 'mb-[calc(72px+max(10px,env(safe-area-inset-bottom)))] mx-3 rounded-2xl md:mb-2 md:mx-3'
    : hasCurrentTrack
      ? 'mb-[calc(116px+env(safe-area-inset-bottom))] md:mb-0'
      : 'mb-[calc(56px+env(safe-area-inset-bottom))] md:mb-0';

  if (!hasBackend && !hasOffline) {
    if (pendingOutbox > 0) {
      return (
        <div
          onClick={() => drainOutbox().catch(() => {})}
          className={`w-full max-w-full overflow-hidden box-border bg-cat-mantle/95 backdrop-blur-md border-t border-cat-blue/40 hover:border-cat-blue/60 transition-all shadow-2xl px-4 py-2 flex items-center justify-between gap-2.5 z-30 cursor-pointer select-none ${mobileMarginClass}`}
          title={t('Click to sync pending actions with server', 'Нажмите, чтобы синхронизировать ожидающие действия с сервером')}
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-7 h-7 rounded-lg bg-cat-blue/20 text-cat-blue flex items-center justify-center shrink-0">
              <CloudUpload className="w-4 h-4 animate-pulse" />
            </div>
            <div className="min-w-0">
              <p className="text-xs font-bold text-cat-text truncate">
                {t('Offline changes saved', 'Изменения сохранены локально')}
              </p>
              <p className="text-[11px] text-cat-subtext0 truncate">
                {t(
                  `${pendingOutbox} action(s) waiting to sync with server`,
                  `${pendingOutbox} действ. ожидают синхронизации с сервером`
                )}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-cat-blue hover:text-cat-text transition-colors shrink-0">
            <span>{t('Sync', 'Синхронизировать')}</span>
            <RefreshCw className="w-3 h-3" />
          </div>
        </div>
      );
    }
    return null;
  }

  // Handle click on the banner to navigate to active download
  const handleNavigate = () => {
    if (hasBackend && activeBackendJob?.playlist_id) {
      onOpenPlaylist(activeBackendJob.playlist_id);
    } else if (hasOffline && activeOfflineEntry) {
      const pId = Number(activeOfflineEntry[0]);
      if (pId === -1) {
        onOpenLiked?.();
      } else {
        onOpenPlaylist(pId);
      }
    }
  };

  return (
    <div
      onClick={handleNavigate}
      className={`w-full max-w-full overflow-hidden box-border bg-cat-mantle/95 backdrop-blur-md border-t border-cat-surface1/60 hover:border-cat-mauve/40 transition-all shadow-2xl px-4 py-2 flex flex-col sm:flex-row items-center justify-between gap-2.5 z-30 cursor-pointer select-none ${mobileMarginClass}`}
      title={t('Click to open playlist', 'Нажмите, чтобы открыть плейлист')}
    >
      <div className="flex items-center gap-3 min-w-0 w-full sm:w-auto overflow-hidden">
        <div className="w-7 h-7 rounded-lg bg-cat-mauve/20 text-cat-mauve flex items-center justify-center shrink-0">
          <Loader2 className="w-4 h-4 animate-spin" />
        </div>

        <div className="min-w-0 flex-1">
          {hasBackend && activeBackendJob && (
            <div className="flex items-center gap-2 flex-wrap min-w-0">
              <span className="text-xs font-bold text-cat-text truncate max-w-[200px] sm:max-w-none">
                ⚡ {t('Server:', 'Сервер:')} «{td(activeBackendJob.playlist_name)}»
              </span>
              <span className="text-[11px] font-mono text-cat-mauve font-semibold shrink-0">
                {activeBackendJob.downloaded_tracks}/{activeBackendJob.total_tracks}
              </span>
              {activeBackendJob.current_track && (
                <span className="text-[11px] text-cat-subtext0 truncate max-w-[160px] md:max-w-[320px] hidden sm:inline">
                  • {activeBackendJob.current_track}
                </span>
              )}
            </div>
          )}

          {hasOffline && activeOfflineEntry && (
            <div className="flex items-center gap-2 flex-wrap min-w-0">
              <span className="text-xs font-semibold text-cat-teal truncate flex items-center gap-1 max-w-[220px] sm:max-w-none">
                <HardDriveDownload className="w-3.5 h-3.5 inline shrink-0" />
                {t('Offline saving', 'Оффлайн-сохранение')}{' '}
                {Number(activeOfflineEntry[0]) === -1 ? t('"Liked Songs"', '«Любимые треки»') : ''}
              </span>
              <span className="text-[11px] font-mono text-cat-teal font-semibold shrink-0">
                {activeOfflineEntry[1].done}/{activeOfflineEntry[1].total}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Progress bar and open button */}
      <div className="flex items-center gap-3 w-full sm:w-auto justify-between sm:justify-end shrink-0 max-w-full overflow-hidden">
        {hasBackend && activeBackendJob && (
          <div className="flex-1 sm:flex-initial sm:w-36 bg-cat-surface0 h-1.5 rounded-full overflow-hidden shrink-0">
            <div
              className="bg-cat-mauve h-full rounded-full transition-all duration-300"
              style={{
                width: `${Math.max(
                  5,
                  Math.min(
                    100,
                    Math.round(
                      (activeBackendJob.downloaded_tracks /
                        (activeBackendJob.total_tracks || 1)) *
                        100
                    )
                  )
                )}%`,
              }}
            />
          </div>
        )}

        {hasOffline && activeOfflineEntry && (
          <div className="flex-1 sm:flex-initial sm:w-32 bg-cat-surface0 h-1.5 rounded-full overflow-hidden shrink-0">
            <div
              className="bg-cat-teal h-full rounded-full transition-all duration-300"
              style={{
                width: `${Math.max(
                  5,
                  Math.min(
                    100,
                    Math.round(
                      (activeOfflineEntry[1].done /
                        (activeOfflineEntry[1].total || 1)) *
                        100
                    )
                  )
                )}%`,
              }}
            />
          </div>
        )}

        <div className="flex items-center gap-1 text-[11px] font-semibold text-cat-mauve hover:text-cat-text transition-colors shrink-0">
          <span>{t('Open', 'Открыть')}</span>
          <ArrowRight className="w-3 h-3" />
        </div>
      </div>
    </div>
  );
});
