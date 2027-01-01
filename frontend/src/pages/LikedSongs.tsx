import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { Heart, Play, Shuffle, ArrowLeft, Download, Check, Loader2, RefreshCw, ArrowUpDown, ArrowUp, ArrowDown } from 'lucide-react';
import { Track, DownloadJob } from '../types';
import { apiRequest } from '../api/client';
import { useOfflineStore } from '../store/offlineStore';
import { getOfflinePlaylistData, saveOfflinePlaylistData, partitionCachedTracks } from '../utils/offline';
import { PlaylistDateSortBar } from '../components/PlaylistDateSortBar';
import { TrackRow } from '../components/TrackRow';
import { VirtualTrackList } from '../components/VirtualTrackList';
import { ContextMenu } from '../components/ContextMenu';
import { AddToPlaylistModal } from '../components/AddToPlaylistModal';
import { ScrollToTopButton } from '../components/ScrollToTopButton';
import { usePlayerStore } from '../store/playerStore';
import { useAuthStore } from '../store/authStore';
import { toast, confirmDialog } from '../store/toastStore';
import { useI18nStore, formatTrackCount } from '../store/i18nStore';
import { usePageRefresh } from '../utils/pullRefresh';
import {
  DateSortMode,
  PlaylistSortPref,
  SortField,
  loadPlaylistSortPref,
  savePlaylistSortPref,
  sortPlaylistTracks,
} from '../utils/playlistSort';

interface LikedSongsProps {
  onBack?: () => void;
}

const DEFAULT_LIKED_SORT: PlaylistSortPref = { field: 'date', asc: false };

