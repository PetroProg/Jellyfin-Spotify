import fs from 'fs';
import { db } from './db';
import {
  getAccessToken,
  getUserSpotifyToken,
  fetchSpotifyAlbum,
  SpotifyTrack
} from './spotify';
import {
  isPathInsideMusicDir,
  isTrackBlacklistedForUser,
  sanitizeTrackRecord
} from './downloader';

export interface ArtistProfile {
  name: string;
  queryName: string;
  cover_url: string | null;
  genres: string[];
  category: string | null;
  deezer_id: number | null;
  spotify_id: string | null;
  nb_fan: number | null;
  localTrackCount: number;
  catalogTrackCount: number;
  albumCount: number;
}

export interface ArtistCatalogTrack {
  id: string;
  title: string;
  artist: string;
  album: string;
  duration_ms: number;
  cover_url: string;
  is_downloaded: boolean;
  local_track_id: number | null;
  local_track: any | null;
  track_position?: number;
  disk_number?: number;
}

export interface ArtistAlbum {
  id: string;
  source: 'deezer' | 'spotify' | 'itunes';
  title: string;
  cover_url: string;
  release_date: string;
  record_type: 'album' | 'ep' | 'single' | 'compilation';
  nb_tracks: number | null;
}

export interface RelatedArtist {
  name: string;
  deezer_id?: number | null;
  cover_url?: string | null;
}

export interface ArtistProfileResponse {
  artist: ArtistProfile;
  localTracks: any[];
  popularTracks: ArtistCatalogTrack[];
  hasMorePopular: boolean;
  popularTotal: number;
  albums: ArtistAlbum[];
  relatedArtists: RelatedArtist[];
}

export interface ArtistPopularPageResponse {
  tracks: ArtistCatalogTrack[];
  hasMore: boolean;
  total: number;
  nextOffset: number;
}

export interface ArtistAlbumTracksResponse {
  album: {
    id: string;
    source: 'deezer' | 'spotify' | 'itunes';
    title: string;
    artist: string;
    cover_url: string;
    release_date: string;
    record_type?: string;
  };
  tracks: ArtistCatalogTrack[];
}

// Known artist/band names that legitimately contain commas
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
  'black country, new road'
];

function normalizeSpaces(s: string): string {
  return String(s || '')
    .replace(/\u00A0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeCompareName(s: string): string {
  return normalizeSpaces(s)
    .toLowerCase()
    .replace(/[’'`]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeAlnumName(s: string): string {
  return normalizeCompareName(s)
    .replace(/&/g, 'and')
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

/**
 * Splits a multi-artist credit string into individual artists while preserving
 * duo/band names containing "&" (e.g. "Artik & Asti", "Of Mice & Men") and known
 * comma-containing band names (e.g. "Earth, Wind & Fire").
 */
export function splitArtistNames(artistStr: string): string[] {
  const normalized = normalizeSpaces(artistStr);
  if (!normalized) return [];

  let working = normalized;
  const restored = new Map<string, string>();

  // Protect known comma-containing band names before splitting
  COMMA_ARTIST_EXCEPTIONS.forEach((exc, idx) => {
    const escaped = exc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(escaped, 'gi');
    working = working.replace(re, (match) => {
      const token = `__ARTIST_EXC_${idx}__`;
      restored.set(token, match);
      return token;
    });
  });

  // Unwrap "(feat. Artist)" or "[ft. Artist]" into a top-level separator
  working = working.replace(
    /[\(\[]\s*(?:feat\.?|ft\.?|featuring|with|при\s+уч\.?)\s+([^\)\]]+)[\)\]]/gi,
    ', $1'
  );

  // Split by comma, semicolon, or explicit collaboration keywords (keeping "&" intact)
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
    const key = normalizeCompareName(part);
    if (!seen.has(key)) {
      seen.add(key);
      result.push(part);
    }
  }

  return result.length > 0 ? result : [normalized];
}

/**
 * Boundary-safe artist matcher:
 * - "NF" matches "NF", "NF, Hopsin", "NF feat. Julia Michaels", NEVER "Confetti"
 * - "Artik & Asti" matches "Artik & Asti", "Egor Kreed, ARTIK & ASTI"
 * - "MiyaGi" matches "MiyaGi", "9 Gramm, MiyaGi, Endspiel", "MiyaGi & Endspiel", "Miyagi & Andy Panda"
 */
export function matchesArtistExact(trackArtist: string, targetArtist: string): boolean {
  const normTrack = normalizeCompareName(trackArtist);
  const normTarget = normalizeCompareName(targetArtist);
  if (!normTrack || !normTarget) return false;
  if (normTrack === normTarget) return true;

  const parts = splitArtistNames(trackArtist);
  for (const part of parts) {
    const np = normalizeCompareName(part);
    if (np === normTarget) return true;
  }

  // If the target itself does not contain "&" or " x ", also match individual members inside "A & B" / "A x B"
  if (!normTarget.includes('&') && !/\s+x\s+/i.test(normTarget)) {
    for (const part of parts) {
      const subParts = part
        .split(/\s*(?:&|\bx\b)\s*/i)
        .map((p) => normalizeCompareName(p))
        .filter(Boolean);
      if (subParts.includes(normTarget)) {
        return true;
      }
    }
  }

  return false;
}

const VARIANT_KEYWORDS_RE =
  /\b(remix|acoustic|live|instrumental|karaoke|slowed|sped\s*up|nightcore|mashup|cover|orchestral|symphonic|piano|demo|radio\s*edit|extended|club\s*mix|vip|dub|unplugged|a\s*capella|acapella)\b/i;

function normalizeTitleForLocalMatch(title: string): { base: string; variant: string } {
  const raw = normalizeSpaces(title).toLowerCase();
  const variants: string[] = [];
  const matches = raw.match(new RegExp(VARIANT_KEYWORDS_RE.source, 'gi'));
  if (matches) {
    for (const m of matches) variants.push(m.toLowerCase().replace(/\s+/g, ''));
  }

  const base = raw
    .replace(
      /[\(\[][^\)\]]*(?:feat\.?|ft\.?|featuring|with|remaster(?:ed)?|explicit|clean|album\s*version|single\s*version|official|audio|video|bonus\s*track|deluxe|\d{4})[^\)\]]*[\)\]]/gi,
      ' '
    )
    .replace(/\s*-\s*(?:remaster(?:ed)?|single\s*version|album\s*version|\d{4}\s*remaster).*$/i, '')
    .replace(/[^\p{L}\p{N}]+/gu, '')
    .trim();

  return {
    base,
    variant: Array.from(new Set(variants)).sort().join('|')
  };
}

