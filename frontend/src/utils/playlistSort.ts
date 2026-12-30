import { Track } from '../types';

export type SortField = 'position' | 'title' | 'artist' | 'album' | 'date' | 'duration';
export type DateSortMode = 'default' | 'newest' | 'oldest';

export interface PlaylistSortPref {
  field: SortField;
  asc: boolean;
}

const STORAGE_KEY = 'jellyfy_playlist_sort_prefs_v1';
const VALID_FIELDS = new Set<SortField>(['position', 'title', 'artist', 'album', 'date', 'duration']);

export function parseAddedAtMs(dateStr?: string | null): number {
  if (!dateStr) return 0;
  const trimmed = dateStr.trim();
  if (!trimmed) return 0;

  const isoLike = trimmed.includes('T')
    ? trimmed
    : `${trimmed.replace(' ', 'T')}Z`;
  const parsed = Date.parse(isoLike);
  if (!Number.isNaN(parsed)) return parsed;

  const fallback = Date.parse(trimmed);
  return Number.isNaN(fallback) ? 0 : fallback;
}

export function getDateSortMode(field: SortField, asc: boolean): DateSortMode | null {
  if (field === 'date') {
    return asc ? 'oldest' : 'newest';
  }
  if (field === 'position' && asc) {
    return 'default';
  }
  return null;
}

function readAllPrefs(): Record<string, PlaylistSortPref> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, PlaylistSortPref>;
  } catch {
    return {};
  }
}

export function loadPlaylistSortPref(
  playlistId: number | string,
  fallback: PlaylistSortPref
): PlaylistSortPref {
  const all = readAllPrefs();
  const entry = all[String(playlistId)];
  if (
    entry &&
    typeof entry === 'object' &&
    VALID_FIELDS.has(entry.field) &&
    typeof entry.asc === 'boolean'
  ) {
    return { field: entry.field, asc: entry.asc };
  }
  return fallback;
}

export function savePlaylistSortPref(
  playlistId: number | string,
  pref: PlaylistSortPref,
  defaultPref?: PlaylistSortPref
): void {
  try {
    const all = readAllPrefs();
    const key = String(playlistId);
    if (defaultPref && pref.field === defaultPref.field && pref.asc === defaultPref.asc) {
      delete all[key];
    } else {
      all[key] = { field: pref.field, asc: pref.asc };
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

export function sortPlaylistTracks(
  tracks: Track[],
  field: SortField,
  asc: boolean
): Track[] {
  if (tracks.length <= 1) return tracks;

  const indexed = tracks.map((track, idx) => ({
    track,
    idx,
    addedMs: field === 'date' ? parseAddedAtMs(track.added_at) : 0,
  }));

  indexed.sort((a, b) => {
    let comp = 0;

    if (field === 'title') {
      comp = (a.track.title || '').localeCompare(b.track.title || '');
    } else if (field === 'artist') {
      comp = (a.track.artist || '').localeCompare(b.track.artist || '');
    } else if (field === 'album') {
      comp = (a.track.album || '').localeCompare(b.track.album || '');
    } else if (field === 'duration') {
      comp = (a.track.duration_ms || 0) - (b.track.duration_ms || 0);
    } else if (field === 'date') {
      comp = a.addedMs - b.addedMs;
      if (comp === 0) {
        const hasPos = typeof a.track.position === 'number' && typeof b.track.position === 'number';
        // Playlist rows use ascending position (later added = larger position);
        // Liked Songs have no position and arrive newest-first from the server (index 0 = newest).
        comp = hasPos
          ? (a.track.position as number) - (b.track.position as number)
          : b.idx - a.idx;
      }
    } else {
      const posA = typeof a.track.position === 'number' ? a.track.position : a.idx;
      const posB = typeof b.track.position === 'number' ? b.track.position : b.idx;
      comp = posA - posB;
    }

    if (comp === 0) {
      comp = a.idx - b.idx;
      return comp;
    }

    return asc ? comp : -comp;
  });

  return indexed.map((item) => item.track);
}
