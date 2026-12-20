import { db } from './db';

export interface LbSimilarTrack {
  title: string;
  artist: string;
  score: number;
  hits: number;
}

export interface LbSimilarArtist {
  name: string;
  score: number;
  hits: number;
}

interface AcrLookupItem {
  artist_credit_name?: string;
  recording_name?: string;
  recording_mbid?: string;
  artist_mbids?: string[];
}

const LB_LABS_BASE = 'https://labs.api.listenbrainz.org';
const USER_AGENT = 'Jellyfin-Spotify-DailyMix/1.0 (https://github.com/PetroProg/Jellyfin-Spotify)';
const REQUEST_TIMEOUT_MS = 6500;
const CACHE_TTL_DAYS = 14;

const SIMILAR_RECORDINGS_ALGO =
  'session_based_days_7500_session_300_contribution_5_threshold_15_limit_50_skip_30_top_n_listeners_1000';
const MLHD_RECORDINGS_ALGO =
  'session_based_mlhd_session_300_contribution_5_threshold_15_limit_50_skip_30';
const SIMILAR_ARTISTS_ALGO =
  'session_based_days_1800_session_300_contribution_3_threshold_10_limit_100_filter_True_skip_30';

const JUNK_TAGS = new Set([
  'seen live', 'favorites', 'favourite', 'favorite', 'favourites',
  'my music', 'awesome', 'love', 'beautiful', 'amazing', 'cool',
  'best', 'good', 'great', 'albums i own', 'under 2000 listeners',
  'spotify', 'all', 'music', 'check out', 'heard on pandora',
  '00s', '10s', '20s', 'male vocalists', 'female vocalists',
  'american', 'british', 'english', 'swedish', 'canadian', 'german', 'french',
  'religious', 'christian', 'contemporary christian'
]);

