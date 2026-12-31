import { Playlist, Track } from '../types';
import { tr, td } from '../store/i18nStore';
import { evictTrackFromStreamCache, setStreamCachePlayingTrackId } from './streamCache';
import {
  isRemoteStreamPriorityActive,
  shouldAvoidBackgroundOfflineSync,
  bumpTrackStreamVersion,
  getOfflineDownloadConcurrency,
} from './networkQuality';
import {
  getMetaCache,
  setMetaCache,
  deleteMetaCache,
  deleteMetaCacheByPrefix,
} from './idbCache';
import {
  supportsNativeOfflineStorage,
  nativeCacheOfflineTrack,
  nativeIsTrackCachedOffline,
  nativeRemoveOfflineTrack,
  nativeClearOfflineTracks,
  nativeGetOfflineCachedIds,
} from './nativeAudioBridge';

export const CACHE_NAME = 'jellyfin-spotify-audio-cache-v3';
export const LEGACY_CACHE_NAME = 'jellyfin-spotify-audio-cache';
export const LEGACY_CACHE_NAME_V2 = 'jellyfin-spotify-audio-cache-v2';
export const OFFLINE_PLAYLISTS_KEY = 'offline_playlists_ids';
export const OFFLINE_PLAYLIST_PREFIX = 'jellyfy_offline_playlist_';
export const ALL_PLAYLISTS_CACHE_KEY = 'jellyfy_all_playlists_cache';
export const ALL_PLAYLISTS_VERSION_KEY = 'jellyfy_all_playlists_version';
export const DAILY_MIXES_CACHE_KEY = 'jellyfy_daily_mixes_cache';
export const DAILY_MIXES_VERSION_KEY = 'jellyfy_daily_mixes_version';
export const DOWNLOAD_QUEUE_KEY = 'jellyfy_download_queue';

// Automatically purge outdated audio caches (v1 and v2) that may contain stale or mismatched audio.
// On Android APK v1.0.4+, also purge legacy WebView CacheStorage v3 since ExoPlayer uses NativeOfflineStore exclusively.
if (typeof window !== 'undefined' && 'caches' in window) {
  caches.delete(LEGACY_CACHE_NAME).catch(() => {});
  caches.delete(LEGACY_CACHE_NAME_V2).catch(() => {});
  if (supportsNativeOfflineStorage()) {
    caches.delete(CACHE_NAME).catch(() => {});
  }
  try {
    localStorage.removeItem('jellyfy_cached_track_ids_v2');
  } catch (_) {}
}

// In-memory registry of active Blob URLs for zero-latency instant playback
const activeBlobUrls = new Map<number, string>();
let currentlyPlayingTrackId: number | null = null;

export function setCurrentlyPlayingTrackId(trackId: number | null): void {
  currentlyPlayingTrackId = trackId;
  setStreamCachePlayingTrackId(trackId);
}

export interface QueuedDownloadJob {
  playlistId: number;
  playlist?: Playlist;
  tracks: Track[];
  startedAt: number;
  totalTracks: number;
  status: 'downloading' | 'completed' | 'paused';
  usedBackgroundFetch?: boolean;
}

export const CACHED_TRACK_IDS_KEY = 'jellyfy_cached_track_ids_v3';
const cachedTrackIdSet = new Set<number>();
let isCachedTrackIdSetInitialized = false;

// Global per-track in-flight download deduplication registries
const inFlightTrackDownloads = new Map<number, Promise<boolean>>();
const inFlightTrackRetries = new Map<number, Promise<boolean>>();

export function isTrackDownloadInFlight(trackId: number): boolean {
  if (!trackId || trackId <= 0) return false;
  return inFlightTrackDownloads.has(Number(trackId)) || inFlightTrackRetries.has(Number(trackId));
}

function persistCachedTrackIdSet(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(CACHED_TRACK_IDS_KEY, JSON.stringify(Array.from(cachedTrackIdSet)));
  } catch (_) {}
}

export function initCachedTrackIdSet(): Set<number> {
  if (isCachedTrackIdSetInitialized) return cachedTrackIdSet;
  if (typeof window === 'undefined') return cachedTrackIdSet;

  try {
    const raw = localStorage.getItem(CACHED_TRACK_IDS_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        for (const id of arr) cachedTrackIdSet.add(Number(id));
      }
    }
    isCachedTrackIdSetInitialized = true;
  } catch (err) {
    console.warn('[Offline] initCachedTrackIdSet error:', err);
  }
  return cachedTrackIdSet;
}

export function addCachedTrackId(trackId: number): void {
  if (!trackId || typeof window === 'undefined') return;
  initCachedTrackIdSet();
  const id = Number(trackId);
  if (cachedTrackIdSet.has(id)) return;
  cachedTrackIdSet.add(id);
  persistCachedTrackIdSet();
}

export function removeCachedTrackId(trackId: number): void {
  if (!trackId || typeof window === 'undefined') return;
  initCachedTrackIdSet();
  const id = Number(trackId);
  if (!cachedTrackIdSet.has(id)) return;
  cachedTrackIdSet.delete(id);
  persistCachedTrackIdSet();
}

export function isTrackDownloadedLocally(trackId: number): boolean {
  if (!trackId || typeof window === 'undefined') return false;
  if (activeBlobUrls.has(trackId)) return true;
  initCachedTrackIdSet();
  return cachedTrackIdSet.has(Number(trackId));
}

