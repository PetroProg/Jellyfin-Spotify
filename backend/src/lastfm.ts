import { db } from './db';

export interface LastFmSimilarTrack {
  title: string;
  artist: string;
  match: number; // 0..1
  playcount: number;
}

export interface LastFmSimilarArtist {
  name: string;
  match: number; // 0..1
}

const LASTFM_API_BASE = 'https://ws.audioscrobbler.com/2.0/';
const CACHE_TTL_DAYS = 14;
const REQUEST_TIMEOUT_MS = 5000;

const JUNK_TAGS = new Set([
  'seen live', 'favorites', 'favourite', 'favorite', 'favourites',
  'my music', 'awesome', 'love', 'beautiful', 'amazing', 'cool',
  'best', 'good', 'great', 'albums i own', 'under 2000 listeners',
  'spotify', 'all', 'music', 'check out', 'heard on pandora',
  '00s', '10s', '20s', 'male vocalists', 'female vocalists',
  'american', 'british', 'english', 'swedish', 'canadian', 'german', 'french'
]);

export function getLastFmApiKey(): string | null {
  try {
    const row = db
      .prepare("SELECT value FROM app_settings WHERE key = 'lastfm_api_key'")
      .get() as { value?: string } | undefined;
    const dbKey = typeof row?.value === 'string' ? row.value.trim() : '';
    if (dbKey) return dbKey;
  } catch (_) {}

  const envKey = (process.env.LASTFM_API_KEY || '').trim();
  return envKey || null;
}

export function getLastFmStatus(): {
  configured: boolean;
  source: 'db' | 'env' | null;
  maskedKey: string;
} {
  try {
    const row = db
      .prepare("SELECT value FROM app_settings WHERE key = 'lastfm_api_key'")
      .get() as { value?: string } | undefined;
    const dbKey = typeof row?.value === 'string' ? row.value.trim() : '';
    if (dbKey) {
      return {
        configured: true,
        source: 'db',
        maskedKey: dbKey.length > 8 ? `${dbKey.slice(0, 4)}••••${dbKey.slice(-4)}` : '••••'
      };
    }
  } catch (_) {}

  const envKey = (process.env.LASTFM_API_KEY || '').trim();
  if (envKey) {
    return {
      configured: true,
      source: 'env',
      maskedKey: envKey.length > 8 ? `${envKey.slice(0, 4)}••••${envKey.slice(-4)}` : '••••'
    };
  }

  return { configured: false, source: null, maskedKey: '' };
}

