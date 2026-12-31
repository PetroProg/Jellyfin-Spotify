import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, Loader2, RefreshCw, Search, X } from 'lucide-react';
import { Playlist, Track } from '../types';
import { apiRequest } from '../api/client';
import { PlaylistHeader } from '../components/PlaylistHeader';
import { PlaylistDateSortBar } from '../components/PlaylistDateSortBar';
import { TrackRow } from '../components/TrackRow';
import { VirtualTrackList } from '../components/VirtualTrackList';
import { ContextMenu } from '../components/ContextMenu';
import { AddToPlaylistModal } from '../components/AddToPlaylistModal';
import { ScrollToTopButton } from '../components/ScrollToTopButton';
import { usePlayerStore } from '../store/playerStore';
import { toast } from '../store/toastStore';
import { useOfflineStore } from '../store/offlineStore';
import { getOfflinePlaylistData, saveOfflinePlaylistData, removeTrackFromOfflinePlaylist } from '../utils/offline';
import { useI18nStore } from '../store/i18nStore';
import { usePageRefresh } from '../utils/pullRefresh';
import {
  DateSortMode,
  PlaylistSortPref,
  SortField,
  loadPlaylistSortPref,
  savePlaylistSortPref,
  sortPlaylistTracks,
} from '../utils/playlistSort';

interface PlaylistViewProps {
  playlistId: number;
  onBack?: () => void;
  onDeleted?: () => void;
  onRenamed?: () => void;
}

const DEFAULT_PLAYLIST_SORT: PlaylistSortPref = { field: 'position', asc: true };

