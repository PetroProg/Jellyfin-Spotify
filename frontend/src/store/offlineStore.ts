import { create } from 'zustand';
import { Playlist, Track } from '../types';
import {
  getOfflinePlaylistIds,
  removePlaylistOffline,
  cacheTrackOffline,
  cacheTrackWithRetry,
  syncDownloadedPlaylist,
  saveOfflinePlaylistData,
  addTrackToOfflinePlaylist,
  removeTrackFromOfflinePlaylist,
  getDownloadQueue,
  saveDownloadQueue,
  removeDownloadQueueItem,
  tryStartBackgroundFetch,
  partitionCachedTracks,
  clearFailedTrackCooldowns,
  isTrackInFailedCooldown,
  isTrackDownloadInFlight,
  isTrackCached,
  markPlaylistDownloaded,
  addCachedTrackId,
  getOfflinePlaylistData,
} from '../utils/offline';
import { apiRequest } from '../api/client';
import { toast } from './toastStore';
import { tr, td } from './i18nStore';
import { isRemoteStreamPriorityActive, getOfflineDownloadConcurrency } from '../utils/networkQuality';
import { supportsNativeOfflineStorage } from '../utils/nativeAudioBridge';

export interface OfflineJobProgress {
  inProgress: boolean;
  done: number;
  total: number;
}

interface OfflineStoreState {
  downloadedIds: number[];
  progress: Record<number, OfflineJobProgress>;

  loadDownloaded: () => void;
  isDownloaded: (playlistId: number) => boolean;
  getProgress: (playlistId: number) => OfflineJobProgress | null;
  updateProgress: (playlistId: number, done: number, total: number) => void;
  startDownload: (playlistId: number, tracks: Track[], playlist?: Playlist) => Promise<void>;
  removeDownload: (playlistId: number, tracks: Track[]) => Promise<void>;
  cacheTrack: (track: Track) => Promise<boolean>;
  addTrackToOffline: (playlistId: number, track: Track, playlist?: Playlist) => Promise<boolean>;
  removeTrackFromOffline: (playlistId: number, trackId: number) => void;
  syncPlaylist: (playlistId: number, tracks: Track[], playlist?: Playlist) => Promise<void>;
  syncAllDownloadedPlaylists: () => Promise<void>;
  resumePendingDownloads: () => Promise<void>;
}

// Active abort controllers for cancellable in-flight window downloads
const activeAbortControllers = new Map<number, AbortController>();
const pendingStartPlaylists = new Set<number>();
const activeSyncPlaylists = new Set<number>();
let isSyncingAllPlaylists = false;
let isResumingPendingDownloads = false;

async function runQueueWorker(playlistId: number, tracks: Track[], playlist?: Playlist): Promise<void> {
  if (activeAbortControllers.has(playlistId)) return;

  const abortController = new AbortController();
  activeAbortControllers.set(playlistId, abortController);

  try {
    const validTracks = tracks.filter((t) => t && t.id > 0 && t.is_downloaded !== false && t.is_downloaded !== 0);
    const { missingTracks, cachedCount } = await partitionCachedTracks(validTracks);
    let done = cachedCount;
    const total = cachedCount + missingTracks.length;

    useOfflineStore.getState().updateProgress(playlistId, done, total);

    const concurrency = Math.max(1, Math.min(3, getOfflineDownloadConcurrency()));
    let cursor = 0;

    const worker = async () => {
      while (!abortController.signal.aborted) {
        const idx = cursor++;
        if (idx >= missingTracks.length) break;

        // Yield bandwidth to active remote playback while it is buffering or starting up (up to 15s max)
        let waitedMs = 0;
        while (isRemoteStreamPriorityActive() && !abortController.signal.aborted && waitedMs < 15000) {
          await new Promise((r) => setTimeout(r, 1000));
          waitedMs += 1000;
        }
        if (abortController.signal.aborted) {
          break;
        }

        const track = missingTracks[idx];
        const alreadyCached = await isTrackCached(track.id);
        if (alreadyCached) {
          done = Math.min(total, done + 1);
          useOfflineStore.getState().updateProgress(playlistId, done, total);
          continue;
        }

        const ok = await cacheTrackOffline(track, 30000, abortController.signal);
        if (ok) {
          done = Math.min(total, done + 1);
        }
        useOfflineStore.getState().updateProgress(playlistId, done, total);
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(concurrency, missingTracks.length) }, () => worker())
    );

    if (!abortController.signal.aborted) {
      markPlaylistDownloaded(playlistId);
      removeDownloadQueueItem(playlistId);
      if (playlist) {
        saveOfflinePlaylistData(playlist, validTracks, true);
      }

      useOfflineStore.setState((state) => {
        const nextProgress = { ...state.progress };
        delete nextProgress[playlistId];
        return {
          downloadedIds: getOfflinePlaylistIds(),
          progress: nextProgress,
        };
      });

      const name = playlist?.name ? td(playlist.name) : tr('Playlist', 'Плейлист');
      toast.success(
        tr(`"${name}" downloaded for offline playback`, `«${name}» успешно скачан для оффлайн доступа`)
      );
    }
  } catch (err) {
    console.warn(`[Offline Queue Worker Error for ${playlistId}]:`, err);
  } finally {
    activeAbortControllers.delete(playlistId);
  }
}