export function saveLastFmApiKey(apiKey: string): void {
  const clean = apiKey.trim();
  db.prepare(`
    INSERT INTO app_settings (key, value)
    VALUES ('lastfm_api_key', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(clean);
}

export function deleteLastFmApiKey(): void {
  db.prepare("DELETE FROM app_settings WHERE key = 'lastfm_api_key'").run();
}

function getCachedPayload<T>(cacheKey: string): T | null {
  try {
    const row = db
      .prepare(`
        SELECT payload FROM lastfm_cache
        WHERE cache_key = ?
          AND updated_at >= datetime('now', '-' || ? || ' days')
      `)
      .get(cacheKey, CACHE_TTL_DAYS) as { payload?: string } | undefined;
    if (row?.payload) {
      return JSON.parse(row.payload) as T;
    }
  } catch (_) {}
  return null;
}

function setCachedPayload(cacheKey: string, payload: unknown): void {
  try {
    db.prepare(`
      INSERT INTO lastfm_cache (cache_key, payload, updated_at)
      VALUES (?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(cache_key) DO UPDATE SET
        payload = excluded.payload,
        updated_at = CURRENT_TIMESTAMP
    `).run(cacheKey, JSON.stringify(payload));
  } catch (_) {}
}

async function fetchLastFmJson(params: Record<string, string>): Promise<any | null> {
  const apiKey = getLastFmApiKey();
  if (!apiKey) return null;

  const qs = new URLSearchParams({
    ...params,
    api_key: apiKey,
    format: 'json'
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`${LASTFM_API_BASE}?${qs.toString()}`, {
      headers: { 'User-Agent': 'Jellyfin-Spotify-DailyMix/1.0' },
      signal: controller.signal
    });
    if (!res.ok) return null;
    const data: any = await res.json();
    if (data && typeof data.error === 'number') {
      return null;
    }
    return data;
  } catch (_) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Validates a Last.fm API key with a lightweight test request (never logs the key).
 */
export async function testLastFmApiKey(apiKey: string): Promise<{ ok: boolean; error?: string }> {
  const clean = apiKey.trim();
  if (!/^[a-zA-Z0-9]{16,64}$/.test(clean)) {
    return { ok: false, error: 'Некорректный формат Last.fm API Key (ожидается 16–64 латинских символа/цифр)' };
  }

  const qs = new URLSearchParams({
    method: 'artist.gettoptags',
    artist: 'Linkin Park',
    api_key: clean,
    format: 'json'
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`${LASTFM_API_BASE}?${qs.toString()}`, {
      headers: { 'User-Agent': 'Jellyfin-Spotify-DailyMix/1.0' },
      signal: controller.signal
    });
    const data: any = await res.json().catch(() => null);
    if (!res.ok || (data && typeof data.error === 'number')) {
      return { ok: false, error: data?.message || 'Ключ отклонён сервером Last.fm' };
    }
    return { ok: true };
  } catch (_) {
    return { ok: false, error: 'Не удалось связаться с Last.fm API (таймаут сети)' };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchLastFmSimilarTracks(
  artist: string,
  title: string,
  limit = 25
): Promise<LastFmSimilarTrack[]> {
  const cleanArtist = (artist || '').trim();
  const cleanTitle = (title || '').trim();
  if (!cleanArtist || !cleanTitle || !getLastFmApiKey()) return [];

  const cacheKey = `sim_track:${cleanArtist.toLowerCase()}:::${cleanTitle.toLowerCase()}`;
  const cached = getCachedPayload<LastFmSimilarTrack[]>(cacheKey);
  if (cached) return cached;

  const data = await fetchLastFmJson({
    method: 'track.getsimilar',
    artist: cleanArtist,
    track: cleanTitle,
    autocorrect: '1',
    limit: String(limit)
  });

  const rawTracks = Array.isArray(data?.similartracks?.track)
    ? data.similartracks.track
    : data?.similartracks?.track
      ? [data.similartracks.track]
      : [];

  const results: LastFmSimilarTrack[] = [];
  for (const item of rawTracks) {
    const tName = typeof item?.name === 'string' ? item.name.trim() : '';
    const aName = typeof item?.artist?.name === 'string'
      ? item.artist.name.trim()
      : typeof item?.artist === 'string'
        ? item.artist.trim()
        : '';
    if (!tName || !aName) continue;
    const match = Math.max(0, Math.min(1, Number(item.match) || 0));
    const playcount = Math.max(0, Number(item.playcount) || 0);
    results.push({ title: tName, artist: aName, match, playcount });
  }

  setCachedPayload(cacheKey, results);
  return results;
}

export async function fetchLastFmSimilarArtists(
  artist: string,
  limit = 20
): Promise<LastFmSimilarArtist[]> {
  const cleanArtist = (artist || '').trim();
  if (!cleanArtist || !getLastFmApiKey()) return [];

  const cacheKey = `sim_artist:${cleanArtist.toLowerCase()}`;
  const cached = getCachedPayload<LastFmSimilarArtist[]>(cacheKey);
  if (cached) return cached;

  const data = await fetchLastFmJson({
    method: 'artist.getsimilar',
    artist: cleanArtist,
    autocorrect: '1',
    limit: String(limit)
  });

  const rawArtists = Array.isArray(data?.similarartists?.artist)
    ? data.similarartists.artist
    : data?.similarartists?.artist
      ? [data.similarartists.artist]
      : [];

  const results: LastFmSimilarArtist[] = [];
  for (const item of rawArtists) {
    const name = typeof item?.name === 'string' ? item.name.trim() : '';
    if (!name) continue;
    const match = Math.max(0, Math.min(1, Number(item.match) || 0));
    results.push({ name, match });
  }

  setCachedPayload(cacheKey, results);
  return results;
}

export async function fetchLastFmArtistTags(artist: string): Promise<string[]> {
  const cleanArtist = (artist || '').trim();
  if (!cleanArtist || !getLastFmApiKey()) return [];

  const cacheKey = `artist_tags:${cleanArtist.toLowerCase()}`;
  const cached = getCachedPayload<string[]>(cacheKey);
  if (cached) return cached;

  const data = await fetchLastFmJson({
    method: 'artist.gettoptags',
    artist: cleanArtist,
    autocorrect: '1'
  });

  const rawTags = Array.isArray(data?.toptags?.tag)
    ? data.toptags.tag
    : data?.toptags?.tag
      ? [data.toptags.tag]
      : [];

  const tags: string[] = [];
  for (const item of rawTags) {
    const name = typeof item?.name === 'string' ? item.name.toLowerCase().trim() : '';
    const count = Number(item?.count) || 0;
    if (!name || count < 15 || name.length < 2 || name.length > 40) continue;
    if (JUNK_TAGS.has(name)) continue;
    if (!tags.includes(name)) tags.push(name);
    if (tags.length >= 8) break;
  }

  setCachedPayload(cacheKey, tags);
  return tags;
}

export function pruneStaleLastFmCache(): void {
  try {
    db.prepare("DELETE FROM lastfm_cache WHERE updated_at < datetime('now', '-30 days')").run();
  } catch (_) {}
}