export const PlaylistView: React.FC<PlaylistViewProps> = ({ playlistId, onBack, onDeleted, onRenamed }) => {
  const t = useI18nStore((s) => s.t);
  const [initialOffline] = useState(() => getOfflinePlaylistData(Number(playlistId)));
  const [playlist, setPlaylist] = useState<Playlist | null>(() => initialOffline?.playlist || null);
  const [tracks, setTracks] = useState<Track[]>(() => initialOffline?.tracks || []);
  const [activeJob, setActiveJob] = useState<any>(null);
  const [loading, setLoading] = useState(() => !initialOffline?.playlist);
  const [resuming, setResuming] = useState(false);
  const [sortPref, setSortPref] = useState<PlaylistSortPref>(() =>
    loadPlaylistSortPref(Number(playlistId), DEFAULT_PLAYLIST_SORT)
  );
  const sortField = sortPref.field;
  const sortAsc = sortPref.asc;
  const [menuState, setMenuState] = useState<{ track: Track; pos: { x: number; y: number } } | null>(null);
  const [addToPlaylistTrack, setAddToPlaylistTrack] = useState<Track | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const searchInputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const activePlaylistIdRef = useRef<number>(Number(playlistId));
  const initializedPlaylistIdRef = useRef<number>(Number(playlistId));
  const requestSeqRef = useRef<number>(0);

  const playTrack = usePlayerStore((s) => s.playTrack);
  const shufflePlay = usePlayerStore((s) => s.shufflePlay);
  const addToQueue = usePlayerStore((s) => s.addToQueue);

  usePageRefresh(() => loadData(true, true));

  const handleResume = async () => {
    if (resuming) return;
    setResuming(true);
    try {
      await apiRequest(`/playlists/${playlistId}/resume`, { method: 'POST', silentOffline: true });
      toast.info(t('Download resumed', 'Возобновление загрузки начато'));
      await loadData();
    } catch (err: any) {
      toast.error(err.message || t('Failed to resume download', 'Ошибка возобновления загрузки'));
    } finally {
      setResuming(false);
    }
  };

  const loadData = async (silent = false, forceFull = false) => {
    const targetId = Number(playlistId);
    const reqSeq = ++requestSeqRef.current;

    try {
      const cached = forceFull ? null : getOfflinePlaylistData(targetId);
      const baseTracks = cached?.tracks || [];
      const currentVer = !forceFull && cached?.version && baseTracks.length > 0 ? cached.version : '';
      const maxPos = baseTracks.reduce((max, t) => Math.max(max, t.position ?? -1), -1);
      const knownCount = baseTracks.length;

      const isColdFetch = !forceFull && baseTracks.length === 0 && !currentVer;
      const params = new URLSearchParams();
      if (currentVer) params.append('version', currentVer);
      if (knownCount > 0 && currentVer) {
        params.append('knownCount', String(knownCount));
        params.append('knownMaxPos', String(maxPos));
      }
      if (isColdFetch) {
        params.append('limit', '80');
        params.append('offset', '0');
      }

      const queryString = params.toString() ? `?${params.toString()}` : '';
      if (!silent && !cached?.playlist) setLoading(true);

      const data = await apiRequest<{
        upToDate?: boolean;
        delta?: boolean;
        deltaDownloadedOnly?: boolean;
        version?: string;
        playlist: Playlist;
        tracks?: Track[];
        addedTracks?: Track[];
        downloadedIds?: number[];
        activeJob?: any;
        partial?: boolean;
        hasMore?: boolean;
        nextOffset?: number;
      }>(`/playlists/${targetId}${queryString}`, { silentOffline: true });

      // Ignore stale responses if user already switched to another playlist or a newer request started
      if (activePlaylistIdRef.current !== targetId || requestSeqRef.current !== reqSeq) {
        return;
      }
      if (data.playlist && Number(data.playlist.id) !== targetId) {
        return;
      }

      if (data.upToDate) {
        if (baseTracks.length === 0 && Number((data.playlist as any)?.track_count || 0) > 0 && !forceFull) {
          // Cache had no valid tracks despite matching version: force a full fetch
          await loadData(silent, true);
          return;
        }
        if (data.playlist) {
          setPlaylist((prev) =>
            prev &&
            prev.id === data.playlist.id &&
            prev.name === data.playlist.name &&
            prev.description === data.playlist.description &&
            prev.cover_url === data.playlist.cover_url &&
            prev.track_count === data.playlist.track_count
              ? prev
              : data.playlist
          );
        }
        setTracks((prev) => (prev.length === baseTracks.length && prev.length > 0 ? prev : baseTracks));
        setActiveJob((prev: any) => {
          const nextJob = data.activeJob || null;
          if (
            prev?.id === nextJob?.id &&
            prev?.status === nextJob?.status &&
            prev?.downloaded_tracks === nextJob?.downloaded_tracks &&
            prev?.current_track === nextJob?.current_track
          ) {
            return prev;
          }
          return nextJob;
        });
        return;
      }

      if (data.deltaDownloadedOnly && Array.isArray(data.downloadedIds)) {
        const dlSet = new Set<number>(data.downloadedIds);
        const updatedTracks = baseTracks.map((tr) => ({
          ...tr,
          is_downloaded: dlSet.has(tr.id) ? 1 : 0,
        }));
        setPlaylist(data.playlist);
        setTracks(updatedTracks);
        setActiveJob(data.activeJob || null);
        usePlayerStore.getState().updateQueueIfCurrent(targetId, updatedTracks);
        saveOfflinePlaylistData(data.playlist, updatedTracks, false, data.version);
        if (useOfflineStore.getState().isDownloaded(targetId)) {
          useOfflineStore.getState().syncPlaylist(targetId, updatedTracks, data.playlist);
        }
        return;
      }

      if (data.delta && data.addedTracks) {
        const existingIds = new Set(baseTracks.map((t) => t.id));
        const newTracks = data.addedTracks.filter((t) => !existingIds.has(t.id));
        const updatedTracks = [...baseTracks, ...newTracks];
        setPlaylist(data.playlist);
        setTracks(updatedTracks);
        setActiveJob(data.activeJob || null);
        usePlayerStore.getState().updateQueueIfCurrent(targetId, updatedTracks);
        saveOfflinePlaylistData(data.playlist, updatedTracks, false, data.version);
        if (useOfflineStore.getState().isDownloaded(targetId)) {
          useOfflineStore.getState().syncPlaylist(targetId, updatedTracks, data.playlist);
        }
        return;
      }

      const firstBatch = data.tracks || [];
      setPlaylist(data.playlist);
      setTracks(firstBatch);
      setActiveJob(data.activeJob || null);
      setLoading(false);

      // If this was a fast first-page cold load and more tracks exist, fetch remaining pages in background
      if (data.hasMore && typeof data.nextOffset === 'number') {
        try {
          let mergedTracks = [...firstBatch];
          const existingIds = new Set(firstBatch.map((tr) => tr.id));
          let finalPlaylist = data.playlist;
          let finalVersion = data.version;
          let nextOff: number | undefined = data.nextOffset;
          let more = true;

          interface PlaylistTailPage {
            version?: string;
            playlist?: Playlist;
            tracks?: Track[];
            activeJob?: any;
            hasMore?: boolean;
            nextOffset?: number;
          }

          while (more && typeof nextOff === 'number') {
            const tail: PlaylistTailPage = await apiRequest<PlaylistTailPage>(
              `/playlists/${targetId}?offset=${nextOff}&limit=2000`,
              { silentOffline: true }
            );

            if (activePlaylistIdRef.current !== targetId || requestSeqRef.current !== reqSeq) {
              return;
            }
            const tailTracks = (tail.tracks || []).filter((tr) => !existingIds.has(tr.id));
            for (const tr of tailTracks) existingIds.add(tr.id);
            mergedTracks = [...mergedTracks, ...tailTracks];
            if (tail.playlist) finalPlaylist = tail.playlist;
            if (tail.version) finalVersion = tail.version;
            if (tail.activeJob !== undefined) setActiveJob(tail.activeJob || null);

            more = Boolean(tail.hasMore) && tailTracks.length > 0 && typeof tail.nextOffset === 'number';
            nextOff = tail.nextOffset;
          }

          setPlaylist(finalPlaylist);
          setTracks(mergedTracks);
          usePlayerStore.getState().updateQueueIfCurrent(targetId, mergedTracks);
          saveOfflinePlaylistData(finalPlaylist, mergedTracks, false, finalVersion);
          if (useOfflineStore.getState().isDownloaded(targetId)) {
            useOfflineStore.getState().syncPlaylist(targetId, mergedTracks, finalPlaylist);
          }
        } catch (tailErr) {
          console.warn('[PlaylistView] Failed to load remaining tracks page:', tailErr);
        }
        return;
      }

      usePlayerStore.getState().updateQueueIfCurrent(targetId, firstBatch);
      saveOfflinePlaylistData(data.playlist, firstBatch, false, data.version);
      if (useOfflineStore.getState().isDownloaded(targetId)) {
        useOfflineStore.getState().syncPlaylist(targetId, firstBatch, data.playlist);
      }
    } catch (e: any) {
      if (activePlaylistIdRef.current !== targetId || requestSeqRef.current !== reqSeq) {
        return;
      }
      console.warn('[PlaylistView] Network error or offline, fallback to offline cache:', e);
      const offline = getOfflinePlaylistData(targetId);
      if (offline && offline.playlist) {
        setPlaylist(offline.playlist);
        setTracks(offline.tracks || []);
      }
    } finally {
      if (activePlaylistIdRef.current === targetId && requestSeqRef.current === reqSeq) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    const targetId = Number(playlistId);
    activePlaylistIdRef.current = targetId;

    if (initializedPlaylistIdRef.current !== targetId) {
      initializedPlaylistIdRef.current = targetId;
      setActiveJob(null);
      setMenuState(null);
      setSearchOpen(false);
      setSearchQuery('');
      setSortPref(loadPlaylistSortPref(targetId, DEFAULT_PLAYLIST_SORT));

      const cached = getOfflinePlaylistData(targetId);
      if (cached?.playlist) {
        setPlaylist(cached.playlist);
        setTracks(cached.tracks || []);
        setLoading((cached.tracks || []).length === 0 && !cached.version);
      } else {
        setPlaylist(null);
        setTracks([]);
        setLoading(true);
      }
    }
    loadData();
  }, [playlistId]);

  // Auto-refresh when downloads are in progress
  useEffect(() => {
    if (!activeJob || (activeJob.status !== 'downloading' && activeJob.status !== 'pending')) return;
    const interval = setInterval(() => {
      loadData(true);
    }, 2500);
    return () => clearInterval(interval);
  }, [playlistId, activeJob?.status, activeJob?.downloaded_tracks, activeJob?.current_track]);

  const applySort = useCallback(
    (field: SortField, asc: boolean) => {
      const next: PlaylistSortPref = { field, asc };
      setSortPref(next);
      savePlaylistSortPref(Number(playlistId), next, DEFAULT_PLAYLIST_SORT);
    },
    [playlistId]
  );

  const handleSort = useCallback(
    (field: SortField) => {
      if (sortField === field) {
        applySort(field, !sortAsc);
      } else {
        // Clicking Date column defaults to newest first; other columns default ascending
        applySort(field, field === 'date' ? false : true);
      }
    },
    [sortField, sortAsc, applySort]
  );

  const handleSelectDateMode = useCallback(
    (mode: DateSortMode) => {
      if (mode === 'default') applySort('position', true);
      else if (mode === 'newest') applySort('date', false);
      else applySort('date', true);
    },
    [applySort]
  );

  const sortedTracks = useMemo(
    () => sortPlaylistTracks(tracks, sortField, sortAsc),
    [tracks, sortField, sortAsc]
  );

  const sortedIndexById = useMemo(() => {
    const map = new Map<number, number>();
    sortedTracks.forEach((tr, idx) => {
      if (!map.has(tr.id)) map.set(tr.id, idx);
    });
    return map;
  }, [sortedTracks]);

  const normalizedSearch = searchQuery.trim().toLowerCase();
  const visibleTracks = useMemo(() => {
    if (!normalizedSearch) return sortedTracks;
    const searchTokens = normalizedSearch.split(/\s+/).filter(Boolean);
    if (searchTokens.length === 0) return sortedTracks;
    return sortedTracks.filter((tr) => {
      const haystack = `${tr.title || ''} ${tr.artist || ''} ${tr.album || ''}`.toLowerCase();
      return searchTokens.every((tok) => haystack.includes(tok));
    });
  }, [sortedTracks, normalizedSearch]);

  const sortedTracksRef = useRef(sortedTracks);
  sortedTracksRef.current = sortedTracks;

  const handlePlayRow = useCallback(
    (track: Track, fullIdx: number) => {
      playTrack(track, sortedTracksRef.current, fullIdx, Number(playlistId));
    },
    [playTrack, playlistId]
  );

  const handleOpenMenu = useCallback((e: React.MouseEvent, track: Track) => {
    setMenuState({ track, pos: { x: e.clientX, y: e.clientY } });
  }, []);

  const handleOpenPlaylists = useCallback((track: Track) => {
    setAddToPlaylistTrack(track);
  }, []);

  const handleToggleSearch = () => {
    setSearchOpen((prev) => {
      const next = !prev;
      if (!next) {
        setSearchQuery('');
      } else {
        requestAnimationFrame(() => searchInputRef.current?.focus());
      }
      return next;
    });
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
        if (changed && playlist) {
          saveOfflinePlaylistData(playlist, next);
        }
        return changed ? next : prev;
      });
    };
    window.addEventListener('jellyfy:track_updated', handleTrackUpdated);

    const handlePlaylistUpdated = (e: any) => {
      if (Number(e.detail) === Number(playlistId)) {
        loadData(true, true);
      }
    };
    window.addEventListener('jellyfy:playlist_updated', handlePlaylistUpdated);

    return () => {
      window.removeEventListener('jellyfy:track_blacklisted', handleBlacklisted);
      window.removeEventListener('jellyfy:track_updated', handleTrackUpdated);
      window.removeEventListener('jellyfy:playlist_updated', handlePlaylistUpdated);
    };
  }, [playlistId, playlist]);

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

  const handleRemoveTrack = async (track: Track) => {
    // 1. Optimistic UI update instantly (0 ms)
    setTracks((prev) => prev.filter((t) => t.id !== track.id));
    removeTrackFromOfflinePlaylist(Number(playlistId), track.id);
    setPlaylist((prev) =>
      prev ? { ...prev, track_count: Math.max(0, (prev.track_count || 1) - 1) } : prev
    );
    toast.success(t('Track removed from playlist', 'Трек удален из плейлиста'));

    // 2. Dispatch DELETE mutation (absorbed into Outbox if offline/timeout)
    try {
      await apiRequest(`/playlists/${playlistId}/tracks/${track.id}`, {
        method: 'DELETE',
        silentOffline: true,
        coalesceKey: `playlist_track_${playlistId}_${track.id}`,
      });
    } catch (e: any) {
      console.warn('[PlaylistView] Remove track queued offline or error handled silently:', e);
    }
  };

  if (loading) {
    return (
      <div className="flex-1 flex items-center justify-center text-cat-subtext0">
        {t('Loading playlist...', 'Загрузка плейлиста...')}
      </div>
    );
  }

  if (!playlist) {
    return (
      <div className="flex-1 flex items-center justify-center text-cat-subtext0">
        {t('Playlist not found', 'Плейлист не найден')}
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className="flex-1 w-full max-w-full overflow-y-auto overflow-x-hidden px-4 md:px-8 py-4 pb-28 md:pb-24 select-none custom-scrollbar scroll-stable"
    >
      <PlaylistHeader
        playlist={playlist}
        tracks={sortedTracks}
        activeJob={activeJob}
        onBack={onBack}
        onPlayAll={() => visibleTracks.length > 0 && playTrack(visibleTracks[0], visibleTracks, 0, Number(playlistId))}
        onShuffleAll={() => {
          if (visibleTracks.length > 0) {
            shufflePlay(visibleTracks, Number(playlistId));
          }
        }}
        searchOpen={searchOpen}
        hasSearchQuery={normalizedSearch.length > 0}
        onToggleSearch={handleToggleSearch}
        onCoverChange={(newUrl) => setPlaylist(prev => prev ? { ...prev, cover_url: newUrl } : null)}
        onRename={(newName, newDesc) => {
          setPlaylist(prev => prev ? { ...prev, name: newName, description: newDesc !== undefined ? newDesc : prev.description } : null);
          onRenamed?.();
        }}
        onDelete={onDeleted || onBack}
      />

      {/* In-Playlist Search Bar */}
      {searchOpen && (
        <div className="mb-4 relative flex items-center">
          <Search className="w-4 h-4 text-cat-subtext0 absolute left-3.5 pointer-events-none" />
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setSearchQuery('');
                setSearchOpen(false);
              }
            }}
            placeholder={t('Search in this playlist...', 'Поиск в этом плейлисте...')}
            className="w-full bg-cat-surface0/80 border border-cat-surface1/50 focus:border-cat-mauve rounded-2xl pl-10 pr-24 py-2.5 text-sm text-cat-text placeholder:text-cat-subtext0/70 focus:outline-none transition-colors"
          />
          <div className="absolute right-2.5 flex items-center gap-1.5">
            {normalizedSearch.length > 0 && (
              <span className="text-[11px] font-semibold text-cat-subtext0 bg-cat-mantle px-2 py-0.5 rounded-lg">
                {visibleTracks.length}/{sortedTracks.length}
              </span>
            )}
            <button
              type="button"
              onClick={() => {
                if (searchQuery) {
                  setSearchQuery('');
                  searchInputRef.current?.focus();
                } else {
                  setSearchOpen(false);
                }
              }}
              className="p-1 rounded-lg text-cat-subtext0 hover:text-cat-text hover:bg-cat-surface1 transition cursor-pointer"
              title={searchQuery ? t('Clear search', 'Очистить поиск') : t('Close search', 'Закрыть поиск')}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Live Download Banner */}
      {activeJob && (activeJob.status === 'downloading' || tracks.length < (activeJob.total_tracks || 0)) && (
        <div className="mb-4 p-4 rounded-2xl bg-cat-mantle border border-cat-mauve/40 shadow-lg overflow-hidden w-full max-w-full box-border">
          <div className="flex items-center justify-between mb-2 gap-2">
            <div className="flex items-center gap-2.5 min-w-0 flex-1">
              {activeJob.status === 'downloading' ? (
                <Loader2 className="w-4 h-4 animate-spin text-cat-mauve shrink-0" />
              ) : (
                <RefreshCw className="w-4 h-4 text-cat-subtext0 shrink-0" />
              )}
              <div className="min-w-0 flex-1">
                <p className="text-xs font-bold text-cat-text truncate">
                  {activeJob.status === 'downloading'
                    ? t('Downloading tracks in high quality in the background', 'Идет фоновая загрузка треков в высоком качестве')
                    : t('Playlist download was paused', 'Загрузка плейлиста была приостановлена')}
                </p>
                <p className="text-[11px] text-cat-subtext0 truncate">
                  {activeJob.status === 'downloading'
                    ? activeJob.current_track
                      ? t(`Downloading: ${activeJob.current_track}`, `Качается: ${activeJob.current_track}`)
                      : t('Searching and downloading audio...', 'Поиск и загрузка аудио...')
                    : t(
                        `Downloaded ${tracks.length} of ${activeJob.total_tracks} tracks`,
                        `Скачано ${tracks.length} из ${activeJob.total_tracks} треков`
                      )}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0 ml-1">
              <span className="text-xs font-black text-cat-mauve whitespace-nowrap">
                {activeJob.downloaded_tracks || tracks.length} / {activeJob.total_tracks}
              </span>
              <button
                onClick={handleResume}
                disabled={resuming}
                title={t('Resume / verify download', 'Возобновить / проверить загрузку')}
                className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-cat-surface0 hover:bg-cat-surface1 text-xs text-cat-subtext0 hover:text-cat-text transition-colors disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${resuming ? 'animate-spin text-cat-mauve' : ''}`} />
                <span className="hidden sm:inline">
                  {resuming ? t('Starting...', 'Запуск...') : t('Resume', 'Возобновить')}
                </span>
              </button>
            </div>
          </div>
          {/* Progress Bar */}
          <div className="w-full bg-cat-surface0 rounded-full h-1.5 overflow-hidden">
            <div
              className="bg-cat-mauve h-full rounded-full transition-all duration-500 ease-out"
              style={{
                width: `${Math.max(4, Math.min(100, (((activeJob.downloaded_tracks || tracks.length) || 0) / (activeJob.total_tracks || 1)) * 100))}%`
              }}
            />
          </div>
        </div>
      )}

      {/* Date Added Sort Control (mobile + desktop, saved per playlist) */}
      {tracks.length > 0 && (
        <PlaylistDateSortBar
          sortField={sortField}
          sortAsc={sortAsc}
          showDefaultOption={true}
          onSelectDateMode={handleSelectDateMode}
        />
      )}

      {/* Sorting / Table Header */}
      <div className="border-b border-cat-surface0/60 pb-2 mb-2 flex items-center justify-between text-xs font-semibold text-cat-subtext0 px-2 sm:px-3 w-full max-w-full">
        {/* Col 1: # and Title */}
        <div className="flex items-center gap-3 sm:gap-4 flex-1 md:w-2/5 md:flex-initial min-w-0">
          <button
            type="button"
            onClick={() => applySort('position', true)}
            title={t('Reset to default playlist order', 'Сбросить к исходному порядку')}
            className={`w-6 text-center shrink-0 transition-colors cursor-pointer ${
              sortField === 'position' && sortAsc ? 'text-cat-mauve' : 'hover:text-cat-text'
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

        {/* Col 2: Artist */}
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

        {/* Col 3: Album */}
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

        {/* Col 4: Date Added */}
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

        {/* Col 5: Duration */}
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

      {/* Tracks List */}
      <div>
        {visibleTracks.length === 0 ? (
          <div className="py-12 text-center text-cat-subtext0 text-sm">
            {normalizedSearch.length > 0 ? (
              <div className="flex flex-col items-center justify-center gap-2.5">
                <p>
                  {t(
                    `No tracks matching "${searchQuery.trim()}"`,
                    `Ничего не найдено по запросу «${searchQuery.trim()}»`
                  )}
                </p>
                <button
                  onClick={() => setSearchQuery('')}
                  className="px-4 py-1.5 rounded-xl bg-cat-surface0 hover:bg-cat-surface1 text-xs font-semibold text-cat-text transition cursor-pointer"
                >
                  {t('Clear search', 'Сбросить поиск')}
                </button>
              </div>
            ) : activeJob && activeJob.status === 'downloading' ? (
              <div className="flex flex-col items-center justify-center gap-3">
                <Loader2 className="w-6 h-6 animate-spin text-cat-mauve" />
                <p className="font-semibold text-cat-text">
                  {t('Downloading the first tracks from Spotify...', 'Идет загрузка первых треков из Spotify...')}
                </p>
                <p className="text-xs text-cat-subtext0">
                  {t(
                    'They will appear in the list automatically as they finish downloading',
                    'Они появятся в списке автоматически по мере скачивания'
                  )}
                </p>
              </div>
            ) : (
              t('No tracks in this playlist yet', 'В этом плейлисте пока нет треков')
            )}
          </div>
        ) : (
          <VirtualTrackList
            items={visibleTracks}
            containerRef={containerRef}
            getItemKey={(track, i) => `${track.id}-${i}`}
            renderItem={(track, i) => {
              const fullIdx = normalizedSearch.length > 0
                ? (sortedIndexById.get(track.id) ?? i)
                : i;
              return (
                <TrackRow
                  track={track}
                  index={fullIdx}
                  playlistName={playlist.name}
                  showDateInline={sortField === 'date'}
                  onPlay={handlePlayRow}
                  onOpenMenu={handleOpenMenu}
                  onOpenPlaylists={handleOpenPlaylists}
                />
              );
            }}
          />
        )}
      </div>

      {/* Context Menu Modal */}
      {menuState && (
        <ContextMenu
          track={menuState.track}
          position={menuState.pos}
          onClose={() => setMenuState(null)}
          onAddToQueue={(t) => addToQueue(t)}
          onRemoveFromPlaylist={handleRemoveTrack}
          onBlacklist={handleBlacklist}
        />
      )}

      {/* Add To Playlist Modal */}
      {addToPlaylistTrack && (
        <AddToPlaylistModal
          track={addToPlaylistTrack}
          isOpen={!!addToPlaylistTrack}
          onClose={() => setAddToPlaylistTrack(null)}
          onUpdated={loadData}
        />
      )}

      {/* Floating Scroll to Top Arrow */}
      <ScrollToTopButton containerRef={containerRef} resetKey={playlistId} />
    </div>
  );
};