export const useOfflineStore = create<OfflineStoreState>((set, get) => ({
  downloadedIds: getOfflinePlaylistIds(),
  progress: {},

  loadDownloaded: () => {
    set({ downloadedIds: getOfflinePlaylistIds() });
    get().resumePendingDownloads();
  },

  isDownloaded: (playlistId: number) => {
    return get().downloadedIds.includes(playlistId);
  },

  getProgress: (playlistId: number) => {
    return get().progress[playlistId] || null;
  },

  updateProgress: (playlistId: number, done: number, total: number) => {
    set((state) => {
      const prev = state.progress[playlistId];
      // Prevent progress counter from jumping backwards if SW and window worker report out of order
      const monotonicDone = prev && prev.total === total ? Math.max(prev.done, done) : done;
      return {
        progress: {
          ...state.progress,
          [playlistId]: { inProgress: true, done: monotonicDone, total },
        },
      };
    });
  },

  startDownload: async (playlistId: number, tracks: Track[], playlist?: Playlist) => {
    const validTracks = (tracks || []).filter((t) => t && t.id > 0);
    if (validTracks.length === 0) return;
    if (
      pendingStartPlaylists.has(playlistId) ||
      get().progress[playlistId]?.inProgress ||
      activeAbortControllers.has(playlistId) ||
      activeSyncPlaylists.has(playlistId)
    ) {
      return;
    }

    pendingStartPlaylists.add(playlistId);
    try {
      // Reset any previous failure cooldowns since the user explicitly initiated download
      clearFailedTrackCooldowns(validTracks);

      // 1. Immediately save playlist metadata to offline cache for instant UI display
      if (playlist) {
        saveOfflinePlaylistData(playlist, validTracks, false);
      }

      // 2. Check which tracks are already on the device vs missing
      const { missingTracks, cachedCount } = await partitionCachedTracks(validTracks);
      if (missingTracks.length === 0) {
        markPlaylistDownloaded(playlistId);
        removeDownloadQueueItem(playlistId);
        if (playlist) {
          saveOfflinePlaylistData(playlist, validTracks, true);
        }
        set({ downloadedIds: getOfflinePlaylistIds() });
        const name = playlist?.name ? td(playlist.name) : tr('Playlist', 'Плейлист');
        toast.success(
          tr(`All tracks of "${name}" are already on your device`, `Все треки «${name}» уже скачаны на устройство`)
        );
        return;
      }

      const effectiveTotal = cachedCount + missingTracks.length;

      // 3. Persist download task into localStorage queue so closing the app does not lose intent
      const queue = getDownloadQueue();
      queue[playlistId] = {
        playlistId,
        playlist,
        tracks: validTracks,
        startedAt: Date.now(),
        totalTracks: effectiveTotal,
        status: 'downloading',
      };
      saveDownloadQueue(queue);

      set((state) => ({
        progress: {
          ...state.progress,
          [playlistId]: { inProgress: true, done: cachedCount, total: effectiveTotal },
        },
      }));

      // 4. Web/PWA: use Background Fetch when tab is hidden or hand off to SW; avoid double-downloading with runQueueWorker
      if (!supportsNativeOfflineStorage()) {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          const usedBgFetch = await tryStartBackgroundFetch(playlistId, missingTracks, playlist?.name);
          if (usedBgFetch) {
            queue[playlistId].usedBackgroundFetch = true;
            saveDownloadQueue(queue);
            return;
          }
          if (navigator.serviceWorker?.controller) {
            navigator.serviceWorker.controller.postMessage({
              type: 'CACHE_TRACKS_IN_BACKGROUND',
              playlistId,
              tracks: missingTracks,
              initialDone: cachedCount,
              totalTracks: effectiveTotal,
            });
            return;
          }
        }
      }

      runQueueWorker(playlistId, validTracks, playlist);
    } finally {
      pendingStartPlaylists.delete(playlistId);
    }
  },

  removeDownload: async (playlistId: number, tracks: Track[]) => {
    // Abort active controller if currently downloading
    const controller = activeAbortControllers.get(playlistId);
    if (controller) {
      controller.abort();
      activeAbortControllers.delete(playlistId);
    }

    removeDownloadQueueItem(playlistId);
    await removePlaylistOffline(playlistId, tracks);

    set((state) => {
      const nextProgress = { ...state.progress };
      delete nextProgress[playlistId];
      return {
        downloadedIds: getOfflinePlaylistIds(),
        progress: nextProgress,
      };
    });
  },

  cacheTrack: async (track: Track) => {
    if (!track || !track.id || track.id <= 0) return false;
    return await cacheTrackWithRetry(track);
  },

  addTrackToOffline: async (playlistId: number, track: Track, playlist?: Playlist) => {
    if (!track || !track.id || track.id <= 0) return false;
    addTrackToOfflinePlaylist(playlistId, track, playlist);
    if (get().isDownloaded(playlistId)) {
      return await cacheTrackWithRetry(track);
    }
    return false;
  },

  removeTrackFromOffline: (playlistId: number, trackId: number) => {
    removeTrackFromOfflinePlaylist(playlistId, trackId);
  },

  resumePendingDownloads: async () => {
    if (isResumingPendingDownloads) return;
    const queue = getDownloadQueue();
    const queuedIds = Object.keys(queue).map(Number);
    if (queuedIds.length === 0) return;

    isResumingPendingDownloads = true;
    try {
      for (const pId of queuedIds) {
        const item = queue[pId];
        if (!item || !item.tracks || item.tracks.length === 0) {
          removeDownloadQueueItem(pId);
          continue;
        }

        if (activeAbortControllers.has(pId) || activeSyncPlaylists.has(pId) || pendingStartPlaylists.has(pId)) {
          continue;
        }

        const validTracks = item.tracks.filter((t) => t && t.id > 0);
        const { missingTracks, cachedCount } = await partitionCachedTracks(validTracks);
        const actionableMissing = missingTracks.filter(
          (t) => !isTrackInFailedCooldown(t.id) && !isTrackDownloadInFlight(t.id)
        );
        const effectiveTotal = cachedCount + missingTracks.length;

        if (missingTracks.length === 0 || actionableMissing.length === 0) {
          // All downloadable tracks finished! Cleanly finalize and remove from queue so it never restarts
          if (missingTracks.length === 0) {
            markPlaylistDownloaded(pId);
            removeDownloadQueueItem(pId);
            if (item.playlist) {
              saveOfflinePlaylistData(item.playlist, validTracks, true);
            }
          }

          set((state) => {
            const nextProgress = { ...state.progress };
            delete nextProgress[pId];
            return {
              downloadedIds: getOfflinePlaylistIds(),
              progress: nextProgress,
            };
          });
        } else {
          // Partially downloaded - resume only the missing tracks
          set((state) => ({
            progress: {
              ...state.progress,
              [pId]: { inProgress: true, done: cachedCount, total: effectiveTotal },
            },
          }));

          runQueueWorker(pId, validTracks, item.playlist);
        }
      }
    } finally {
      isResumingPendingDownloads = false;
    }
  },

  syncPlaylist: async (playlistId: number, tracks: Track[], playlist?: Playlist) => {
    if (!get().isDownloaded(playlistId) || !tracks || tracks.length === 0) return;
    if (
      get().progress[playlistId]?.inProgress ||
      activeAbortControllers.has(playlistId) ||
      pendingStartPlaylists.has(playlistId) ||
      activeSyncPlaylists.has(playlistId)
    ) {
      return;
    }

    // Claim sync lock SYNCHRONOUSLY before any await so concurrent callers cannot double-sync the same playlist
    activeSyncPlaylists.add(playlistId);
    let showedProgress = false;
    try {
      const validTracks = tracks.filter((t) => t && t.id > 0);
      if (playlist) {
        saveOfflinePlaylistData(playlist, validTracks);
      }

      // Check if there are any actionable missing tracks BEFORE showing any progress bar!
      const { missingTracks } = await partitionCachedTracks(validTracks);
      const actionableMissing = missingTracks.filter(
        (t) => !isTrackInFailedCooldown(t.id) && !isTrackDownloadInFlight(t.id)
      );
      if (actionableMissing.length === 0) {
        return;
      }

      await syncDownloadedPlaylist(playlistId, validTracks, playlist, (done, total) => {
        showedProgress = true;
        set((state) => ({
          progress: {
            ...state.progress,
            [playlistId]: { inProgress: true, done, total },
          },
        }));
      });
    } catch (err) {
      console.warn(`[OfflineStore] syncPlaylist error:`, err);
    } finally {
      activeSyncPlaylists.delete(playlistId);
      if (showedProgress) {
        set((state) => {
          const nextProgress = { ...state.progress };
          delete nextProgress[playlistId];
          return { progress: nextProgress };
        });
      }
    }
  },

  syncAllDownloadedPlaylists: async () => {
    if (isSyncingAllPlaylists) return;
    const downloadedIds = get().downloadedIds;
    if (!downloadedIds || downloadedIds.length === 0) return;

    isSyncingAllPlaylists = true;
    try {
      for (const pId of downloadedIds) {
        try {
          if (pId === -1) {
            const cachedLikes = getOfflinePlaylistData(-1);
            const cachedVer = localStorage.getItem('jellyfy_cached_liked_version') || cachedLikes?.version || '';
            const data = await apiRequest<{ upToDate?: boolean; version?: string; tracks?: Track[] }>(
              cachedVer ? `/likes?version=${encodeURIComponent(cachedVer)}` : '/likes',
              { silentOffline: true }
            );
            const likedTracks = data.upToDate ? (cachedLikes?.tracks || []) : (data.tracks || []);
            if (!data.upToDate && data.version) {
              try { localStorage.setItem('jellyfy_cached_liked_version', data.version); } catch {}
            }
            if (likedTracks.length > 0) {
              const likedPl: Playlist = {
                id: -1,
                name: 'Любимые треки',
                description: 'Ваша медиатека сохраненных композиций',
                track_count: likedTracks.length,
                created_at: new Date().toISOString(),
              };
              await get().syncPlaylist(-1, likedTracks, likedPl);
            }
          } else {
            const cachedPl = getOfflinePlaylistData(pId);
            const cachedVer = cachedPl?.version && (cachedPl.tracks?.length || 0) > 0 ? cachedPl.version : '';
            const data = await apiRequest<{ upToDate?: boolean; version?: string; playlist: Playlist; tracks?: Track[] }>(
              cachedVer ? `/playlists/${pId}?version=${encodeURIComponent(cachedVer)}` : `/playlists/${pId}`,
              { silentOffline: true }
            );
            const plTracks = data.upToDate ? (cachedPl?.tracks || []) : (data.tracks || []);
            const plMeta = data.playlist || cachedPl?.playlist;
            if (plTracks.length > 0) {
              if (!data.upToDate && plMeta) {
                saveOfflinePlaylistData(plMeta, plTracks, false, data.version);
              }
              await get().syncPlaylist(pId, plTracks, plMeta);
            }
          }
        } catch (err) {
          console.warn(`[OfflineStore] Failed to auto-sync playlist ${pId}:`, err);
        }
      }
    } finally {
      isSyncingAllPlaylists = false;
    }
  },
}));

// Listen to Service Worker background messages to update client progress and state without recursion
if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', (event) => {
    if (!event.data) return;
    if (event.data.type === 'BG_CACHE_PROGRESS') {
      const { playlistId, done, total, trackId } = event.data;
      if (trackId) addCachedTrackId(Number(trackId));
      if (playlistId !== undefined && done !== undefined && total !== undefined) {
        useOfflineStore.getState().updateProgress(playlistId, done, total);
      }
    } else if (event.data.type === 'BG_FETCH_SUCCESS' || event.data.type === 'BG_CACHE_COMPLETE') {
      const pId = event.data.playlistId;
      // Only resume/finalize if no active window worker is already handling this playlist
      if (pId === undefined || !activeAbortControllers.has(Number(pId))) {
        useOfflineStore.getState().resumePendingDownloads();
      }
    }
  });
}