export const LikedSongs: React.FC<LikedSongsProps> = ({ onBack }) => {
  const lang = useI18nStore((s) => s.lang);
  const t = useI18nStore((s) => s.t);
  const user = useAuthStore((s) => s.user);
  const isAdminAccount = Boolean(user?.is_admin || user?.id === 1);
  const LIKED_PLAYLIST_ID = -1;
  const CACHED_LIKED_TRACKS_KEY = 'jellyfy_cached_liked_tracks';

  const [tracks, setTracks] = useState<Track[]>(() => {
    try {
      const offline = getOfflinePlaylistData(LIKED_PLAYLIST_ID);
      if (offline && offline.tracks && offline.tracks.length > 0) return offline.tracks;
      const raw = localStorage.getItem(CACHED_LIKED_TRACKS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch (_) {}
    return [];
  });
  const [loading, setLoading] = useState(() => tracks.length === 0);
  const [menuState, setMenuState] = useState<{ track: Track; pos: { x: number; y: number } } | null>(null);
  const [addToPlaylistTrack, setAddToPlaylistTrack] = useState<Track | null>(null);
  const [activeJob, setActiveJob] = useState<DownloadJob | null>(null);
  const [syncingSpotify, setSyncingSpotify] = useState(false);
  const [spotifyConnected, setSpotifyConnected] = useState(false);
  const [sortPref, setSortPref] = useState<PlaylistSortPref>(() =>
    loadPlaylistSortPref(LIKED_PLAYLIST_ID, DEFAULT_LIKED_SORT)
  );
  const sortField = sortPref.field;
  const sortAsc = sortPref.asc;
  const containerRef = useRef<HTMLDivElement>(null);

  const applySort = useCallback((field: SortField, asc: boolean) => {
    const next: PlaylistSortPref = { field, asc };
    setSortPref(next);
    savePlaylistSortPref(LIKED_PLAYLIST_ID, next, DEFAULT_LIKED_SORT);
  }, []);

  const handleSort = useCallback(
    (field: SortField) => {
      if (sortField === field) {
        applySort(field, !sortAsc);
      } else {
        applySort(field, field === 'date' ? false : true);
      }
    },
    [sortField, sortAsc, applySort]
  );

  const handleSelectDateMode = useCallback(
    (mode: DateSortMode) => {
      if (mode === 'oldest') applySort('date', true);
      else applySort('date', false);
    },
    [applySort]
  );

  const sortedTracks = useMemo(
    () => sortPlaylistTracks(tracks, sortField, sortAsc),
    [tracks, sortField, sortAsc]
  );

  const isDownloaded = useOfflineStore((s) => s.downloadedIds.includes(LIKED_PLAYLIST_ID));
  const offlineProgress = useOfflineStore((s) => s.progress[LIKED_PLAYLIST_ID]);
  const startDownload = useOfflineStore((s) => s.startDownload);
  const removeDownload = useOfflineStore((s) => s.removeDownload);

  const downloading = !!offlineProgress?.inProgress;
  const progressText = offlineProgress ? `${offlineProgress.done}/${offlineProgress.total}` : '';

  const playTrack = usePlayerStore((s) => s.playTrack);
  const shufflePlay = usePlayerStore((s) => s.shufflePlay);
  const addToQueue = usePlayerStore((s) => s.addToQueue);
  const likedCount = usePlayerStore((s) => s.likedTrackIds.length);

  const tracksRef = useRef(sortedTracks);
  tracksRef.current = sortedTracks;

  const handlePlayRow = useCallback(
    (track: Track, index: number) => {
      playTrack(track, tracksRef.current, index, LIKED_PLAYLIST_ID);
    },
    [playTrack]
  );

  const handleOpenMenu = useCallback((e: React.MouseEvent, track: Track) => {
    setMenuState({ track, pos: { x: e.clientX, y: e.clientY } });
  }, []);

  const handleOpenPlaylists = useCallback((track: Track) => {
    setAddToPlaylistTrack(track);
  }, []);

  const loadLikes = async (force = false) => {
    try {
      const cachedVer = force ? '' : (localStorage.getItem('jellyfy_cached_liked_version') || '');
      const data = await apiRequest<{ upToDate?: boolean; version?: string; tracks?: Track[] }>(
        cachedVer ? `/likes?version=${encodeURIComponent(cachedVer)}` : '/likes',
        { silentOffline: true }
      );

      if (data.upToDate) {
        if (useOfflineStore.getState().isDownloaded(LIKED_PLAYLIST_ID) && tracks.length > 0) {
          useOfflineStore.getState().syncPlaylist(LIKED_PLAYLIST_ID, tracks);
        }
        return;
      }

      const loadedTracks = data.tracks || [];
      setTracks(loadedTracks);
      if (data.version) {
        try { localStorage.setItem('jellyfy_cached_liked_version', data.version); } catch (_) {}
      }

      // Synchronize playerStore's likedTrackIds so all UI components, buttons and context menus are in sync
      const ids = loadedTracks.map((t) => t.id);
      usePlayerStore.setState({ likedTrackIds: ids });
      try {
        localStorage.setItem('jellyfy_cached_liked_ids', JSON.stringify(ids));
      } catch (_) {}

      const likedPl = {
        id: LIKED_PLAYLIST_ID,
        name: 'Любимые треки',
        description: 'Ваша медиатека сохраненных композиций',
        created_at: new Date().toISOString(),
        track_count: loadedTracks.length,
        version: data.version,
      };
      saveOfflinePlaylistData(likedPl, loadedTracks, false, data.version);

      if (useOfflineStore.getState().isDownloaded(LIKED_PLAYLIST_ID)) {
        useOfflineStore.getState().syncPlaylist(LIKED_PLAYLIST_ID, loadedTracks, likedPl);
      }
    } catch (e) {
      console.warn('[LikedSongs] Network error, fallback to offline tracks:', e);
      const offline = getOfflinePlaylistData(LIKED_PLAYLIST_ID);
      if (offline && offline.tracks && offline.tracks.length > 0) {
        setTracks(offline.tracks);
        const ids = offline.tracks.map((t) => t.id);
        usePlayerStore.setState({ likedTrackIds: ids });
      } else {
        const raw = localStorage.getItem(CACHED_LIKED_TRACKS_KEY);
        if (raw) {
          try {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed) && parsed.length > 0) {
              setTracks(parsed);
              const ids = parsed.map((t: any) => t.id);
              usePlayerStore.setState({ likedTrackIds: ids });
            }
          } catch (_) {}
        }
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadLikes();
  }, []);

  useEffect(() => {
    if (!isAdminAccount) {
      setSpotifyConnected(false);
      return;
    }
    apiRequest<{ isConnected?: boolean; apiCooldown?: { active?: boolean } }>('/spotify/status', {
      silentOffline: true
    })
      .then((st) => {
        setSpotifyConnected(Boolean(st?.isConnected && !st?.apiCooldown?.active));
      })
      .catch(() => {});
  }, [isAdminAccount]);

  useEffect(() => {
    if (likedCount !== tracks.length) {
      loadLikes();
    }
  }, [likedCount]);

  const pollJobs = useCallback(async () => {
    if (typeof document !== 'undefined' && document.hidden) return;
    try {
      const data = await apiRequest<{ jobs: DownloadJob[] }>('/spotify/jobs');
      const likedJob = (data.jobs || []).find(
        (j) => (j.playlist_name === 'Любимые треки' || j.playlist_id === null) && (j.status === 'downloading' || j.status === 'pending')
      ) || null;
      setActiveJob((prev) => {
        if (
          prev?.id === likedJob?.id &&
          prev?.status === likedJob?.status &&
          prev?.downloaded_tracks === likedJob?.downloaded_tracks &&
          prev?.current_track === likedJob?.current_track
        ) {
          return prev;
        }
        return likedJob;
      });
    } catch (_) {}
  }, []);

  useEffect(() => {
    pollJobs();
    const intervalMs = activeJob ? 3000 : 15000;
    const interval = setInterval(pollJobs, intervalMs);
    return () => clearInterval(interval);
  }, [pollJobs, Boolean(activeJob)]);

  usePageRefresh(async () => {
    await Promise.allSettled([loadLikes(true), pollJobs()]);
  });

  // When Spotify is actively downloading liked tracks, live-refresh the track list
  useEffect(() => {
    if (!activeJob) return;
    const interval = setInterval(() => {
      loadLikes();
    }, 2500);
    return () => clearInterval(interval);
  }, [activeJob?.id, activeJob?.downloaded_tracks, activeJob?.status]);

  const handleSyncSpotify = async () => {
    if (syncingSpotify) return;
    setSyncingSpotify(true);
    try {
      const res = await apiRequest<any>('/spotify/import-liked', { method: 'POST' });
      toast.success(
        res.message ||
          t(
            'Started syncing Liked Songs. All your existing tracks on the site are preserved.',
            'Синхронизация любимых треков начата. Все треки на сайте сохранены.'
          )
      );
      pollJobs();
      loadLikes();
    } catch (err: any) {
      toast.error(err.message || t('Failed to sync with Spotify', 'Ошибка синхронизации со Spotify'));
      if (err?.status === 403) {
        setSpotifyConnected(false);
      }
    } finally {
      setSyncingSpotify(false);
    }
  };

  useEffect(() => {
    const handleBlacklisted = (e: any) => {
      const { trackId, title, artist } = e.detail || {};
      setTracks((prev) =>
        prev.filter(
          (t) =>
            t.id !== trackId &&
            !(
              t.title.toLowerCase() === (title || '').toLowerCase() &&
              t.artist.toLowerCase() === (artist || '').toLowerCase()
            )
        )
      );
    };
    window.addEventListener('jellyfy:track_blacklisted', handleBlacklisted);

    const handleTrackUpdated = (e: any) => {
      const updatedTrack: Track | undefined = e.detail;
      if (!updatedTrack || !updatedTrack.id) return;
      setTracks((prev) => {
        let changed = false;
        const next = prev.map((t) => {
          if (t.id === updatedTrack.id) {
            changed = true;
            return { ...t, ...updatedTrack, is_downloaded: updatedTrack.is_downloaded ?? 1 };
          }
          return t;
        });
        if (changed) {
          const offline = getOfflinePlaylistData(LIKED_PLAYLIST_ID);
          if (offline) {
            saveOfflinePlaylistData(offline.playlist, next, false, offline.version);
          }
        }
        return changed ? next : prev;
      });
    };
    window.addEventListener('jellyfy:track_updated', handleTrackUpdated);

    return () => {
      window.removeEventListener('jellyfy:track_blacklisted', handleBlacklisted);
      window.removeEventListener('jellyfy:track_updated', handleTrackUpdated);
    };
  }, []);

  const handleBlacklist = async (track: Track) => {
    try {
      await usePlayerStore.getState().blacklistTrack(track);
      toast.info(
        t(
          `"${track.title}" added to "Never Play" and removed from playlists`,
          `«${track.title}» добавлена в «Никогда не включать» и удалена из плейлистов`
        )
      );
    } catch (e: any) {
      toast.error(e.message || t('Failed to add to blacklist', 'Ошибка добавления в черный список'));
    }
  };

  useEffect(() => {
    const handleLikedChanged = (e: any) => {
      try {
        localStorage.removeItem('jellyfy_cached_liked_version');
      } catch (_) {}
      const { trackId, track, liked } = e.detail || {};
      if (liked && track && track.id > 0) {
        setTracks((prev) => {
          if (prev.some((t) => t.id === track.id)) return prev;
          return [{ ...track, added_at: track.added_at || new Date().toISOString() }, ...prev];
        });
      } else if (liked === false && trackId) {
        setTracks((prev) => prev.filter((t) => t.id !== trackId));
      } else {
        loadLikes();
      }
    };
    window.addEventListener('jellyfy:liked_tracks_changed', handleLikedChanged);
    return () => window.removeEventListener('jellyfy:liked_tracks_changed', handleLikedChanged);
  }, []);

  const handleToggleDownload = async () => {
    if (downloading) return;

    const likedPl = {
      id: LIKED_PLAYLIST_ID,
      name: 'Любимые треки',
      description: 'Ваша медиатека сохраненных композиций',
      created_at: new Date().toISOString(),
      track_count: tracks.length,
    };

    if (isDownloaded) {
      const { missingTracks } = await partitionCachedTracks(tracks);
      if (missingTracks.length > 0) {
        try {
          await startDownload(LIKED_PLAYLIST_ID, tracks, likedPl);
          toast.success(
            t(
              `Downloading ${missingTracks.length} new track(s) to device`,
              `Докачиваем новые треки (${missingTracks.length} шт.) на устройство`
            )
          );
        } catch (e: any) {
          toast.error(e.message || t('Failed to save offline', 'Ошибка сохранения оффлайн'));
        }
        return;
      }

      const ok = await confirmDialog({
        title: t('Remove offline Liked Songs?', 'Удалить любимые треки?'),
        message: t(
          'Are you sure you want to remove all downloaded Liked Songs from this device?',
          'Вы уверены, что хотите удалить все скачанные любимые треки из памяти устройства?'
        ),
        confirmText: t('Remove', 'Удалить'),
        cancelText: t('Cancel', 'Отмена'),
        isDestructive: true
      });
      if (!ok) return;

      try {
        await removeDownload(LIKED_PLAYLIST_ID, tracks);
        toast.info(t('Downloaded Liked Songs removed from device memory', 'Скачанные любимые треки удалены из памяти'));
      } catch (e: any) {
        toast.error(e.message || t('Failed to remove offline cache', 'Ошибка удаления из оффлайн'));
      }
    } else {
      try {
        await startDownload(LIKED_PLAYLIST_ID, tracks, likedPl);
        toast.success(t('Started downloading Liked Songs for offline', 'Скачивание любимых треков начато'));
      } catch (e: any) {
        toast.error(e.message || t('Failed to save offline', 'Ошибка сохранения оффлайн'));
      }
    }
  };

  return (
    <div
      ref={containerRef}
      className="flex-1 w-full max-w-full overflow-y-auto overflow-x-hidden px-4 md:px-8 py-6 pb-28 md:pb-24 select-none custom-scrollbar scroll-stable"
    >
      {onBack && (
        <button
          onClick={onBack}
          className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-xl bg-cat-surface0/80 hover:bg-cat-surface1 border border-cat-surface1/50 text-sm font-semibold text-cat-subtext0 hover:text-cat-text transition-all duration-200 mb-4 cursor-pointer active:scale-95 group shadow-sm w-fit"
          title={t('Go back', 'Вернуться назад')}
        >
          <ArrowLeft className="w-4 h-4 text-cat-mauve transition-transform group-hover:-translate-x-1" />
          <span>{t('Back', 'Назад')}</span>
        </button>
      )}

      {/* Header */}
      <div className="w-full max-w-full flex flex-col sm:flex-row items-center sm:items-end gap-5 mb-8 overflow-hidden">
        <div className="w-28 h-28 md:w-36 md:h-36 rounded-3xl bg-gradient-to-br from-cat-mauve to-cat-pink flex items-center justify-center text-cat-base shadow-xl flex-shrink-0">
          <Heart className="w-14 h-14 fill-current" />
        </div>
        <div className="w-full max-w-full flex-1 text-center sm:text-left min-w-0 px-2 sm:px-0">
          <span className="text-xs uppercase tracking-wider text-cat-subtext0 font-semibold block truncate">
            {t('Playlist', 'Плейлист')}
          </span>
          <h1 className="text-xl sm:text-2xl md:text-4xl font-extrabold text-cat-text mt-1 break-words line-clamp-2 sm:line-clamp-none leading-tight">
            {t('Liked Songs', 'Любимые треки')}
          </h1>
          <p className="text-xs text-cat-subtext0 mt-2">{formatTrackCount(tracks.length, lang)}</p>
          <div className="flex items-center justify-center sm:justify-start gap-3 mt-4 flex-wrap w-full max-w-full">
            <button
              onClick={() => sortedTracks.length > 0 && playTrack(sortedTracks[0], sortedTracks, 0, LIKED_PLAYLIST_ID)}
              disabled={sortedTracks.length === 0}
              className="flex items-center gap-2 px-5 py-2.5 rounded-full bg-cat-mauve text-cat-base font-bold hover:opacity-95 active:scale-95 transition-all disabled:opacity-40"
            >
              <Play className="w-4 h-4 fill-current" />
              {t('Play', 'Слушать')}
            </button>
            <button
              onClick={() => {
                if (sortedTracks.length > 0) {
                  shufflePlay(sortedTracks, LIKED_PLAYLIST_ID);
                }
              }}
              disabled={sortedTracks.length === 0}
              title={t('Shuffle', 'Перемешать')}
              className="p-2.5 rounded-full bg-cat-surface0 hover:bg-cat-surface1 text-cat-text active:scale-95 transition-all disabled:opacity-40 cursor-pointer"
            >
              <Shuffle className="w-4 h-4" />
            </button>

            <button
              onClick={handleToggleDownload}
              disabled={tracks.length === 0 || downloading}
              title={
                isDownloaded
                  ? t('Remove from offline', 'Удалить из оффлайн')
                  : t('Download all Liked Songs for offline', 'Скачать все любимые треки оффлайн')
              }
              className={`flex items-center gap-1.5 p-2.5 rounded-full active:scale-95 transition-all disabled:opacity-40 cursor-pointer shrink-0 ${
                isDownloaded
                  ? 'bg-cat-green/20 text-cat-green border border-cat-green/30'
                  : 'bg-cat-surface0 hover:bg-cat-surface1 text-cat-subtext0 hover:text-cat-text'
              }`}
            >
              {downloading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin text-cat-mauve" />
                  <span className="text-xs font-mono">{progressText}</span>
                </>
              ) : isDownloaded ? (
                <Check className="w-4 h-4" />
              ) : (
                <Download className="w-4 h-4" />
              )}
            </button>

            {spotifyConnected && (
              <button
                onClick={handleSyncSpotify}
                disabled={Boolean(syncingSpotify || (activeJob && (activeJob.status === 'downloading' || activeJob.status === 'pending')))}
                title={t(
                  'Sync with Spotify: downloads missing tracks from your Spotify account without deleting any tracks on the site',
                  'Синхронизировать со Spotify: догрузит треки из аккаунта Spotify без удаления треков с сайта'
                )}
                className="flex items-center gap-1.5 px-3.5 py-2.5 rounded-full bg-cat-surface0 hover:bg-cat-surface1 text-cat-subtext0 hover:text-cat-mauve active:scale-95 transition-all text-xs font-semibold disabled:opacity-50 cursor-pointer shrink-0"
              >
                {syncingSpotify || (activeJob && (activeJob.status === 'downloading' || activeJob.status === 'pending')) ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin text-cat-mauve" />
                    <span className="hidden sm:inline">{t('Syncing...', 'Синхронизация...')}</span>
                  </>
                ) : (
                  <>
                    <RefreshCw className="w-4 h-4 text-cat-mauve" />
                    <span className="hidden sm:inline">{t('Sync Spotify', 'Синхронизировать Spotify')}</span>
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Live Spotify Download Banner */}
      {activeJob && (activeJob.status === 'downloading' || activeJob.status === 'pending') && (
        <div className="mb-6 p-4 rounded-2xl bg-cat-surface0/60 border border-cat-mauve/30 shadow-lg flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-cat-mauve/20 text-cat-mauve flex items-center justify-center shrink-0">
              <Loader2 className="w-5 h-5 animate-spin" />
            </div>
            <div className="min-w-0">
              <h4 className="text-sm font-bold text-cat-text">
                {t('Syncing: downloading new Liked Songs', 'Синхронизация: догрузка новых любимых треков')}
              </h4>
              <p className="text-xs text-cat-subtext0 truncate max-w-[240px] sm:max-w-md">
                {activeJob.current_track
                  ? t(`Downloading: ${activeJob.current_track}`, `Скачивается: ${activeJob.current_track}`)
                  : t('Preparing tracks...', 'Подготовка треков...')}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3 w-full sm:w-auto shrink-0 justify-between sm:justify-end">
            <span className="text-xs font-mono font-bold text-cat-mauve shrink-0">
              {activeJob.downloaded_tracks || 0} / {activeJob.total_tracks || 0}
            </span>
            <div className="w-24 sm:w-32 bg-cat-surface1 h-2 rounded-full overflow-hidden shrink-0">
              <div
                className="bg-cat-mauve h-full rounded-full transition-all duration-300"
                style={{
                  width: `${Math.max(5, Math.min(100, Math.round(((activeJob.downloaded_tracks || 0) / (activeJob.total_tracks || 1)) * 100)))}%`
                }}
              />
            </div>
          </div>
        </div>
      )}

      {/* Date Added Sort Control (mobile + desktop, saved for Liked Songs) */}
      {tracks.length > 0 && (
        <PlaylistDateSortBar
          sortField={sortField}
          sortAsc={sortAsc}
          showDefaultOption={false}
          onSelectDateMode={handleSelectDateMode}
        />
      )}

      {/* Sorting / Table Header */}
      <div className="border-b border-cat-surface0/60 pb-2 mb-2 flex items-center justify-between text-xs font-semibold text-cat-subtext0 px-2 sm:px-3 w-full max-w-full">
        <div className="flex items-center gap-3 sm:gap-4 flex-1 md:w-2/5 md:flex-initial min-w-0">
          <button
            type="button"
            onClick={() => applySort('date', false)}
            title={t('Newest first', 'Сначала новые')}
            className={`w-6 text-center shrink-0 transition-colors cursor-pointer ${
              sortField === 'date' && !sortAsc ? 'text-cat-mauve' : 'hover:text-cat-text'
            }`}
          >
            #
          </button>
          <button
            type="button"
            onClick={() => handleSort('title')}
            className={`flex items-center gap-1 transition-colors truncate cursor-pointer ${
              sortField === 'title' ? 'text-cat-mauve' : 'hover:text-cat-text'
            }`}
          >
            {t('Title', 'Название')}{' '}
            {sortField === 'title' ? (
              sortAsc ? <ArrowUp className="w-3 h-3 shrink-0" /> : <ArrowDown className="w-3 h-3 shrink-0" />
            ) : (
              <ArrowUpDown className="w-3 h-3 shrink-0 opacity-70" />
            )}
          </button>
        </div>
        <div className="hidden md:flex items-center w-1/5 pr-3">
          <button
            type="button"
            onClick={() => handleSort('artist')}
            className={`flex items-center gap-1 transition-colors cursor-pointer ${
              sortField === 'artist' ? 'text-cat-mauve' : 'hover:text-cat-text'
            }`}
          >
            {t('Artist', 'Исполнитель')}{' '}
            {sortField === 'artist' ? (
              sortAsc ? <ArrowUp className="w-3 h-3" /> : <ArrowDown className="w-3 h-3" />
            ) : (
              <ArrowUpDown className="w-3 h-3 opacity-70" />
            )}
          </button>
        </div>
        <div className="hidden lg:flex items-center w-1/5 pr-3">
          <button
            type="button"
            onClick={() => handleSort('album')}
            className={`flex items-center gap-1 transition-colors cursor-pointer ${
              sortField === 'album' ? 'text-cat-mauve' : 'hover:text-cat-text'
            }`}
          >
            {t('Album', 'Альбом')}{' '}
            {sortField === 'album' ? (
              sortAsc ? <ArrowUp className="w-3 h-3" /> : <ArrowDown className="w-3 h-3" />
            ) : (
              <ArrowUpDown className="w-3 h-3 opacity-70" />
            )}
          </button>
        </div>
        <div className="hidden xl:flex items-center w-28 pr-3">
          <button
            type="button"
            onClick={() => handleSort('date')}
            className={`flex items-center gap-1 transition-colors cursor-pointer ${
              sortField === 'date' ? 'text-cat-mauve' : 'hover:text-cat-text'
            }`}
          >
            {t('Date', 'Дата')}{' '}
            {sortField === 'date' ? (
              sortAsc ? <ArrowUp className="w-3 h-3" /> : <ArrowDown className="w-3 h-3" />
            ) : (
              <ArrowUpDown className="w-3 h-3 opacity-70" />
            )}
          </button>
        </div>
        <div className="flex items-center gap-3 sm:gap-6 shrink-0">
          <button
            type="button"
            onClick={() => handleSort('duration')}
            className={`flex items-center gap-1 transition-colors cursor-pointer ${
              sortField === 'duration' ? 'text-cat-mauve' : 'hover:text-cat-text'
            }`}
          >
            {t('Time', 'Время')}{' '}
            {sortField === 'duration' ? (
              sortAsc ? <ArrowUp className="w-3 h-3 shrink-0" /> : <ArrowDown className="w-3 h-3 shrink-0" />
            ) : (
              <ArrowUpDown className="w-3 h-3 shrink-0 opacity-70" />
            )}
          </button>
          <span className="w-7 shrink-0" />
        </div>
      </div>

      {/* Tracklist */}
      <div>
        {loading ? (
          <div className="py-12 text-center text-cat-subtext0 text-sm">
            {t('Loading Liked Songs...', 'Загрузка любимых треков...')}
          </div>
        ) : sortedTracks.length === 0 ? (
          <div className="py-12 text-center text-cat-subtext0 text-sm">
            {t('You do not have any Liked Songs yet', 'У вас пока нет любимых треков')}
          </div>
        ) : (
          <VirtualTrackList
            items={sortedTracks}
            containerRef={containerRef}
            getItemKey={(track) => track.id}
            renderItem={(track, i) => (
              <TrackRow
                track={track}
                index={i}
                playlistName="Любимые треки"
                isLikedOverride={true}
                showDateInline={sortField === 'date'}
                onPlay={handlePlayRow}
                onOpenMenu={handleOpenMenu}
                onOpenPlaylists={handleOpenPlaylists}
              />
            )}
          />
        )}
      </div>

      {menuState && (
        <ContextMenu
          track={menuState.track}
          position={menuState.pos}
          onClose={() => setMenuState(null)}
          onAddToQueue={(t) => addToQueue(t)}
          onBlacklist={handleBlacklist}
        />
      )}

      {addToPlaylistTrack && (
        <AddToPlaylistModal
          track={addToPlaylistTrack}
          isOpen={!!addToPlaylistTrack}
          onClose={() => setAddToPlaylistTrack(null)}
          onUpdated={loadLikes}
        />
      )}

      {/* Floating Scroll to Top Arrow */}
      <ScrollToTopButton containerRef={containerRef} />
    </div>
  );
};