function normalizeRecordType(raw: string | undefined): 'album' | 'ep' | 'single' | 'compilation' {
  const t = String(raw || '').toLowerCase().trim();
  if (t === 'ep') return 'ep';
  if (t === 'single') return 'single';
  if (t === 'compile' || t === 'compilation') return 'compilation';
  return 'album';
}

async function fetchJsonWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs = 5000
): Promise<any | null> {
  try {
    const res = await fetch(url, {
      ...options,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        ...(options.headers || {})
      },
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!res.ok) return null;
    return await res.json();
  } catch (_) {
    return null;
  }
}

interface CachedExternalArtistData {
  canonicalName: string;
  cover_url: string | null;
  genres: string[];
  category: string | null;
  deezer_id: number | null;
  spotify_id: string | null;
  nb_fan: number | null;
  popularRaw: SpotifyTrack[];
  popularTotal: number;
  albums: ArtistAlbum[];
  relatedArtists: RelatedArtist[];
  expiresAt: number;
}

const artistExternalCache = new Map<string, CachedExternalArtistData>();
const ARTIST_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes
const MAX_ARTIST_CACHE = 200;

interface CachedAlbumTracksData {
  album: ArtistAlbumTracksResponse['album'];
  rawTracks: Array<SpotifyTrack & { track_position?: number; disk_number?: number }>;
  expiresAt: number;
}

const albumTracksCache = new Map<string, CachedAlbumTracksData>();
const ALBUM_CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const MAX_ALBUM_CACHE = 300;

function pruneMapCache<T extends { expiresAt: number }>(map: Map<string, T>, maxSize: number) {
  if (map.size <= maxSize) return;
  const now = Date.now();
  for (const [k, v] of map.entries()) {
    if (now > v.expiresAt) map.delete(k);
  }
  if (map.size > maxSize) {
    let toRemove = map.size - Math.floor(maxSize * 0.8);
    for (const k of map.keys()) {
      map.delete(k);
      if (--toRemove <= 0) break;
    }
  }
}