export function getSynchronousBlobUrl(trackId: number): string | null {
  return activeBlobUrls.get(trackId) || null;
}

export function getOfflinePlaylistIds(): number[] {
  try {
    const raw = localStorage.getItem(OFFLINE_PLAYLISTS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function isPlaylistDownloaded(playlistId: number): boolean {
  return getOfflinePlaylistIds().includes(playlistId);
}

export function markPlaylistDownloaded(playlistId: number): void {
  try {
    const ids = getOfflinePlaylistIds();
    if (!ids.includes(playlistId)) {
      ids.push(playlistId);
      localStorage.setItem(OFFLINE_PLAYLISTS_KEY, JSON.stringify(ids));
    }
  } catch (err) {
    console.warn('[Offline] Failed to mark playlist downloaded:', err);
  }
}

export function unmarkPlaylistDownloaded(playlistId: number): void {
  try {
    const ids = getOfflinePlaylistIds().filter((id) => id !== playlistId);
    localStorage.setItem(OFFLINE_PLAYLISTS_KEY, JSON.stringify(ids));
  } catch (err) {
    console.warn('[Offline] Failed to unmark playlist downloaded:', err);
  }
}

export function getDownloadQueue(): Record<number, QueuedDownloadJob> {
  try {
    const raw = localStorage.getItem(DOWNLOAD_QUEUE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export function saveDownloadQueue(queue: Record<number, QueuedDownloadJob>): void {
  try {
    localStorage.setItem(DOWNLOAD_QUEUE_KEY, JSON.stringify(queue));
  } catch (err) {
    console.warn('[Offline] Failed to save download queue:', err);
  }
}

export function removeDownloadQueueItem(playlistId: number): void {
  const queue = getDownloadQueue();
  if (queue[playlistId]) {
    delete queue[playlistId];
    saveDownloadQueue(queue);
  }
}

export function saveAllPlaylistsCache(playlists: Playlist[], version?: string): void {
  try {
    setMetaCache(ALL_PLAYLISTS_CACHE_KEY, playlists);
    if (version) {
      localStorage.setItem(ALL_PLAYLISTS_VERSION_KEY, version);
    }
  } catch (err) {
    console.warn('[Offline] Failed to save all playlists cache:', err);
  }
}

export function getAllPlaylistsCache(): Playlist[] {
  try {
    const cached = getMetaCache<Playlist[]>(ALL_PLAYLISTS_CACHE_KEY);
    return Array.isArray(cached) ? cached : [];
  } catch {
    return [];
  }
}

export function getAllPlaylistsVersion(): string {
  try {
    return localStorage.getItem(ALL_PLAYLISTS_VERSION_KEY) || '';
  } catch {
    return '';
  }
}

export function saveDailyMixesCache(mixes: Playlist[], version?: string): void {
  try {
    setMetaCache(DAILY_MIXES_CACHE_KEY, mixes);
    if (version) {
      localStorage.setItem(DAILY_MIXES_VERSION_KEY, version);
    }
  } catch (err) {
    console.warn('[Offline] Failed to save daily mixes cache:', err);
  }
}

export function getDailyMixesCache(): Playlist[] {
  try {
    const cached = getMetaCache<Playlist[]>(DAILY_MIXES_CACHE_KEY);
    return Array.isArray(cached) ? cached : [];
  } catch {
    return [];
  }
}

export function getDailyMixesVersion(): string {
  try {
    return localStorage.getItem(DAILY_MIXES_VERSION_KEY) || '';
  } catch {
    return '';
  }
}

export function updateCachedPlaylistCount(playlistId: number, delta: number): void {
  try {
    const cached = getAllPlaylistsCache();
    if (cached && cached.length > 0) {
      const updated = cached.map((p) =>
        p.id === playlistId ? { ...p, track_count: Math.max(0, (p.track_count ?? 0) + delta) } : p
      );
      saveAllPlaylistsCache(updated);
    }
  } catch (_) {}
}

export function saveOfflinePlaylistData(
  playlist: Playlist,
  tracks: Track[],
  markDownloaded = false,
  version?: string
): void {
  try {
    const key = `${OFFLINE_PLAYLIST_PREFIX}${playlist.id}`;
    let resolvedVersion = version;
    if (resolvedVersion === undefined) {
      const fromPl = (playlist as any)?.version;
      if (fromPl) {
        resolvedVersion = fromPl;
      } else {
        const prev = getMetaCache<any>(key);
        if (prev?.version && Array.isArray(prev.tracks) && prev.tracks.length === tracks.length) {
          resolvedVersion = prev.version;
        }
      }
    }
    const payload = {
      playlist,
      tracks,
      version: resolvedVersion,
      updatedAt: Date.now(),
    };
    setMetaCache(key, payload);

    if (markDownloaded) {
      markPlaylistDownloaded(playlist.id);
    }
  } catch (err) {
    console.warn(`[Offline] Failed to save offline playlist data for ${playlist.id}:`, err);
  }
}

export function getOfflinePlaylistData(
  playlistId: number
): { playlist: Playlist; tracks: Track[]; version?: string } | null {
  try {
    const parsed = getMetaCache<any>(`${OFFLINE_PLAYLIST_PREFIX}${playlistId}`);
    if (!parsed || !parsed.playlist || Number(parsed.playlist.id) !== Number(playlistId)) {
      return null;
    }
    const tracksList = Array.isArray(parsed.tracks) ? parsed.tracks : [];
    // Validate that cached tracks count matches version metadata (heals any prior cross-playlist cache poisoning)
    if (typeof parsed.version === 'string') {
      const m = parsed.version.match(/^v_(\d+)_(\d+)_/);
      if (m) {
        const verPlaylistId = Number(m[1]);
        const verCount = Number(m[2]);
        if (verPlaylistId !== Number(playlistId) || (verCount > 0 && tracksList.length === 0) || Math.abs(tracksList.length - verCount) > 5) {
          return {
            playlist: parsed.playlist,
            tracks: [],
            version: undefined,
          };
        }
      }
    }
    return {
      playlist: parsed.playlist,
      tracks: tracksList,
      version: parsed.version,
    };
  } catch {
    return null;
  }
}

export function updateOfflinePlaylistMeta(
  playlistId: number,
  updates: { name?: string; description?: string; cover_url?: string }
): void {
  try {
    const existing = getOfflinePlaylistData(playlistId);
    if (existing && existing.playlist) {
      const updatedPlaylist = {
        ...existing.playlist,
        ...(updates.name !== undefined ? { name: updates.name } : {}),
        ...(updates.description !== undefined ? { description: updates.description } : {}),
        ...(updates.cover_url !== undefined ? { cover_url: updates.cover_url } : {}),
      };
      saveOfflinePlaylistData(updatedPlaylist, existing.tracks, false, existing.version);
    }
    const all = getAllPlaylistsCache().map((p) =>
      p.id === playlistId
        ? {
            ...p,
            ...(updates.name !== undefined ? { name: updates.name } : {}),
            ...(updates.description !== undefined ? { description: updates.description } : {}),
            ...(updates.cover_url !== undefined ? { cover_url: updates.cover_url } : {}),
          }
        : p
    );
    saveAllPlaylistsCache(all);
  } catch (err) {
    console.warn(`[Offline] Failed to update offline playlist meta for ${playlistId}:`, err);
  }
}

export function deleteOfflinePlaylist(playlistId: number): void {
  try {
    deleteMetaCache(`${OFFLINE_PLAYLIST_PREFIX}${playlistId}`);
    unmarkPlaylistDownloaded(playlistId);
    const all = getAllPlaylistsCache().filter((p) => p.id !== playlistId);
    saveAllPlaylistsCache(all);
  } catch (err) {
    console.warn(`[Offline] Failed to delete offline playlist ${playlistId}:`, err);
  }
}

export function addTrackToOfflinePlaylist(
  playlistId: number,
  track: Track,
  playlistFallback?: Playlist
): void {
  if (!track || !track.id || track.id <= 0) return;
  try {
    const existing = getOfflinePlaylistData(playlistId);
    let playlist = existing?.playlist || playlistFallback;
    if (!playlist) {
      if (playlistId === -1) {
        playlist = {
          id: -1,
          name: tr('Liked Songs', 'Любимые треки'),
          description: tr('Your library of saved tracks', 'Ваша медиатека сохраненных композиций'),
          created_at: new Date().toISOString(),
          track_count: 0,
        };
      } else {
        playlist = {
          id: playlistId,
          name: tr('Playlist', 'Плейлист'),
          created_at: new Date().toISOString(),
          track_count: 0,
        };
      }
    }
    const currentTracks = existing?.tracks || [];
    const filteredTracks = currentTracks.filter((t) => t.id !== track.id);
    const updatedTracks = [track, ...filteredTracks];
    const updatedPlaylist = { ...playlist, track_count: updatedTracks.length };
    // Save with empty version so next server check reconciles cleanly without discarding the new track
    saveOfflinePlaylistData(updatedPlaylist, updatedTracks, false, '');
  } catch (err) {
    console.warn(`[Offline] Failed to add track to offline playlist ${playlistId}:`, err);
  }
}

export function removeTrackFromOfflinePlaylist(playlistId: number, trackId: number): void {
  try {
    const existing = getOfflinePlaylistData(playlistId);
    if (!existing) return;
    const updatedTracks = existing.tracks.filter((t) => t.id !== trackId);
    const updatedPlaylist = { ...existing.playlist, track_count: updatedTracks.length };
    saveOfflinePlaylistData(updatedPlaylist, updatedTracks);

    // If track is not present in any other downloaded playlist, remove from cached set
    const allIds = getOfflinePlaylistIds();
    let stillPresent = false;
    for (const pId of allIds) {
      if (pId === playlistId) continue;
      const otherData = getOfflinePlaylistData(pId);
      if (otherData?.tracks?.some((t) => t.id === trackId)) {
        stillPresent = true;
        break;
      }
    }
    if (!stillPresent) {
      removeCachedTrackId(trackId);
    }
  } catch (err) {
    console.warn(`[Offline] Failed to remove track from offline playlist ${playlistId}:`, err);
  }
}

/**
 * Checks whether a track should be automatically downloaded to device cache
 * based on whether downloading is enabled in the target playlist, liked tracks,
 * or ANY playlist currently saved for offline playback.
 */
export function shouldTrackBeCachedOffline(
  trackId: number,
  targetPlaylistId?: number,
  likedTrackIds?: number[]
): boolean {
  try {
    const downloadedIds = getOfflinePlaylistIds();
    if (!downloadedIds || downloadedIds.length === 0) return false;

    // 1. If target playlist has offline download enabled
    if (targetPlaylistId !== undefined && downloadedIds.includes(targetPlaylistId)) {
      return true;
    }

    // 2. If Liked Songs (-1) has offline download enabled
    if (downloadedIds.includes(-1)) {
      if (targetPlaylistId === -1) return true;
      if (likedTrackIds && likedTrackIds.includes(trackId)) return true;
    }

    // 3. If track exists in ANY currently saved offline playlist on this device
    for (const pId of downloadedIds) {
      const data = getOfflinePlaylistData(pId);
      if (data && data.tracks && data.tracks.some((t) => t.id === trackId)) {
        return true;
      }
    }

    return false;
  } catch (err) {
    console.warn('[Offline] shouldTrackBeCachedOffline error:', err);
    return false;
  }
}

export function getAllOfflinePlaylists(): Playlist[] {
  const ids = getOfflinePlaylistIds();
  const list: Playlist[] = [];
  for (const id of ids) {
    if (id === -1) {
      const data = getOfflinePlaylistData(-1);
      if (data && data.playlist) {
        list.push(data.playlist);
      } else {
        list.push({
          id: -1,
          name: tr('Liked Songs', 'Любимые треки'),
          description: tr('Your library of saved tracks', 'Ваша медиатека сохраненных композиций'),
          created_at: new Date().toISOString(),
          track_count: data?.tracks?.length || 0,
        });
      }
    } else {
      const data = getOfflinePlaylistData(id);
      if (data && data.playlist) {
        list.push(data.playlist);
      }
    }
  }
  return list;
}

/**
 * Attempts to trigger the standard Background Fetch API (supported in Chromium browsers & Android PWAs).
 * This allows downloads to continue seamlessly via the OS download manager even if the user
 * completely closes the browser or swipes away the PWA.
 */
// Cooldown registry for tracks that temporarily failed to download (e.g. 404 or server still encoding)
// Prevents syncPlaylist / syncAllDownloadedPlaylists from infinitely restarting the download bar on every navigation
const failedTrackCooldowns = new Map<number, { count: number; until: number }>();

export function clearFailedTrackCooldowns(tracks?: Track[]): void {
  if (!tracks) {
    failedTrackCooldowns.clear();
    return;
  }
  for (const t of tracks) {
    if (t && t.id) failedTrackCooldowns.delete(t.id);
  }
}

export function isTrackInFailedCooldown(trackId: number): boolean {
  const entry = failedTrackCooldowns.get(trackId);
  if (!entry) return false;
  if (Date.now() > entry.until) {
    failedTrackCooldowns.delete(trackId);
    return false;
  }
  return true;
}

export function recordTrackDownloadFailure(trackId: number): void {
  const prev = failedTrackCooldowns.get(trackId);
  const count = (prev?.count || 0) + 1;
  // 1st failure: 90s cooldown, 2nd+: 10 min cooldown for auto-sync
  const cooldownMs = count === 1 ? 90_000 : 10 * 60_000;
  failedTrackCooldowns.set(trackId, { count, until: Date.now() + cooldownMs });
}

/**
 * Inspects CacheStorage for a list of tracks and splits them into already-cached vs missing tracks,
 * while reconciling cachedTrackIdSet with actual CacheStorage state.
 */
export async function partitionCachedTracks(tracks: Track[]): Promise<{
  cachedTracks: Track[];
  missingTracks: Track[];
  cachedCount: number;
}> {
  if (typeof window === 'undefined' || !tracks || tracks.length === 0) {
    return { cachedTracks: [], missingTracks: [], cachedCount: 0 };
  }

  // Deduplicate tracks by ID and skip tracks still downloading on the server (is_downloaded === 0/false)
  const uniqueDownloadable: Track[] = [];
  const seenIds = new Set<number>();
  for (const track of tracks) {
    if (!track || !track.id || track.id <= 0) continue;
    const id = Number(track.id);
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    if (track.is_downloaded === false || track.is_downloaded === 0) continue;
    uniqueDownloadable.push(track);
  }

  if (uniqueDownloadable.length === 0) {
    return { cachedTracks: [], missingTracks: [], cachedCount: 0 };
  }

  initCachedTrackIdSet();
  let idSetDirty = false;

  // Native Android permanent offline storage path (0ms lookup, directly readable by ExoPlayer offline)
  if (supportsNativeOfflineStorage()) {
    const nativeSet = new Set<number>(nativeGetOfflineCachedIds());
    const cachedTracks: Track[] = [];
    const missingTracks: Track[] = [];
    for (const track of uniqueDownloadable) {
      const id = Number(track.id);
      if (nativeSet.has(id) || nativeIsTrackCachedOffline(id)) {
        if (!cachedTrackIdSet.has(id)) {
          cachedTrackIdSet.add(id);
          idSetDirty = true;
        }
        cachedTracks.push(track);
      } else {
        if (cachedTrackIdSet.has(id)) {
          cachedTrackIdSet.delete(id);
          idSetDirty = true;
        }
        missingTracks.push(track);
      }
    }
    if (idSetDirty) persistCachedTrackIdSet();
    return { cachedTracks, missingTracks, cachedCount: cachedTracks.length };
  }

  if (!('caches' in window)) {
    return { cachedTracks: [], missingTracks: uniqueDownloadable, cachedCount: 0 };
  }
  try {
    const cache = await caches.open(CACHE_NAME);
    const cachedTracks: Track[] = [];
    const missingTracks: Track[] = [];

    for (const track of uniqueDownloadable) {
      const id = Number(track.id);
      if (activeBlobUrls.has(id)) {
        if (!cachedTrackIdSet.has(id)) {
          cachedTrackIdSet.add(id);
          idSetDirty = true;
        }
        cachedTracks.push(track);
        continue;
      }
      const match = await cache.match(`/api/stream/${id}`, { ignoreVary: true });
      if (match) {
        if (!cachedTrackIdSet.has(id)) {
          cachedTrackIdSet.add(id);
          idSetDirty = true;
        }
        cachedTracks.push(track);
      } else {
        if (cachedTrackIdSet.has(id)) {
          cachedTrackIdSet.delete(id);
          idSetDirty = true;
        }
        missingTracks.push(track);
      }
    }

    if (idSetDirty) persistCachedTrackIdSet();

    return {
      cachedTracks,
      missingTracks,
      cachedCount: cachedTracks.length,
    };
  } catch {
    return { cachedTracks: [], missingTracks: uniqueDownloadable, cachedCount: 0 };
  }
}

export async function tryStartBackgroundFetch(
  playlistId: number,
  tracks: Track[],
  playlistName?: string
): Promise<boolean> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return false;
  try {
    const reg: any = await navigator.serviceWorker.ready;
    if (!reg || !('backgroundFetch' in reg)) return false;

    const bgFetchId = `jellyfy-dl-${playlistId}`;
    try {
      const existing = await reg.backgroundFetch.get(bgFetchId);
      if (existing) {
        return true;
      }
    } catch (_) {}

    // Only request tracks that are NOT yet downloaded in CacheStorage!
    const { missingTracks } = await partitionCachedTracks(tracks);
    if (missingTracks.length === 0) {
      return false;
    }

    const requests = missingTracks.map((t) => `/api/stream/${t.id}`);
    const displayTitle = playlistName
      ? tr(`Downloading: ${td(playlistName)}`, `Загрузка: ${playlistName}`)
      : tr('Downloading music for offline', 'Загрузка музыки в оффлайн');
    await reg.backgroundFetch.fetch(bgFetchId, requests, {
      title: displayTitle,
      icons: [{ src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' }],
      downloadTotal: missingTracks.length * 4 * 1024 * 1024, // Estimate ~4MB per missing track
    });

    return true;
  } catch (err) {
    console.warn('[Offline] BackgroundFetch not available or denied:', err);
    return false;
  }
}

/**
 * Checks how many tracks from the list are already present in CacheStorage.
 */
export async function countCachedTracks(tracks: Track[]): Promise<number> {
  const { cachedCount } = await partitionCachedTracks(tracks);
  return cachedCount;
}

const lastEtagRevalidationMs = new Map<number, number>();
const ETAG_REVALIDATION_TTL_MS = 30 * 60_000;

function revalidateCachedTrackInBackground(trackId: number, match: Response): void {
  if (typeof navigator === 'undefined' || !navigator.onLine || shouldAvoidBackgroundOfflineSync()) {
    return;
  }
  const now = Date.now();
  const prev = lastEtagRevalidationMs.get(trackId) || 0;
  if (now - prev < ETAG_REVALIDATION_TTL_MS) return;
  if (lastEtagRevalidationMs.size > 500) {
    lastEtagRevalidationMs.clear();
  }
  lastEtagRevalidationMs.set(trackId, now);

  const cachedEtag = match.headers.get('etag');
  const cachedLen = match.headers.get('content-length');
  if (!cachedEtag && !cachedLen) return;

  fetch(`/api/stream/${trackId}`, {
    method: 'HEAD',
    cache: 'no-store',
    signal: AbortSignal.timeout(4000),
  })
    .then(async (headRes) => {
      if (!headRes.ok) return;
      const serverEtag = headRes.headers.get('etag');
      const serverLen = headRes.headers.get('content-length');
      if (
        (serverEtag && cachedEtag && serverEtag !== cachedEtag) ||
        (serverLen && cachedLen && serverLen !== cachedLen)
      ) {
        console.log(`[Offline Cache] Stale audio detected in background for track #${trackId}, invalidating for next play.`);
        const cache = await caches.open(CACHE_NAME);
        await cache.delete(`/api/stream/${trackId}`, { ignoreSearch: true }).catch(() => {});
        removeCachedTrackId(trackId);
        if (trackId !== currentlyPlayingTrackId) {
          const oldBlob = activeBlobUrls.get(trackId);
          if (oldBlob) {
            try { URL.revokeObjectURL(oldBlob); } catch {}
            activeBlobUrls.delete(trackId);
          }
        }
      }
    })
    .catch(() => {});
}

/**
 * Returns a local blob URL for instant 0ms playback if track is in offline cache.
 * Returns null if not cached (falling back to remote streaming).
 * ETag revalidation runs non-blockingly in the background (stale-while-revalidate).
 */
export async function getCachedTrackUrl(trackId: number): Promise<string | null> {
  if (typeof window === 'undefined' || !('caches' in window) || !trackId || trackId <= 0) return null;

  if (activeBlobUrls.has(trackId)) {
    return activeBlobUrls.get(trackId)!;
  }

  try {
    const cache = await caches.open(CACHE_NAME);
    const match = await cache.match(`/api/stream/${trackId}`, { ignoreVary: true });
    if (match) {
      const contentType = match.headers.get('content-type') || '';
      if (typeof navigator !== 'undefined' && navigator.onLine) {
        if (contentType.includes('audio/mp4')) {
          await cache.delete(`/api/stream/${trackId}`, { ignoreSearch: true }).catch(() => {});
          removeCachedTrackId(trackId);
          return null;
        }
        revalidateCachedTrackInBackground(trackId, match);
      }
      addCachedTrackId(trackId);
      const blob = await match.blob();
      if (blob && blob.size > 1024) {
        // Keep up to 35 blob URLs active in memory for seamless queue prebuffering without evicting the playing track
        if (activeBlobUrls.size >= 35) {
          for (const key of activeBlobUrls.keys()) {
            if (key !== currentlyPlayingTrackId && key !== trackId) {
              try {
                URL.revokeObjectURL(activeBlobUrls.get(key)!);
              } catch (_) {}
              activeBlobUrls.delete(key);
              break;
            }
          }
        }
        const blobUrl = URL.createObjectURL(blob);
        activeBlobUrls.set(trackId, blobUrl);
        return blobUrl;
      }
    }
  } catch (err) {
    console.warn('[Offline Cache lookup error]:', err);
  }
  return null;
}

/**
 * Checks whether track is already saved in local offline cache.
 */
export async function isTrackCached(trackId: number): Promise<boolean> {
  if (typeof window === 'undefined' || !trackId || trackId <= 0) return false;

  if (supportsNativeOfflineStorage()) {
    const ok = nativeIsTrackCachedOffline(trackId);
    if (ok) addCachedTrackId(trackId);
    else removeCachedTrackId(trackId);
    return ok;
  }

  if (!('caches' in window)) return false;
  if (activeBlobUrls.has(trackId)) return true;

  try {
    const cache = await caches.open(CACHE_NAME);
    const match = await cache.match(`/api/stream/${trackId}`, { ignoreVary: true });
    if (match) {
      const contentType = match.headers.get('content-type') || '';
      if (typeof navigator !== 'undefined' && navigator.onLine && contentType.includes('audio/mp4')) {
        await cache.delete(`/api/stream/${trackId}`, { ignoreSearch: true }).catch(() => {});
        removeCachedTrackId(trackId);
        return false;
      }
      addCachedTrackId(trackId);
      return true;
    }
    removeCachedTrackId(trackId);
    return false;
  } catch {
    return false;
  }
}

/**
 * Downloads a single track cleanly in original quality into native offline storage (Android APK)
 * or CacheStorage (Web/PWA) without partial range errors, with timeout and abort resilience.
 */
export async function cacheTrackOffline(
  track: Track,
  timeoutMs = 30000,
  externalSignal?: AbortSignal
): Promise<boolean> {
  if (typeof window === 'undefined' || !track || !track.id || track.id <= 0) return false;
  if (track.is_downloaded === false || track.is_downloaded === 0) return false;
  if (externalSignal?.aborted) return false;

  const trackId = Number(track.id);

  // Deduplicate concurrent downloads of the same track across playlists, likes, modals, and sync events
  const existingInFlight = inFlightTrackDownloads.get(trackId);
  if (existingInFlight) {
    if (!externalSignal) return existingInFlight;
    return await new Promise<boolean>((resolve) => {
      const onAbort = () => resolve(false);
      externalSignal.addEventListener('abort', onAbort, { once: true });
      existingInFlight.then(
        (res) => {
          externalSignal.removeEventListener('abort', onAbort);
          resolve(res);
        },
        () => {
          externalSignal.removeEventListener('abort', onAbort);
          resolve(false);
        }
      );
    });
  }

  const streamUrl = `/api/stream/${trackId}`;

  const runDownload = async (): Promise<boolean> => {
    // Android APK: download directly into ExoPlayer's permanent native offline store (100% original quality, zero WebView CacheStorage duplication)
    if (supportsNativeOfflineStorage()) {
      if (nativeIsTrackCachedOffline(trackId)) {
        addCachedTrackId(trackId);
        failedTrackCooldowns.delete(trackId);
        return true;
      }
      const ok = await nativeCacheOfflineTrack(trackId, streamUrl, Math.max(timeoutMs, 45000), externalSignal);
      if (ok) {
        addCachedTrackId(trackId);
        failedTrackCooldowns.delete(trackId);
        // Warm cover art into browser image cache non-blockingly
        if (track.cover_url && !track.cover_url.startsWith('data:') && 'caches' in window) {
          caches
            .open('jellyfy-images-cache')
            .then((imgCache) =>
              imgCache.match(track.cover_url!).then((m) => {
                if (!m) {
                  fetch(track.cover_url!, { signal: AbortSignal.timeout(6000) })
                    .then((cRes) => {
                      if (cRes.ok) imgCache.put(track.cover_url!, cRes);
                    })
                    .catch(() => {});
                }
              })
            )
            .catch(() => {});
        }
        return true;
      }
      if (!externalSignal?.aborted) {
        recordTrackDownloadFailure(trackId);
      }
      return false;
    }

    if (!('caches' in window)) return false;
    try {
      const cache = await caches.open(CACHE_NAME);
      const existing = await cache.match(streamUrl, { ignoreVary: true });
      if (existing) {
        addCachedTrackId(trackId);
        failedTrackCooldowns.delete(trackId);
        return true;
      }

      if (externalSignal && externalSignal.aborted) {
        return false;
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      const onExternalAbort = () => {
        clearTimeout(timer);
        controller.abort();
      };

      if (externalSignal) {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }

      try {
        // Explicitly request full file without Range headers to obtain clean 200 response
        const res = await fetch(streamUrl, {
          signal: controller.signal,
          headers: {
            'Cache-Control': 'no-cache',
          },
        });

        if (res.ok && (res.status === 200 || res.status === 0)) {
          if (res.headers.get('x-stream-partial') === '1') {
            recordTrackDownloadFailure(trackId);
            return false;
          }
          const contentLen = Number(res.headers.get('content-length') || '0');
          if (contentLen > 0 && contentLen < 1024) {
            recordTrackDownloadFailure(trackId);
            return false;
          }
          await cache.put(streamUrl, res);
          addCachedTrackId(trackId);
          failedTrackCooldowns.delete(trackId);

          // Preload cover art non-blockingly
          if (track.cover_url && !track.cover_url.startsWith('data:')) {
            cache.match(track.cover_url).then((coverMatch) => {
              if (!coverMatch) {
                fetch(track.cover_url!, { signal: AbortSignal.timeout(6000) })
                  .then((cRes) => {
                    if (cRes.ok) cache.put(track.cover_url!, cRes);
                  })
                  .catch(() => {});
              }
            }).catch(() => {});
          }

          return true;
        }
        recordTrackDownloadFailure(trackId);
        return false;
      } finally {
        clearTimeout(timer);
        if (externalSignal) {
          externalSignal.removeEventListener('abort', onExternalAbort);
        }
      }
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        console.warn(`[Offline Cache] Error caching track ${track.title}:`, err);
        recordTrackDownloadFailure(trackId);
      }
      return false;
    }
  };

  const promise = runDownload().finally(() => {
    inFlightTrackDownloads.delete(trackId);
  });
  inFlightTrackDownloads.set(trackId, promise);
  return promise;
}

/**
 * Downloads a single track with automatic retries (useful when a newly liked or imported track
 * is just finishing its server-side download). Deduplicated per track ID.
 */
export async function cacheTrackWithRetry(
  track: Track,
  maxAttempts = 4,
  delayMs = 2500
): Promise<boolean> {
  if (!track || !track.id || track.id <= 0) return false;
  if (track.is_downloaded === false || track.is_downloaded === 0) return false;

  const trackId = Number(track.id);
  const existingRetry = inFlightTrackRetries.get(trackId);
  if (existingRetry) {
    return existingRetry;
  }

  const runRetry = async (): Promise<boolean> => {
    if (await isTrackCached(trackId)) {
      return true;
    }
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (await isTrackCached(trackId)) {
        return true;
      }
      const ok = await cacheTrackOffline(track);
      if (ok) {
        // Also pre-warm into Blob URL RAM on Web/PWA (Android APK plays directly from NativeOfflineStore)
        if (!supportsNativeOfflineStorage()) {
          getCachedTrackUrl(trackId).catch(() => {});
        }
        return true;
      }
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, delayMs * attempt));
      }
    }
    return false;
  };

  const promise = runRetry().finally(() => {
    inFlightTrackRetries.delete(trackId);
  });
  inFlightTrackRetries.set(trackId, promise);
  return promise;
}

/**
 * Proactively pre-warms Blob URLs in memory for upcoming tracks in queue
 */
export function prewarmQueueBlobUrls(tracks: Track[], startIndex: number, count = 6): void {
  if (typeof window === 'undefined' || !tracks || tracks.length === 0) return;
  const end = Math.min(tracks.length, startIndex + count);
  for (let i = startIndex; i < end; i++) {
    const t = tracks[i];
    if (t && t.id && t.id > 0) {
      getCachedTrackUrl(t.id).catch(() => {});
    }
  }
}

/**
 * Downloads all tracks in a playlist and persists its metadata locally for offline access.
 */
export async function downloadPlaylistOffline(
  playlistId: number,
  tracks: Track[],
  playlist?: Playlist,
  onProgress?: (done: number, total: number) => void
): Promise<void> {
  if (!('caches' in window)) {
    throw new Error(tr('Caching is not supported by your browser', 'Кеширование не поддерживается вашим браузером'));
  }

  // Pre-save metadata so offline views are immediately populated
  if (playlist) {
    saveOfflinePlaylistData(playlist, tracks);
  }

  const { missingTracks, cachedCount } = await partitionCachedTracks(tracks);
  let done = cachedCount;
  if (onProgress) {
    onProgress(done, tracks.length);
  }

  for (const track of missingTracks) {
    const ok = await cacheTrackOffline(track);
    if (ok) {
      done++;
    }
    if (onProgress) {
      onProgress(done, tracks.length);
    }
  }

  markPlaylistDownloaded(playlistId);
  removeDownloadQueueItem(playlistId);
  if (playlist) {
    saveOfflinePlaylistData(playlist, tracks, true);
  }
}

/**
 * Syncs a downloaded playlist by fetching and caching only the tracks that are not yet stored locally.
 * Skips tracks that recently failed so background sync never gets stuck in a restart loop.
 */
export async function syncDownloadedPlaylist(
  playlistId: number,
  tracks: Track[],
  playlist?: Playlist,
  onProgress?: (done: number, total: number) => void
): Promise<number> {
  if (!isPlaylistDownloaded(playlistId) || !tracks || tracks.length === 0) return 0;
  if (!supportsNativeOfflineStorage() && !('caches' in window)) return 0;

  if (playlist) {
    saveOfflinePlaylistData(playlist, tracks);
  }

  const { missingTracks, cachedCount } = await partitionCachedTracks(tracks);
  const actionableMissing = missingTracks.filter(
    (t) => !isTrackInFailedCooldown(t.id) && !isTrackDownloadInFlight(t.id)
  );

  if (actionableMissing.length === 0) return 0;

  let downloadedCount = 0;
  let currentTotalDone = cachedCount;
  const effectiveTotal = cachedCount + actionableMissing.length;
  if (onProgress) {
    onProgress(currentTotalDone, effectiveTotal);
  }

  const concurrency = Math.max(1, Math.min(3, getOfflineDownloadConcurrency()));
  let cursor = 0;

  const worker = async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= actionableMissing.length) break;
      const t = actionableMissing[idx];

      let waitedMs = 0;
      while (isRemoteStreamPriorityActive() && waitedMs < 15000) {
        await new Promise((r) => setTimeout(r, 1000));
        waitedMs += 1000;
      }

      if (await isTrackCached(t.id)) {
        currentTotalDone = Math.min(effectiveTotal, currentTotalDone + 1);
        if (onProgress) onProgress(currentTotalDone, effectiveTotal);
        continue;
      }

      const success = await cacheTrackOffline(t);
      if (success) {
        downloadedCount++;
        currentTotalDone = Math.min(effectiveTotal, currentTotalDone + 1);
      }
      if (onProgress) {
        onProgress(currentTotalDone, effectiveTotal);
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(concurrency, actionableMissing.length) }, () => worker())
  );

  return downloadedCount;
}

