import { Track, SpotifySearchResult } from '../types';
import { getAllOfflinePlaylists, getOfflinePlaylistData } from './offline';

// Known band/artist names that legitimately contain commas
const COMMA_ARTIST_EXCEPTIONS = [
  'earth, wind & fire',
  'tyler, the creator',
  'crosby, stills, nash & young',
  'crosby, stills & nash',
  'emerson, lake & palmer',
  'blood, sweat & tears',
  'peter, paul and mary',
  'peter, paul & mary',
  'sly, slick & wicked',
  'dave dee, dozy, beaky, mick & tich',
  'me, myself & i',
  'black country, new road',
];

function normalizeSpaces(s: string): string {
  return String(s || '')
    .replace(/\u00A0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeArtistCompare(s: string): string {
  return normalizeSpaces(s)
    .toLowerCase()
    .replace(/[’'`]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Splits a multi-artist credit string into individual clickable artists while preserving
 * duo/band names containing "&" (e.g. "Artik & Asti", "Of Mice & Men") and known
 * comma-containing band names (e.g. "Earth, Wind & Fire").
 */
export function splitArtistNames(artistStr: string | null | undefined): string[] {
  const normalized = normalizeSpaces(artistStr || '');
  if (!normalized) return [];

  let working = normalized;
  const restored = new Map<string, string>();

  COMMA_ARTIST_EXCEPTIONS.forEach((exc, idx) => {
    const escaped = exc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(escaped, 'gi');
    working = working.replace(re, (match) => {
      const token = `__ARTIST_EXC_${idx}__`;
      restored.set(token, match);
      return token;
    });
  });

  working = working.replace(
    /[\(\[]\s*(?:feat\.?|ft\.?|featuring|with|при\s+уч\.?)\s+([^\)\]]+)[\)\]]/gi,
    ', $1'
  );

  const rawParts = working.split(
    /\s*(?:,|;|\s+(?:feat\.?|ft\.?|featuring|with|при\s+уч\.?)\s+)\s*/i
  );

  const seen = new Set<string>();
  const result: string[] = [];

  for (let part of rawParts) {
    part = part.trim();
    if (!part) continue;
    for (const [token, original] of restored.entries()) {
      if (part.includes(token)) {
        part = part.split(token).join(original);
      }
    }
    part = normalizeSpaces(part);
    if (!part) continue;
    const key = normalizeArtistCompare(part);
    if (!seen.has(key)) {
      seen.add(key);
      result.push(part);
    }
  }

  return result.length > 0 ? result : [normalized];
}

export function matchesArtistOffline(trackArtist: string, targetArtist: string): boolean {
  const normTrack = normalizeArtistCompare(trackArtist);
  const normTarget = normalizeArtistCompare(targetArtist);
  if (!normTrack || !normTarget) return false;
  if (normTrack === normTarget) return true;

  const parts = splitArtistNames(trackArtist);
  for (const part of parts) {
    if (normalizeArtistCompare(part) === normTarget) return true;
  }

  if (!normTarget.includes('&') && !/\s+x\s+/i.test(normTarget)) {
    for (const part of parts) {
      const subParts = part
        .split(/\s*(?:&|\bx\b)\s*/i)
        .map((p) => normalizeArtistCompare(p))
        .filter(Boolean);
      if (subParts.includes(normTarget)) return true;
    }
  }

  return false;
}

/**
 * Computes a deterministic negative ID for an external (not yet downloaded) catalog track
 * so it can live stably inside a unified playback queue.
 */
export function makeExternalTrackTempId(externalId: string, title: string, artist: string): number {
  const raw = `${externalId || ''}:::${title.toLowerCase().trim()}:::${artist.toLowerCase().trim()}`;
  let hash = 2166136261;
  for (let i = 0; i < raw.length; i++) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const positive = (hash >>> 0) % 2_000_000_000;
  return -(positive + 1000);
}

/**
 * Converts a catalog track (local or external) into a playable Track object suitable for playerStore queues.
 */
export function catalogTrackToPlayable(item: SpotifySearchResult): Track {
  if (item.is_downloaded && item.local_track && item.local_track.id > 0) {
    return {
      ...item.local_track,
      is_downloaded: 1,
      isExternal: false,
    };
  }
  return {
    id: makeExternalTrackTempId(item.id, item.title, item.artist),
    title: item.title,
    artist: item.artist,
    album: item.album || '',
    duration_ms: item.duration_ms || 180000,
    cover_url: item.cover_url || '',
    spotify_id: item.id,
    isExternal: true,
    is_downloaded: false,
  };
}

/**
 * Offline fallback: collects all cached tracks by artistName from offline playlists and cached Liked Songs.
 */
export function getOfflineArtistTracks(artistName: string): Track[] {
  const dedup = new Map<number, Track>();
  const seenTA = new Set<string>();

  const pushTrack = (t: Track) => {
    if (!t || !t.title || !t.artist) return;
    if (!matchesArtistOffline(t.artist, artistName)) return;
    const taKey = `${t.title.toLowerCase().trim()}:::${t.artist.toLowerCase().trim()}`;
    if (dedup.has(t.id) || seenTA.has(taKey)) return;
    dedup.set(t.id, t);
    seenTA.add(taKey);
  };

  try {
    const rawLiked = localStorage.getItem('jellyfy_cached_liked_tracks');
    if (rawLiked) {
      const liked = JSON.parse(rawLiked);
      if (Array.isArray(liked)) liked.forEach(pushTrack);
    }
  } catch (_) {}

  try {
    const likedOffline = getOfflinePlaylistData(-1);
    if (likedOffline?.tracks) likedOffline.tracks.forEach(pushTrack);
  } catch (_) {}

  try {
    const playlists = getAllOfflinePlaylists();
    for (const pl of playlists) {
      const data = getOfflinePlaylistData(pl.id);
      if (data?.tracks) data.tracks.forEach(pushTrack);
    }
  } catch (_) {}

  return Array.from(dedup.values());
}