function parseJsonArray<T>(raw: string | null | undefined): T[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

/**
 * Queries SQLite for all tracks belonging to artistName (including collaborations),
 * filtered by the user's blacklist, deduplicated, and sanitized for the client.
 */
export function getLocalArtistTracks(artistName: string, userId: number): any[] {
  const cleanName = normalizeSpaces(artistName);
  if (!cleanName) return [];

  const escaped = cleanName.replace(/[%_\\]/g, '\\$&');
  const candidateRows = db.prepare(`
    SELECT id, title, artist, album, duration_ms, file_path, cover_url, spotify_id, bitrate, created_at
    FROM tracks
    WHERE LOWER(artist) LIKE LOWER(?) ESCAPE '\\'
    ORDER BY id DESC
  `).all(`%${escaped}%`) as any[];

  const matched = candidateRows.filter((row) => {
    if (!matchesArtistExact(row.artist || '', cleanName)) return false;
    if (isTrackBlacklistedForUser(userId, row.title || '', row.artist || '', row.spotify_id || undefined)) {
      return false;
    }
    return true;
  });

  const dedupMap = new Map<string, any>();
  for (const row of matched) {
    const onDisk = Boolean(row.file_path && isPathInsideMusicDir(row.file_path) && fs.existsSync(row.file_path));
    const key = `${normalizeCompareName(row.title)}:::${normalizeCompareName(row.artist)}`;
    const existing = dedupMap.get(key);
    if (!existing) {
      dedupMap.set(key, { ...row, _onDisk: onDisk });
    } else {
      const betterDisk = onDisk && !existing._onDisk;
      const sameDiskBetterBitrate = onDisk === existing._onDisk && (row.bitrate || 0) > (existing.bitrate || 0);
      if (betterDisk || sameDiskBetterBitrate) {
        dedupMap.set(key, { ...row, _onDisk: onDisk });
      }
    }
  }

  const likedSet = new Set<number>();
  try {
    const likedRows = db.prepare('SELECT track_id FROM liked_tracks WHERE user_id = ?').all(userId) as Array<{ track_id: number }>;
    for (const r of likedRows) likedSet.add(Number(r.track_id));
  } catch (_) {}

  const sorted = Array.from(dedupMap.values()).sort((a, b) => {
    if (a._onDisk !== b._onDisk) return a._onDisk ? -1 : 1;
    const aLiked = likedSet.has(a.id) ? 1 : 0;
    const bLiked = likedSet.has(b.id) ? 1 : 0;
    if (aLiked !== bLiked) return bLiked - aLiked;
    return b.id - a.id;
  });

  return sorted.map((row) => {
    const { _onDisk, ...rawRow } = row;
    return {
      ...sanitizeTrackRecord(rawRow),
      is_downloaded: _onDisk ? 1 : 0,
      added_at: rawRow.created_at
    };
  });
}

function matchCatalogTracksWithLocal(
  rawTracks: Array<SpotifyTrack & { track_position?: number; disk_number?: number }>,
  localArtistTracks: any[],
  userId: number
): ArtistCatalogTrack[] {
  if (!rawTracks || rawTracks.length === 0) return [];

  const localBySpotifyId = new Map<string, any>();
  const localByExactTA = new Map<string, any>();
  const localByTitleKey = new Map<string, any>();

  for (const lt of localArtistTracks) {
    if (!lt.is_downloaded) continue;
    if (lt.spotify_id) localBySpotifyId.set(String(lt.spotify_id), lt);
    const exactKey = `${normalizeCompareName(lt.artist)}:::${normalizeCompareName(lt.title)}`;
    if (!localByExactTA.has(exactKey)) localByExactTA.set(exactKey, lt);
    const tk = normalizeTitleForLocalMatch(lt.title);
    if (tk.base) {
      const titleMapKey = `${tk.base}:::${tk.variant}`;
      if (!localByTitleKey.has(titleMapKey)) localByTitleKey.set(titleMapKey, lt);
    }
  }

  const externalIds = rawTracks.map((t) => t.id).filter(Boolean);
  if (externalIds.length > 0) {
    const CHUNK = 150;
    for (let i = 0; i < externalIds.length; i += CHUNK) {
      const chunk = externalIds.slice(i, i + CHUNK);
      const placeholders = chunk.map(() => '?').join(',');
      try {
        const rows = db.prepare(`SELECT * FROM tracks WHERE spotify_id IN (${placeholders})`).all(...chunk) as any[];
        for (const r of rows) {
          if (r.spotify_id && r.file_path && isPathInsideMusicDir(r.file_path) && fs.existsSync(r.file_path)) {
            if (!localBySpotifyId.has(String(r.spotify_id))) {
              localBySpotifyId.set(String(r.spotify_id), {
                ...sanitizeTrackRecord(r),
                is_downloaded: 1
              });
            }
          }
        }
      } catch (_) {}
    }
  }

  const results: ArtistCatalogTrack[] = [];
  for (const st of rawTracks) {
    if (!st || !st.title) continue;
    if (isTrackBlacklistedForUser(userId, st.title, st.artist || '', st.id)) {
      continue;
    }

    let matchedLocal: any = null;
    if (st.id && localBySpotifyId.has(String(st.id))) {
      matchedLocal = localBySpotifyId.get(String(st.id));
    }
    if (!matchedLocal) {
      const exactKey = `${normalizeCompareName(st.artist)}:::${normalizeCompareName(st.title)}`;
      matchedLocal = localByExactTA.get(exactKey) || null;
    }
    if (!matchedLocal) {
      const tk = normalizeTitleForLocalMatch(st.title);
      if (tk.base) {
        const cand = localByTitleKey.get(`${tk.base}:::${tk.variant}`);
        if (cand) {
          matchedLocal = cand;
        }
      }
    }

    results.push({
      id: st.id,
      title: st.title,
      artist: st.artist,
      album: st.album || matchedLocal?.album || '',
      duration_ms: st.duration_ms || matchedLocal?.duration_ms || 180000,
      cover_url: st.cover_url || matchedLocal?.cover_url || '',
      is_downloaded: Boolean(matchedLocal),
      local_track_id: matchedLocal?.id ?? null,
      local_track: matchedLocal || null,
      track_position: st.track_position,
      disk_number: st.disk_number
    });
  }

  return results;
}

function pickBestDeezerArtist(candidates: any[], targetName: string): any | null {
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  const normTarget = normalizeCompareName(targetName);
  const alnumTarget = normalizeAlnumName(targetName);

  let best: any = null;
  let bestScore = -1;

  for (const cand of candidates) {
    if (!cand || !cand.id || !cand.name) continue;
    const normCand = normalizeCompareName(cand.name);
    const alnumCand = normalizeAlnumName(cand.name);
    const fans = Number(cand.nb_fan) || 0;
    const fanBonus = Math.min(200000, Math.floor(Math.log10(fans + 1) * 25000));

    let score = -1;
    if (normCand === normTarget) {
      score = 1_000_000 + fanBonus;
    } else if (alnumCand && alnumCand === alnumTarget) {
      score = 800_000 + fanBonus;
    } else if (
      alnumTarget.length >= 3 &&
      (alnumCand.startsWith(alnumTarget) || alnumTarget.startsWith(alnumCand)) &&
      Math.abs(alnumCand.length - alnumTarget.length) <= 4
    ) {
      score = 400_000 + fanBonus;
    }

    if (score > bestScore) {
      bestScore = score;
      best = cand;
    }
  }

  return best;
}

function pickBestSpotifyArtist(candidates: any[], targetName: string): any | null {
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  const normTarget = normalizeCompareName(targetName);
  const alnumTarget = normalizeAlnumName(targetName);

  let best: any = null;
  let bestScore = -1;

  for (const cand of candidates) {
    if (!cand || !cand.id || !cand.name) continue;
    const normCand = normalizeCompareName(cand.name);
    const alnumCand = normalizeAlnumName(cand.name);
    const pop = Number(cand.popularity) || 0;

    let score = -1;
    if (normCand === normTarget) {
      score = 1_000_000 + pop * 100;
    } else if (alnumCand && alnumCand === alnumTarget) {
      score = 800_000 + pop * 100;
    }

    if (score > bestScore) {
      bestScore = score;
      best = cand;
    }
  }

  return best;
}

function mapDeezerTrack(item: any, fallbackArtist: string, fallbackCover = ''): SpotifyTrack | null {
  if (!item || !item.id || !item.title) return null;
  const contributors: string[] = Array.isArray(item.contributors)
    ? item.contributors.map((c: any) => normalizeSpaces(c?.name || '')).filter(Boolean)
    : [];
  const artistStr = contributors.length > 0
    ? Array.from(new Set(contributors)).join(', ')
    : (item.artist?.name || fallbackArtist);

  return {
    id: `dz_${item.id}`,
    title: item.title,
    artist: artistStr,
    album: item.album?.title || '',
    duration_ms: (Number(item.duration) || 180) * 1000,
    cover_url:
      item.album?.cover_xl ||
      item.album?.cover_big ||
      item.album?.cover_medium ||
      fallbackCover ||
      ''
  };
}

function deduplicateTracks(tracks: SpotifyTrack[]): SpotifyTrack[] {
  const seen = new Set<string>();
  const out: SpotifyTrack[] = [];
  for (const t of tracks) {
    if (!t || !t.title) continue;
    const tk = normalizeTitleForLocalMatch(t.title);
    const key = `${tk.base || normalizeCompareName(t.title)}:::${tk.variant}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
  }
  return out;
}

function deduplicateAndSortAlbums(albums: ArtistAlbum[]): ArtistAlbum[] {
  const typeWeight: Record<string, number> = {
    album: 4,
    ep: 3,
    single: 2,
    compilation: 1
  };
  const map = new Map<string, ArtistAlbum>();
  for (const a of albums) {
    if (!a || !a.title) continue;
    const year = (a.release_date || '').slice(0, 4);
    const normTitle = normalizeCompareName(a.title)
      .replace(/[\(\[]\s*(?:explicit|clean|standard|international)\s*[\)\]]/gi, '')
      .replace(/[^\p{L}\p{N}]+/gu, '');
    const key = `${normTitle}:::${year}`;
    const existing = map.get(key);
    if (!existing) {
      map.set(key, a);
    } else {
      const aScore = (typeWeight[a.record_type] || 0) * 1000 + (a.nb_tracks || 0);
      const bScore = (typeWeight[existing.record_type] || 0) * 1000 + (existing.nb_tracks || 0);
      if (aScore > bScore) {
        map.set(key, a);
      }
    }
  }

  return Array.from(map.values()).sort((a, b) => {
    const da = a.release_date || '';
    const dbDate = b.release_date || '';
    if (da !== dbDate) return dbDate.localeCompare(da);
    return (typeWeight[b.record_type] || 0) - (typeWeight[a.record_type] || 0);
  });
}

async function resolveExternalArtistData(
  artistName: string,
  userId: number
): Promise<CachedExternalArtistData> {
  const cleanName = normalizeSpaces(artistName);
  const cacheKey = normalizeCompareName(cleanName);
  const cached = artistExternalCache.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) {
    return cached;
  }

  let dbMeta: any = null;
  try {
    dbMeta = db.prepare('SELECT * FROM artist_metadata WHERE artist_name = ?').get(cacheKey);
  } catch (_) {}

  let canonicalName = cleanName;
  let deezerId: number | null = dbMeta?.deezer_id ? Number(dbMeta.deezer_id) : null;
  let spotifyId: string | null = dbMeta?.spotify_id ? String(dbMeta.spotify_id) : null;
  let coverUrl: string | null = dbMeta?.cover_url ? String(dbMeta.cover_url) : null;
  let genres: string[] = parseJsonArray<string>(dbMeta?.genres).filter(Boolean);
  const category: string | null = dbMeta?.category ? String(dbMeta.category) : null;
  let relatedArtists: RelatedArtist[] = parseJsonArray<any>(dbMeta?.related_artists)
    .map((r) => ({
      name: String(typeof r === 'string' ? r : r?.name || '').trim(),
      deezer_id: r?.deezer_id ? Number(r.deezer_id) : null,
      cover_url: r?.cover_url ? String(r.cover_url) : null
    }))
    .filter((r) => Boolean(r.name));
  let nbFan: number | null = null;

  const spotifyToken = (await getUserSpotifyToken(userId)) || (await getAccessToken());

  const [dzArtistSearch, dzArtistById, spArtistSearch] = await Promise.all([
    !deezerId
      ? fetchJsonWithTimeout(`https://api.deezer.com/search/artist?q=${encodeURIComponent(cleanName)}&limit=10`, {}, 5000)
      : Promise.resolve(null),
    deezerId
      ? fetchJsonWithTimeout(`https://api.deezer.com/artist/${deezerId}`, {}, 4500)
      : Promise.resolve(null),
    spotifyToken && (!spotifyId || genres.length === 0)
      ? fetchJsonWithTimeout(
          `https://api.spotify.com/v1/search?type=artist&limit=5&q=${encodeURIComponent(cleanName)}`,
          { headers: { Authorization: `Bearer ${spotifyToken}` } },
          4500
        )
      : Promise.resolve(null)
  ]);

  if (dzArtistById && dzArtistById.id && dzArtistById.name) {
    const alnumCached = normalizeAlnumName(dzArtistById.name);
    const alnumReq = normalizeAlnumName(cleanName);
    if (alnumCached === alnumReq || alnumCached.includes(alnumReq) || alnumReq.includes(alnumCached)) {
      canonicalName = dzArtistById.name;
      nbFan = Number(dzArtistById.nb_fan) || null;
      if (!coverUrl) {
        coverUrl = dzArtistById.picture_xl || dzArtistById.picture_big || dzArtistById.picture_medium || null;
      }
    } else {
      deezerId = null;
      const retrySearch = await fetchJsonWithTimeout(
        `https://api.deezer.com/search/artist?q=${encodeURIComponent(cleanName)}&limit=10`,
        {},
        4500
      );
      const best = pickBestDeezerArtist(retrySearch?.data || [], cleanName);
      if (best) {
        deezerId = Number(best.id);
        canonicalName = best.name || cleanName;
        nbFan = Number(best.nb_fan) || null;
        coverUrl = best.picture_xl || best.picture_big || best.picture_medium || coverUrl;
      }
    }
  } else if (dzArtistSearch?.data) {
    const best = pickBestDeezerArtist(dzArtistSearch.data, cleanName);
    if (best) {
      deezerId = Number(best.id);
      canonicalName = best.name || cleanName;
      nbFan = Number(best.nb_fan) || null;
      if (!coverUrl) {
        coverUrl = best.picture_xl || best.picture_big || best.picture_medium || null;
      }
    }
  }

  if (spArtistSearch?.artists?.items) {
    const bestSp = pickBestSpotifyArtist(spArtistSearch.artists.items, cleanName);
    if (bestSp) {
      spotifyId = bestSp.id || spotifyId;
      if (canonicalName === cleanName && bestSp.name) {
        canonicalName = bestSp.name;
      }
      if (!coverUrl && bestSp.images?.[0]?.url) {
        coverUrl = bestSp.images[0].url;
      }
      if (Array.isArray(bestSp.genres) && bestSp.genres.length > 0) {
        const mergedGenres = new Set(genres.map((g) => g.toLowerCase()));
        for (const g of bestSp.genres) mergedGenres.add(String(g).toLowerCase());
        genres = Array.from(mergedGenres).slice(0, 8);
      }
    }
  }

  const [dzTopData, dzAlbumsData, dzRelatedData] = deezerId
    ? await Promise.all([
        fetchJsonWithTimeout(`https://api.deezer.com/artist/${deezerId}/top?limit=50&index=0`, {}, 5000),
        fetchJsonWithTimeout(`https://api.deezer.com/artist/${deezerId}/albums?limit=100`, {}, 5000),
        relatedArtists.length === 0
          ? fetchJsonWithTimeout(`https://api.deezer.com/artist/${deezerId}/related?limit=12`, {}, 4500)
          : Promise.resolve(null)
      ])
    : [null, null, null];

  let popularRaw: SpotifyTrack[] = [];
  let popularTotal = 0;

  if (dzTopData?.data && Array.isArray(dzTopData.data)) {
    popularTotal = Number(dzTopData.total) || dzTopData.data.length;
    for (const item of dzTopData.data) {
      const mapped = mapDeezerTrack(item, canonicalName, coverUrl || '');
      if (mapped) popularRaw.push(mapped);
    }
  }

  let albums: ArtistAlbum[] = [];
  if (dzAlbumsData?.data && Array.isArray(dzAlbumsData.data)) {
    for (const a of dzAlbumsData.data) {
      if (!a || !a.id || !a.title) continue;
      albums.push({
        id: String(a.id),
        source: 'deezer',
        title: a.title,
        cover_url: a.cover_xl || a.cover_big || a.cover_medium || coverUrl || '',
        release_date: a.release_date || '',
        record_type: normalizeRecordType(a.record_type),
        nb_tracks: typeof a.nb_tracks === 'number' ? a.nb_tracks : null
      });
    }
  }

  if (dzRelatedData?.data && Array.isArray(dzRelatedData.data) && relatedArtists.length === 0) {
    relatedArtists = dzRelatedData.data
      .filter((r: any) => r && r.name)
      .slice(0, 12)
      .map((r: any) => ({
        name: String(r.name),
        deezer_id: r.id ? Number(r.id) : null,
        cover_url: r.picture_big || r.picture_medium || r.picture || null
      }));
  }

  if (popularRaw.length < 10 && spotifyId && spotifyToken) {
    const spTop = await fetchJsonWithTimeout(
      `https://api.spotify.com/v1/artists/${spotifyId}/top-tracks?market=US`,
      { headers: { Authorization: `Bearer ${spotifyToken}` } },
      4500
    );
    if (spTop?.tracks && Array.isArray(spTop.tracks)) {
      for (const t of spTop.tracks) {
        if (!t || !t.name) continue;
        popularRaw.push({
          id: t.id || `sp_${Math.random().toString(36).slice(2, 10)}`,
          title: t.name,
          artist: t.artists?.map((a: any) => a.name).join(', ') || canonicalName,
          album: t.album?.name || '',
          duration_ms: t.duration_ms || 180000,
          cover_url: t.album?.images?.[0]?.url || coverUrl || ''
        });
      }
    }
  }

  if (albums.length === 0 && spotifyId && spotifyToken) {
    const spAlbums = await fetchJsonWithTimeout(
      `https://api.spotify.com/v1/artists/${spotifyId}/albums?include_groups=album,single&limit=50`,
      { headers: { Authorization: `Bearer ${spotifyToken}` } },
      4500
    );
    if (spAlbums?.items && Array.isArray(spAlbums.items)) {
      for (const a of spAlbums.items) {
        if (!a || !a.id || !a.name) continue;
        albums.push({
          id: String(a.id),
          source: 'spotify',
          title: a.name,
          cover_url: a.images?.[0]?.url || coverUrl || '',
          release_date: a.release_date || '',
          record_type: normalizeRecordType(a.album_type),
          nb_tracks: typeof a.total_tracks === 'number' ? a.total_tracks : null
        });
      }
    }
  }

  if (popularRaw.length < 8) {
    const itSongs = await fetchJsonWithTimeout(
      `https://itunes.apple.com/search?term=${encodeURIComponent(canonicalName)}&entity=song&limit=50`,
      {},
      5000
    );
    if (itSongs?.results && Array.isArray(itSongs.results)) {
      for (const item of itSongs.results) {
        if (!item || !item.trackId || !item.trackName || !item.artistName) continue;
        if (!matchesArtistExact(item.artistName, canonicalName) && !matchesArtistExact(item.artistName, cleanName)) {
          continue;
        }
        const artwork = (item.artworkUrl100 || '').replace('100x100bb.jpg', '600x600bb.jpg');
        if (!coverUrl && artwork) coverUrl = artwork;
        popularRaw.push({
          id: `it_${item.trackId}`,
          title: item.trackName,
          artist: item.artistName,
          album: item.collectionName || '',
          duration_ms: item.trackTimeMillis || 180000,
          cover_url: artwork
        });
      }
    }
  }

  if (albums.length === 0) {
    const itAlbums = await fetchJsonWithTimeout(
      `https://itunes.apple.com/search?term=${encodeURIComponent(canonicalName)}&entity=album&limit=35`,
      {},
      5000
    );
    if (itAlbums?.results && Array.isArray(itAlbums.results)) {
      for (const a of itAlbums.results) {
        if (!a || !a.collectionId || !a.collectionName || !a.artistName) continue;
        if (!matchesArtistExact(a.artistName, canonicalName) && !matchesArtistExact(a.artistName, cleanName)) {
          continue;
        }
        albums.push({
          id: String(a.collectionId),
          source: 'itunes',
          title: a.collectionName,
          cover_url: (a.artworkUrl100 || '').replace('100x100bb.jpg', '600x600bb.jpg'),
          release_date: a.releaseDate ? String(a.releaseDate).slice(0, 10) : '',
          record_type: (a.trackCount || 0) <= 3 ? 'single' : ((a.trackCount || 0) <= 6 ? 'ep' : 'album'),
          nb_tracks: typeof a.trackCount === 'number' ? a.trackCount : null
        });
      }
    }
  }

  popularRaw = deduplicateTracks(popularRaw);
  popularTotal = Math.max(popularTotal, popularRaw.length);
  albums = deduplicateAndSortAlbums(albums);

  if (deezerId || spotifyId || coverUrl) {
    try {
      db.prepare(`
        INSERT INTO artist_metadata (artist_name, spotify_id, deezer_id, genres, category, related_artists, cover_url, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(artist_name) DO UPDATE SET
          spotify_id = COALESCE(excluded.spotify_id, artist_metadata.spotify_id),
          deezer_id = COALESCE(excluded.deezer_id, artist_metadata.deezer_id),
          genres = CASE WHEN excluded.genres != '[]' THEN excluded.genres ELSE artist_metadata.genres END,
          related_artists = CASE WHEN excluded.related_artists != '[]' THEN excluded.related_artists ELSE artist_metadata.related_artists END,
          cover_url = COALESCE(excluded.cover_url, artist_metadata.cover_url),
          updated_at = CURRENT_TIMESTAMP
      `).run(
        cacheKey,
        spotifyId,
        deezerId,
        JSON.stringify(genres),
        category,
        JSON.stringify(relatedArtists),
        coverUrl
      );
    } catch (_) {}
  }

  const entry: CachedExternalArtistData = {
    canonicalName,
    cover_url: coverUrl,
    genres,
    category,
    deezer_id: deezerId,
    spotify_id: spotifyId,
    nb_fan: nbFan,
    popularRaw,
    popularTotal,
    albums,
    relatedArtists,
    expiresAt: Date.now() + ARTIST_CACHE_TTL_MS
  };

  pruneMapCache(artistExternalCache, MAX_ARTIST_CACHE);
  artistExternalCache.set(cacheKey, entry);
  return entry;
}