/**
 * Evicts a single track from local offline storage (native Android or browser CacheStorage)
 * and in-memory Blob URL cache, ensuring immediate fresh playback when replaced with a Studio Master.
 */
export async function evictTrackOfflineCache(trackId: number): Promise<void> {
  if (!trackId || typeof window === 'undefined') return;
  if (supportsNativeOfflineStorage()) {
    nativeRemoveOfflineTrack(trackId);
  }
  try {
    if ('caches' in window) {
      for (const name of [CACHE_NAME, LEGACY_CACHE_NAME, LEGACY_CACHE_NAME_V2]) {
        const cache = await caches.open(name);
        await cache.delete(`/api/stream/${trackId}`, { ignoreSearch: true }).catch(() => {});
      }
    }
  } catch (_) {}

  const blobUrl = activeBlobUrls.get(trackId);
  if (blobUrl) {
    URL.revokeObjectURL(blobUrl);
    activeBlobUrls.delete(trackId);
  }
  removeCachedTrackId(trackId);
  bumpTrackStreamVersion(trackId);
  await evictTrackFromStreamCache(trackId).catch(() => {});
}

/**
 * Removes downloaded playlist and revokes its memory Blob URLs.
 */
export async function removePlaylistOffline(playlistId: number, tracks: Track[]): Promise<void> {
  // Preserve audio files that are still referenced by OTHER downloaded playlists (e.g., Liked Songs)
  const sharedTrackIds = new Set<number>();
  const otherPlaylistIds = getOfflinePlaylistIds().filter((id) => id !== playlistId);
  for (const otherId of otherPlaylistIds) {
    const otherData = getOfflinePlaylistData(otherId);
    if (otherData?.tracks) {
      for (const t of otherData.tracks) {
        if (t?.id > 0) sharedTrackIds.add(Number(t.id));
      }
    }
  }

  const tracksToDelete = (tracks || []).filter((t) => t && t.id > 0 && !sharedTrackIds.has(Number(t.id)));

  if (supportsNativeOfflineStorage()) {
    for (const track of tracksToDelete) {
      nativeRemoveOfflineTrack(track.id);
      removeCachedTrackId(track.id);
    }
  }
  if ('caches' in window) {
    const cache = await caches.open(CACHE_NAME);

    for (const track of tracksToDelete) {
      const streamUrl = `/api/stream/${track.id}`;
      await cache.delete(streamUrl, { ignoreSearch: true }).catch(() => {});
      const blobUrl = activeBlobUrls.get(track.id);
      if (blobUrl) {
        URL.revokeObjectURL(blobUrl);
        activeBlobUrls.delete(track.id);
      }
      removeCachedTrackId(track.id);
    }
  }

  unmarkPlaylistDownloaded(playlistId);
  removeDownloadQueueItem(playlistId);
  deleteMetaCache(`${OFFLINE_PLAYLIST_PREFIX}${playlistId}`);
}