function getCached<T>(cacheKey: string): T | null {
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

function setCached(cacheKey: string, payload: unknown): void {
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

async function postListenBrainzJson<T = any>(endpoint: string, body: unknown): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`${LB_LABS_BASE}${endpoint}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': USER_AGENT
      },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch (_) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function cleanTrackTitleForLookup(title: string): string {
  return (title || '')
    .replace(/\s*[\(\[].*?(?:feat\.|ft\.|remaster|radio edit|version|mix|explicit|clean).*?[\)\]]/gi, '')
    .replace(/\u00A0/g, ' ')
    .trim();
}

/**
 * Resolves a batch of (artist, title) pairs to MusicBrainz recording & artist MBIDs via ListenBrainz Labs
 * (100% free, zero API key required).
 */
export async function lookupListenBrainzMbids(
  seedTracks: { artist: string; title: string }[]
): Promise<{
  recordingMbids: string[];
  artistMbids: string[];
}> {
  if (!seedTracks || seedTracks.length === 0) {
    return { recordingMbids: [], artistMbids: [] };
  }

  const recordingMbids = new Set<string>();
  const artistMbids = new Set<string>();
  const uncached: { key: string; artist_credit_name: string; recording_name: string }[] = [];
  const seenReq = new Set<string>();

  for (const st of seedTracks.slice(0, 12)) {
    const artist = (st.artist || '').trim();
    const title = cleanTrackTitleForLookup(st.title || '');
    if (!artist || !title) continue;
    const key = `lb_acr:${artist.toLowerCase()}:::${title.toLowerCase()}`;
    if (seenReq.has(key)) continue;
    seenReq.add(key);

    const cached = getCached<{ rec?: string | null; arts?: string[] }>(key);
    if (cached !== null) {
      if (cached.rec) recordingMbids.add(cached.rec);
      for (const a of cached.arts || []) artistMbids.add(a);
    } else {
      uncached.push({ key, artist_credit_name: artist, recording_name: title });
    }
  }

  if (uncached.length > 0) {
    const payload = uncached.map(u => ({
      artist_credit_name: u.artist_credit_name,
      recording_name: u.recording_name
    }));
    const rows = await postListenBrainzJson<AcrLookupItem[]>('/acr-lookup/json', payload);

    const matchedByLower = new Map<string, AcrLookupItem>();
    if (Array.isArray(rows)) {
      for (const row of rows) {
        if (!row) continue;
        const rk = `${(row.artist_credit_name || '').toLowerCase()}:::${(row.recording_name || '').toLowerCase()}`;
        matchedByLower.set(rk, row);
        if (row.recording_mbid) recordingMbids.add(row.recording_mbid);
        for (const a of row.artist_mbids || []) {
          if (a) artistMbids.add(a);
        }
      }
    }

    // Cache individual lookups (including misses so we don't re-query unknown tracks every day)
    for (const u of uncached) {
      const exact = matchedByLower.get(
        `${u.artist_credit_name.toLowerCase()}:::${u.recording_name.toLowerCase()}`
      );
      setCached(u.key, {
        rec: exact?.recording_mbid || null,
        arts: exact?.artist_mbids || []
      });
    }
  }

  return {
    recordingMbids: Array.from(recordingMbids),
    artistMbids: Array.from(artistMbids)
  };
}

/**
 * Fetches collaborative-filtering track-level & artist-level recommendations from ListenBrainz Labs
 * in at most 2–3 lightweight batch POST calls (100% free, zero API key required).
 */
export async function fetchListenBrainzRecommendations(
  seedTracks: { artist: string; title: string }[]
): Promise<{
  similarTracks: LbSimilarTrack[];
  similarArtists: LbSimilarArtist[];
}> {
  const { recordingMbids, artistMbids } = await lookupListenBrainzMbids(seedTracks);
  if (recordingMbids.length === 0 && artistMbids.length === 0) {
    return { similarTracks: [], similarArtists: [] };
  }

  const recBatch = recordingMbids.slice(0, 8);
  const artBatch = artistMbids.slice(0, 8);

  const recCacheKey = recBatch.length > 0
    ? `lb_simrec:${[...recBatch].sort().join(',')}`
    : '';
  const artCacheKey = artBatch.length > 0
    ? `lb_simart:${[...artBatch].sort().join(',')}`
    : '';

  const cachedRecs = recCacheKey ? getCached<LbSimilarTrack[]>(recCacheKey) : [];
  const cachedArts = artCacheKey ? getCached<LbSimilarArtist[]>(artCacheKey) : [];

  const [similarTracks, similarArtists] = await Promise.all([
    (async (): Promise<LbSimilarTrack[]> => {
      if (recBatch.length === 0) return [];
      if (cachedRecs !== null) return cachedRecs;

      let raw = await postListenBrainzJson<any[]>('/similar-recordings/json', [
        {
          recording_mbids: recBatch,
          algorithm: SIMILAR_RECORDINGS_ALGO
        }
      ]);

      // Fallback to MLHD (historical Last.fm scrobble archive) if modern ListenBrainz has few matches
      if (!Array.isArray(raw) || raw.length < 8) {
        const mlhd = await postListenBrainzJson<any[]>('/mlhd-similar-recordings/json', [
          {
            recording_mbids: recBatch,
            algorithm: MLHD_RECORDINGS_ALGO
          }
        ]);
        if (Array.isArray(mlhd) && mlhd.length > 0) {
          raw = [...(Array.isArray(raw) ? raw : []), ...mlhd];
        }
      }

      const agg = new Map<string, LbSimilarTrack>();
      for (const item of raw || []) {
        const artist = typeof item?.artist_credit_name === 'string' ? item.artist_credit_name.trim() : '';
        const title = typeof item?.recording_name === 'string' ? item.recording_name.trim() : '';
        const score = Number(item?.score) || 0;
        if (!artist || !title || score <= 0) continue;

        const key = `${artist.toLowerCase()}:::${title.toLowerCase()}`;
        const prev = agg.get(key);
        if (prev) {
          prev.score += score;
          prev.hits++;
        } else {
          agg.set(key, { artist, title, score, hits: 1 });
        }
      }

      const sorted = Array.from(agg.values())
        .sort((a, b) => (b.hits * 120 + b.score) - (a.hits * 120 + a.score))
        .slice(0, 60);

      setCached(recCacheKey, sorted);
      return sorted;
    })(),

    (async (): Promise<LbSimilarArtist[]> => {
      if (artBatch.length === 0) return [];
      if (cachedArts !== null) return cachedArts;

      const raw = await postListenBrainzJson<any[]>('/similar-artists/json', [
        {
          artist_mbids: artBatch,
          algorithm: SIMILAR_ARTISTS_ALGO
        }
      ]);

      const agg = new Map<string, LbSimilarArtist>();
      for (const item of raw || []) {
        const name = typeof item?.name === 'string' ? item.name.trim() : '';
        const score = Number(item?.score) || 0;
        if (!name || score <= 0) continue;

        const key = name.toLowerCase();
        const prev = agg.get(key);
        if (prev) {
          prev.score += score;
          prev.hits++;
        } else {
          agg.set(key, { name, score, hits: 1 });
        }
      }

      const sorted = Array.from(agg.values())
        .sort((a, b) => (b.hits * 120 + b.score) - (a.hits * 120 + a.score))
        .slice(0, 40);

      setCached(artCacheKey, sorted);
      return sorted;
    })()
  ]);

  return { similarTracks, similarArtists };
}

/**
 * Fetches community genre tags for an artist using a sample track via ListenBrainz bulk-tag-lookup.
 */
export async function fetchListenBrainzTagsForSample(
  artist: string,
  sampleTitle?: string
): Promise<string[]> {
  if (!artist || !sampleTitle) return [];
  const cacheKey = `lb_tags:${artist.toLowerCase()}`;
  const cached = getCached<string[]>(cacheKey);
  if (cached !== null) return cached;

  const { recordingMbids } = await lookupListenBrainzMbids([{ artist, title: sampleTitle }]);
  if (recordingMbids.length === 0) {
    setCached(cacheKey, []);
    return [];
  }

  const rows = await postListenBrainzJson<any[]>(
    '/bulk-tag-lookup/json',
    [{ recording_mbid: recordingMbids[0] }]
  );

  const tags: string[] = [];
  if (Array.isArray(rows)) {
    const sorted = [...rows].sort((a, b) => (Number(b?.tag_count) || 0) - (Number(a?.tag_count) || 0));
    for (const r of sorted) {
      const t = typeof r?.tag === 'string' ? r.tag.toLowerCase().trim() : '';
      if (!t || t.length < 2 || t.length > 40 || JUNK_TAGS.has(t)) continue;
      if (!tags.includes(t)) tags.push(t);
      if (tags.length >= 6) break;
    }
  }

  setCached(cacheKey, tags);
  return tags;
}