export async function getArtistProfile(
  artistName: string,
  userId: number
): Promise<ArtistProfileResponse> {
  const cleanName = normalizeSpaces(artistName);
  const localTracks = getLocalArtistTracks(cleanName, userId);

  let ext: CachedExternalArtistData | null = null;
  try {
    ext = await resolveExternalArtistData(cleanName, userId);
  } catch (err: any) {
    console.warn('[ArtistService] External resolution error:', err.message);
  }

  const popularTracks = ext
    ? matchCatalogTracksWithLocal(ext.popularRaw, localTracks, userId)
    : [];

  const fallbackCover = localTracks.find((t) => t.cover_url)?.cover_url || null;
  const displayName = ext?.canonicalName || cleanName;
  const hasMorePopular = Boolean(ext?.deezer_id && ext.popularTotal > ext.popularRaw.length);

  return {
    artist: {
      name: displayName,
      queryName: cleanName,
      cover_url: ext?.cover_url || fallbackCover,
      genres: ext?.genres || [],
      category: ext?.category || null,
      deezer_id: ext?.deezer_id ?? null,
      spotify_id: ext?.spotify_id ?? null,
      nb_fan: ext?.nb_fan ?? null,
      localTrackCount: localTracks.length,
      catalogTrackCount: Math.max(popularTracks.length, ext?.popularTotal || 0),
      albumCount: ext?.albums.length || 0
    },
    localTracks,
    popularTracks,
    hasMorePopular,
    popularTotal: ext?.popularTotal || popularTracks.length,
    albums: ext?.albums || [],
    relatedArtists: ext?.relatedArtists || []
  };
}