export async function getOfflineStorageUsage(): Promise<string> {
  if (navigator.storage && navigator.storage.estimate) {
    const estimate = await navigator.storage.estimate();
    const usedMB = ((estimate.usage || 0) / (1024 * 1024)).toFixed(1);
    return tr(`${usedMB} MB`, `${usedMB} МБ`);
  }
  return tr('About 150 MB', 'Около 150 МБ');
}

export async function clearAllOfflineCache(): Promise<void> {
  if (supportsNativeOfflineStorage()) {
    nativeClearOfflineTracks();
  }
  if ('caches' in window) {
    await caches.delete(CACHE_NAME);
  }
  for (const url of activeBlobUrls.values()) {
    URL.revokeObjectURL(url);
  }
  activeBlobUrls.clear();

  deleteMetaCacheByPrefix(OFFLINE_PLAYLIST_PREFIX);
  deleteMetaCache(ALL_PLAYLISTS_CACHE_KEY);
  deleteMetaCache(DAILY_MIXES_CACHE_KEY);
  localStorage.removeItem(OFFLINE_PLAYLISTS_KEY);
  localStorage.removeItem(ALL_PLAYLISTS_VERSION_KEY);
  localStorage.removeItem(DAILY_MIXES_VERSION_KEY);
  localStorage.removeItem(DOWNLOAD_QUEUE_KEY);
}