export async function getArtistPopularTracksPage(
  artistName: string,
  userId: number,
  offset: number,
  limit: number,
  explicitDeezerId?: number | null
): Promise<ArtistPopularPageResponse> {
  const cleanName = normalizeSpaces(artistName);
  const safeOffset = Math.max(0, Math.min(500, Math.floor(offset)));
  const safeLimit = Math.max(1, Math.min(50, Math.floor(limit)));

  let deezerId = explicitDeezerId && Number.isInteger(explicitDeezerId) && explicitDeezerId > 0
    ? explicitDeezerId
    : null;

  if (!deezerId) {
    const cached = artistExternalCache.get(normalizeCompareName(cleanName));
    deezerId = cached?.deezer_id ?? null;
  }

  if (!deezerId) {
    const dbMeta: any = db.prepare('SELECT deezer_id FROM artist_metadata WHERE artist_name = ?').get(normalizeCompareName(cleanName));
    if (dbMeta?.deezer_id) deezerId = Number(dbMeta.deezer_id);
  }

  if (!deezerId) {
    return { tracks: [], hasMore: false, total: 0, nextOffset: safeOffset };
  }

  const data = await fetchJsonWithTimeout(
    `https://api.deezer.com/artist/${deezerId}/top?limit=${safeLimit}&index=${safeOffset}`,
    {},
    5000
  );

  const rawItems: SpotifyTrack[] = [];
  const total = Number(data?.total) || 0;
  if (Array.isArray(data?.data)) {
    for (const item of data.data) {
      const mapped = mapDeezerTrack(item, cleanName);
      if (mapped) rawItems.push(mapped);
    }
  }

  const localTracks = getLocalArtistTracks(cleanName, userId);
  const matched = matchCatalogTracksWithLocal(deduplicateTracks(rawItems), localTracks, userId);
  const nextOffset = safeOffset + (Array.isArray(data?.data) ? data.data.length : 0);

  return {
    tracks: matched,
    hasMore: Boolean(data?.next) && nextOffset < total && rawItems.length > 0,
    total,
    nextOffset
  };
}

export async function getArtistAlbumTracks(
  source: 'deezer' | 'spotify' | 'itunes',
  albumId: string,
  userId: number
): Promise<ArtistAlbumTracksResponse> {
  if (!albumId || !/^[a-zA-Z0-9]{1,32}$/.test(albumId)) {
    throw new Error('Некорректный идентификатор альбома');
  }

  const cacheKey = `${source}:${albumId}`;
  let cached = albumTracksCache.get(cacheKey);
  if (!cached || Date.now() >= cached.expiresAt) {
    let albumMeta: ArtistAlbumTracksResponse['album'] = {
      id: albumId,
      source,
      title: '',
      artist: '',
      cover_url: '',
      release_date: ''
    };
    const rawTracks: Array<SpotifyTrack & { track_position?: number; disk_number?: number }> = [];

    if (source === 'deezer') {
      const albumData = await fetchJsonWithTimeout(`https://api.deezer.com/album/${albumId}`, {}, 5500);
      if (!albumData || albumData.error) {
        throw new Error('Альбом не найден в Deezer');
      }
      const cover = albumData.cover_xl || albumData.cover_big || albumData.cover_medium || '';
      const albumArtist = albumData.artist?.name || 'Unknown Artist';
      albumMeta = {
        id: String(albumData.id || albumId),
        source: 'deezer',
        title: albumData.title || '',
        artist: albumArtist,
        cover_url: cover,
        release_date: albumData.release_date || '',
        record_type: normalizeRecordType(albumData.record_type)
      };

      let items: any[] = Array.isArray(albumData.tracks?.data) ? albumData.tracks.data : [];
      if ((Number(albumData.nb_tracks) || 0) > items.length) {
        const fullTracks = await fetchJsonWithTimeout(
          `https://api.deezer.com/album/${albumId}/tracks?limit=100`,
          {},
          5500
        );
        if (Array.isArray(fullTracks?.data) && fullTracks.data.length > items.length) {
          items = fullTracks.data;
        }
      }

      items.forEach((item: any, idx: number) => {
        const mapped = mapDeezerTrack(
          {
            ...item,
            album: item.album || { title: albumMeta.title, cover_xl: cover }
          },
          albumArtist,
          cover
        );
        if (mapped) {
          rawTracks.push({
            ...mapped,
            album: albumMeta.title || mapped.album,
            cover_url: mapped.cover_url || cover,
            track_position: Number(item.track_position) || idx + 1,
            disk_number: Number(item.disk_number) || 1
          });
        }
      });
    } else if (source === 'spotify') {
      const spAlbum = await fetchSpotifyAlbum(albumId, userId);
      const firstArtist = spAlbum.tracks?.[0]?.artist || '';
      albumMeta = {
        id: albumId,
        source: 'spotify',
        title: spAlbum.name || '',
        artist: firstArtist,
        cover_url: spAlbum.cover_url || '',
        release_date: ''
      };
      (spAlbum.tracks || []).forEach((t, idx) => {
        rawTracks.push({
          ...t,
          track_position: idx + 1,
          disk_number: 1
        });
      });
    } else if (source === 'itunes') {
      const itData = await fetchJsonWithTimeout(
        `https://itunes.apple.com/lookup?id=${encodeURIComponent(albumId)}&entity=song`,
        {},
        5500
      );
      const results = Array.isArray(itData?.results) ? itData.results : [];
      const col = results.find((r: any) => r.wrapperType === 'collection');
      const cover = (col?.artworkUrl100 || '').replace('100x100bb.jpg', '600x600bb.jpg');
      albumMeta = {
        id: albumId,
        source: 'itunes',
        title: col?.collectionName || '',
        artist: col?.artistName || '',
        cover_url: cover,
        release_date: col?.releaseDate ? String(col.releaseDate).slice(0, 10) : ''
      };
      results
        .filter((r: any) => r.wrapperType === 'track' && r.trackName)
        .forEach((r: any, idx: number) => {
          rawTracks.push({
            id: `it_${r.trackId}`,
            title: r.trackName,
            artist: r.artistName || albumMeta.artist,
            album: r.collectionName || albumMeta.title,
            duration_ms: r.trackTimeMillis || 180000,
            cover_url: (r.artworkUrl100 || '').replace('100x100bb.jpg', '600x600bb.jpg') || cover,
            track_position: Number(r.trackNumber) || idx + 1,
            disk_number: Number(r.discNumber) || 1
          });
        });
    }

    cached = {
      album: albumMeta,
      rawTracks,
      expiresAt: Date.now() + ALBUM_CACHE_TTL_MS
    };
    pruneMapCache(albumTracksCache, MAX_ALBUM_CACHE);
    albumTracksCache.set(cacheKey, cached);
  }

  const localArtistTracks = cached.album.artist
    ? getLocalArtistTracks(cached.album.artist, userId)
    : [];

  const matchedTracks = matchCatalogTracksWithLocal(cached.rawTracks, localArtistTracks, userId);

  return {
    album: cached.album,
    tracks: matchedTracks
  };
}
