import { db } from './db';
import { getListeningStatsResetAt, registerListeningChangeListener } from './listeningStats';

export type TasteNoveltyMode = 'familiar' | 'balanced' | 'discovery';

export interface GenreRatingEntry {
  kind: 'category' | 'subgenre';
  genreKey: string;
  rating: number;
  playScore: number;
  topPlayBonus: number;
  playlistScore: number;
  penaltyScore: number;
  qualifiedPlays: number;
  shortSkips: number;
  playlistTracksCount: number;
  likedTracksCount: number;
  recentAddsCount: number;
}

export interface ArtistRatingEntry {
  artistKey: string;
  displayName: string;
  category: string | null;
  rating: number;
  playScore: number;
  topPlayBonus: number;
  playlistScore: number;
  penaltyScore: number;
  qualifiedPlays: number;
  shortSkips: number;
  playlistTracksCount: number;
  likedTracksCount: number;
  recentAddsCount: number;
  isTopPlayed: boolean;
}

export interface UserTasteProfile {
  userId: number;
  resetAt: string | null;
  totalQualifiedPlays: number;
  maxCategoryRating: number;
  maxSubgenreRating: number;
  maxArtistRating: number;
  categories: Map<string, GenreRatingEntry>;
  subgenres: Map<string, GenreRatingEntry>;
  artists: Map<string, ArtistRatingEntry>;
}

export interface DynamicMixQuotaInput {
  noveltyMode: TasteNoveltyMode;
  familiarCount: number;
  recurrentCount: number;
  genreRating: number;
  maxUserGenreRating: number;
  genreQualifiedPlays: number;
  totalQualifiedPlays: number;
}

export interface DynamicMixQuota {
  targetFreshCount: number;
  targetMixSize: number;
  baseNew: number;
  genreAffinityBonus: number;
  genrePlayBonus: number;
  globalPlayBonus: number;
  genreRating: number;
  genreAffinity: number;
  genreQualifiedPlays: number;
  totalQualifiedPlays: number;
}

const MIN_FRESH_TRACKS = 10;
const MAX_FRESH_TRACKS = 34;
const MAX_MIX_SIZE = 45;

const NOISE_SUBGENRE_TAGS = new Set<string>([
  'music',
  'seen live',
  'favorites',
  'favourites',
  'favorite',
  'albums i own',
  'spotify',
  'my music',
  'awesome',
  'love',
  'good',
  'best',
  'top',
  'unknown'
]);

const DAY_MS = 24 * 60 * 60 * 1000;
const REFRESH_DEBOUNCE_MS = 10_000;
const pendingRefreshTimers = new Map<number, NodeJS.Timeout>();
let listeningHookRegistered = false;

function round2(n: number): number {
  return Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;
}

function normalizeArtistNameStrict(name: string): string {
  return (name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-zа-яёіїєґ0-9]/gi, '');
}

function extractPrimaryArtistLocal(artistStr: string): string {
  if (!artistStr) return 'Unknown Artist';
  const cleaned = artistStr
    .replace(/\u00A0/g, ' ')
    .split(/\s*(?:,|feat\.|ft\.|&|;|\/|\bx\b|\bпри уч\.)\s*/i)[0]
    .trim();
  return cleaned || artistStr.trim();
}

function normalizeTrackKeyLocal(artist: string, title: string): string {
  const cleanArtist = normalizeArtistNameStrict(extractPrimaryArtistLocal(artist));
  const cleanTitle = (title || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\(.*?\)|\[.*?\]/g, '')
    .replace(/[^a-zа-яёіїєґ0-9]/gi, '');
  return `${cleanArtist}:::${cleanTitle}`;
}

function parseUtcSqliteMs(ts?: string | null): number {
  if (!ts) return NaN;
  const raw = String(ts).trim();
  if (!raw) return NaN;
  const iso = raw.includes('T')
    ? (raw.endsWith('Z') ? raw : `${raw}Z`)
    : `${raw.replace(' ', 'T')}Z`;
  return Date.parse(iso);
}

/**
 * Smooth exponential half-life decay (30 days half-life, 0.25 long-term floor).
 */
export function computeTimeDecay(ageDays: number): number {
  const safeDays = Math.max(0, Number.isFinite(ageDays) ? ageDays : 30);
  return 0.25 + 0.75 * Math.pow(2, -safeDays / 30);
}

function sanitizeSubgenres(rawGenres: unknown): string[] {
  if (!Array.isArray(rawGenres)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of rawGenres) {
    const clean = String(item || '').toLowerCase().trim();
    if (clean.length < 2 || clean.length > 48) continue;
    if (NOISE_SUBGENRE_TAGS.has(clean)) continue;
    if (seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= 5) break;
  }
  return out;
}

function topRankBonus(rank1Based: number): number {
  if (rank1Based === 1) return 14;
  if (rank1Based === 2) return 11;
  if (rank1Based === 3) return 9;
  if (rank1Based <= 10) return Math.max(3, 8 - Math.floor((rank1Based - 3) * 0.7));
  if (rank1Based <= 17) return 2;
  if (rank1Based <= 25) return 1;
  return 0;
}

interface InternalArtistAcc {
  artistKey: string;
  displayName: string;
  category: string | null;
  subgenres: string[];
  playScore: number;
  topPlayBonus: number;
  playlistScore: number;
  recentAddsBonus: number;
  rawSkipPenalty: number;
  blacklistPenalty: number;
  isBannedArtist: boolean;
  qualifiedPlays: number;
  shortSkips: number;
  playlistTracksCount: number;
  likedTracksCount: number;
  recentAddsCount: number;
  isTopPlayed: boolean;
}

interface InternalGenreAcc {
  kind: 'category' | 'subgenre';
  genreKey: string;
  playScore: number;
  topPlayBonus: number;
  playlistScore: number;
  recentAddsBonus: number;
  rawSkipPenalty: number;
  qualifiedPlays: number;
  shortSkips: number;
  playlistTrackKeys: Set<string>;
  likedTrackKeys: Set<string>;
  recentAddKeys: Set<string>;
  artistKeys: Set<string>;
}

/**
 * Computes and persists per-user genre (category + subgenre) and artist ratings
 * from post-reset listening logs, Top-25 plays, permanent playlists, liked tracks, and blacklist.
 */
export function recomputeUserTasteRatings(
  userId: number,
  categoryOverrides?: Map<string, string>
): UserTasteProfile {
  const nowMs = Date.now();
  const resetAt = getListeningStatsResetAt();

  const artistAccMap = new Map<string, InternalArtistAcc>();
  const ensureArtist = (rawArtistName: string): InternalArtistAcc | null => {
    const primary = extractPrimaryArtistLocal(rawArtistName);
    const key = primary.toLowerCase().trim();
    if (!key || key === 'unknown artist') return null;
    let acc = artistAccMap.get(key);
    if (!acc) {
      acc = {
        artistKey: key,
        displayName: primary,
        category: null,
        subgenres: [],
        playScore: 0,
        topPlayBonus: 0,
        playlistScore: 0,
        recentAddsBonus: 0,
        rawSkipPenalty: 0,
        blacklistPenalty: 0,
        isBannedArtist: false,
        qualifiedPlays: 0,
        shortSkips: 0,
        playlistTracksCount: 0,
        likedTracksCount: 0,
        recentAddsCount: 0,
        isTopPlayed: false
      };
      artistAccMap.set(key, acc);
    }
    return acc;
  };

  // 1. Load permanent playlist tracks (distinct per track, plus multi-playlist count & latest added_at)
  const playlistTrackRows = db.prepare(`
    SELECT
      t.id AS track_id,
      t.title AS title,
      t.artist AS artist,
      COUNT(DISTINCT pt.playlist_id) AS pl_count,
      MAX(pt.added_at) AS latest_added_at
    FROM playlist_tracks pt
    JOIN playlists p ON p.id = pt.playlist_id
    JOIN tracks t ON t.id = pt.track_id
    WHERE p.user_id = ?
      AND COALESCE(p.is_daily_mix, 0) = 0
      AND p.deleted_at IS NULL
    GROUP BY t.id
  `).all(userId) as Array<{
    track_id: number;
    title: string;
    artist: string;
    pl_count: number;
    latest_added_at: string | null;
  }>;

  // 2. Load liked tracks
  const likedTrackRows = db.prepare(`
    SELECT
      t.id AS track_id,
      t.title AS title,
      t.artist AS artist,
      lt.created_at AS liked_at
    FROM liked_tracks lt
    JOIN tracks t ON t.id = lt.track_id
    WHERE lt.user_id = ?
  `).all(userId) as Array<{
    track_id: number;
    title: string;
    artist: string;
    liked_at: string | null;
  }>;

  // 3. Load post-reset listening logs (180-day window)
  const listeningRows = (resetAt
    ? db.prepare(`
        SELECT track_title, track_artist, duration_sec, listened_sec, played_at
        FROM listening_logs
        WHERE user_id = ?
          AND played_at > ?
          AND played_at >= datetime('now', '-180 days')
      `).all(userId, resetAt)
    : db.prepare(`
        SELECT track_title, track_artist, duration_sec, listened_sec, played_at
        FROM listening_logs
        WHERE user_id = ?
          AND played_at >= datetime('now', '-180 days')
      `).all(userId)) as Array<{
    track_title: string;
    track_artist: string;
    duration_sec: number;
    listened_sec: number;
    played_at: string;
  }>;

  // 4. Load user blacklist
  const blacklistRows = db.prepare(`
    SELECT title, artist FROM blacklist WHERE user_id = ?
  `).all(userId) as Array<{ title: string; artist: string }>;

  // Track-level library aggregation (deduped by trackKey per artist)
  interface LibraryTrackAgg {
    trackKey: string;
    artistKey: string;
    inPlaylist: boolean;
    extraPlaylists: number;
    isLiked: boolean;
    latestActivityMs: number;
  }
  const libraryTracks = new Map<string, LibraryTrackAgg>();

  for (const row of playlistTrackRows) {
    const acc = ensureArtist(row.artist);
    if (!acc) continue;
    const tKey = normalizeTrackKeyLocal(row.artist, row.title);
    const addedMs = parseUtcSqliteMs(row.latest_added_at);
    const existing = libraryTracks.get(tKey);
    if (existing) {
      existing.inPlaylist = true;
      existing.extraPlaylists = Math.max(existing.extraPlaylists, Math.max(0, (Number(row.pl_count) || 1) - 1));
      if (Number.isFinite(addedMs) && (!Number.isFinite(existing.latestActivityMs) || addedMs > existing.latestActivityMs)) {
        existing.latestActivityMs = addedMs;
      }
    } else {
      libraryTracks.set(tKey, {
        trackKey: tKey,
        artistKey: acc.artistKey,
        inPlaylist: true,
        extraPlaylists: Math.max(0, (Number(row.pl_count) || 1) - 1),
        isLiked: false,
        latestActivityMs: addedMs
      });
    }
  }

  for (const row of likedTrackRows) {
    const acc = ensureArtist(row.artist);
    if (!acc) continue;
    const tKey = normalizeTrackKeyLocal(row.artist, row.title);
    const likedMs = parseUtcSqliteMs(row.liked_at);
    const existing = libraryTracks.get(tKey);
    if (existing) {
      existing.isLiked = true;
      if (Number.isFinite(likedMs) && (!Number.isFinite(existing.latestActivityMs) || likedMs > existing.latestActivityMs)) {
        existing.latestActivityMs = likedMs;
      }
    } else {
      libraryTracks.set(tKey, {
        trackKey: tKey,
        artistKey: acc.artistKey,
        inPlaylist: false,
        extraPlaylists: 0,
        isLiked: true,
        latestActivityMs: likedMs
      });
    }
  }

  // Register artists from listening logs and aggregate per-track play stats (for anti-spam damping & Top-25)
  interface TrackPlayAgg {
    trackKey: string;
    artistKey: string;
    qualifiedPlays: number;
    shortSkips: number;
    totalListenedSec: number;
    lastPlayedMs: number;
    rawPlayPts: number;
    rawSkipPts: number;
  }
  const trackPlayMap = new Map<string, TrackPlayAgg>();
  let totalQualifiedPlays = 0;

  for (const row of listeningRows) {
    const acc = ensureArtist(row.track_artist);
    if (!acc) continue;
    const tKey = normalizeTrackKeyLocal(row.track_artist, row.track_title);
    if (!tKey) continue;

    const playedMs = parseUtcSqliteMs(row.played_at);
    const ageDays = Number.isFinite(playedMs) ? Math.max(0, (nowMs - playedMs) / DAY_MS) : 30;
    const decay = computeTimeDecay(ageDays);

    const dur = Number(row.duration_sec) || 0;
    const listened = Number(row.listened_sec) || 0;
    const isQualified = dur > 0
      ? (listened >= dur * 0.60 || listened >= 120)
      : (listened >= 90);
    const isShort = dur > 0
      ? (listened < dur * 0.35 && listened < 45)
      : (listened < 30);

    let tp = trackPlayMap.get(tKey);
    if (!tp) {
      tp = {
        trackKey: tKey,
        artistKey: acc.artistKey,
        qualifiedPlays: 0,
        shortSkips: 0,
        totalListenedSec: 0,
        lastPlayedMs: Number.isFinite(playedMs) ? playedMs : 0,
        rawPlayPts: 0,
        rawSkipPts: 0
      };
      trackPlayMap.set(tKey, tp);
    }

    tp.totalListenedSec += Math.max(0, listened);
    if (Number.isFinite(playedMs) && playedMs > tp.lastPlayedMs) {
      tp.lastPlayedMs = playedMs;
    }

    if (isQualified) {
      tp.qualifiedPlays++;
      tp.rawPlayPts += 3.0 * decay;
      acc.qualifiedPlays++;
      totalQualifiedPlays++;
    } else if (isShort) {
      tp.shortSkips++;
      tp.rawSkipPts += 1.2 * decay;
      acc.shortSkips++;
    } else {
      tp.rawPlayPts += 1.0 * decay;
    }
  }

  // Apply damped play points per track to its artist
  for (const tp of trackPlayMap.values()) {
    const acc = artistAccMap.get(tp.artistKey);
    if (!acc) continue;
    // Soft damping after 10 qualified-equivalent plays (~30 raw pts) on a single looped song
    const dampedPts = tp.rawPlayPts <= 30
      ? tp.rawPlayPts
      : 30 + 9 * Math.log(1 + (tp.rawPlayPts - 30) / 3);
    acc.playScore += dampedPts;
    acc.rawSkipPenalty += tp.rawSkipPts;
  }

  // Compute Top-25 most played tracks (matching listeningStats ranking, requiring >= 2 qualified plays)
  const topTracks = Array.from(trackPlayMap.values())
    .filter(tp => tp.qualifiedPlays >= 2)
    .sort((a, b) => {
      if (b.qualifiedPlays !== a.qualifiedPlays) return b.qualifiedPlays - a.qualifiedPlays;
      if (b.totalListenedSec !== a.totalListenedSec) return b.totalListenedSec - a.totalListenedSec;
      return b.lastPlayedMs - a.lastPlayedMs;
    })
    .slice(0, 25);

  const trackTopBonusMap = new Map<string, number>();
  topTracks.forEach((tp, idx) => {
    const bonus = topRankBonus(idx + 1);
    if (bonus <= 0) return;
    trackTopBonusMap.set(tp.trackKey, bonus);
    const acc = artistAccMap.get(tp.artistKey);
    if (acc) {
      acc.topPlayBonus = Math.min(32, acc.topPlayBonus + bonus);
      acc.isTopPlayed = true;
    }
  });

  // Apply blacklist penalties
  for (const bl of blacklistRows) {
    const acc = ensureArtist(bl.artist);
    if (!acc) continue;
    if (String(bl.title || '').trim() === '*') {
      acc.isBannedArtist = true;
    } else {
      acc.blacklistPenalty = Math.min(12, acc.blacklistPenalty + 3.0);
    }
  }

  // Batch-load artist_metadata for all encountered artists
  const allArtistKeys = Array.from(artistAccMap.keys());
  const metadataByArtist = new Map<string, { category: string | null; subgenres: string[] }>();

  const CHUNK_SIZE = 400;
  for (let i = 0; i < allArtistKeys.length; i += CHUNK_SIZE) {
    const chunk = allArtistKeys.slice(i, i + CHUNK_SIZE);
    if (chunk.length === 0) continue;
    const ph = chunk.map(() => '?').join(',');
    try {
      const rows = db
        .prepare(`SELECT artist_name, category, genres FROM artist_metadata WHERE artist_name IN (${ph})`)
        .all(...chunk) as Array<{ artist_name: string; category: string | null; genres: string | null }>;
      for (const r of rows) {
        let parsedGenres: string[] = [];
        try {
          parsedGenres = sanitizeSubgenres(JSON.parse(r.genres || '[]'));
        } catch (_) {}
        metadataByArtist.set(r.artist_name, {
          category: r.category || null,
          subgenres: parsedGenres
        });
      }
    } catch (_) {}
  }

  for (const acc of artistAccMap.values()) {
    const meta = metadataByArtist.get(acc.artistKey);
    const overrideCat = categoryOverrides?.get(acc.artistKey) || null;
    acc.category = overrideCat || meta?.category || null;
    acc.subgenres = meta?.subgenres || [];
  }

  // Genre accumulators (categories & subgenres)
  const categoryAccMap = new Map<string, InternalGenreAcc>();
  const subgenreAccMap = new Map<string, InternalGenreAcc>();

  const ensureGenreAcc = (
    map: Map<string, InternalGenreAcc>,
    kind: 'category' | 'subgenre',
    genreKey: string
  ): InternalGenreAcc => {
    let g = map.get(genreKey);
    if (!g) {
      g = {
        kind,
        genreKey,
        playScore: 0,
        topPlayBonus: 0,
        playlistScore: 0,
        recentAddsBonus: 0,
        rawSkipPenalty: 0,
        qualifiedPlays: 0,
        shortSkips: 0,
        playlistTrackKeys: new Set(),
        likedTrackKeys: new Set(),
        recentAddKeys: new Set(),
        artistKeys: new Set()
      };
      map.set(genreKey, g);
    }
    return g;
  };

  // Aggregate library tracks into artists and genres
  const artistMultiPlaylistBonus = new Map<string, number>();

  for (const lt of libraryTracks.values()) {
    const acc = artistAccMap.get(lt.artistKey);
    if (!acc) continue;

    if (lt.inPlaylist) acc.playlistTracksCount++;
    if (lt.isLiked) acc.likedTracksCount++;

    if (lt.extraPlaylists > 0) {
      const extraBonus = Math.min(1.5, lt.extraPlaylists * 0.5);
      artistMultiPlaylistBonus.set(acc.artistKey, (artistMultiPlaylistBonus.get(acc.artistKey) || 0) + extraBonus);
    }

    let recencyPts = 0;
    if (Number.isFinite(lt.latestActivityMs)) {
      const ageDays = Math.max(0, (nowMs - lt.latestActivityMs) / DAY_MS);
      if (ageDays <= 14) {
        recencyPts = 2.5;
        acc.recentAddsCount++;
      } else if (ageDays <= 45) {
        recencyPts = 1.2;
      }
    }
    if (recencyPts > 0) {
      acc.recentAddsBonus = Math.min(12, acc.recentAddsBonus + recencyPts);
    }

    // Propagate library presence to category & subgenres
    if (acc.category) {
      const catAcc = ensureGenreAcc(categoryAccMap, 'category', acc.category);
      catAcc.artistKeys.add(acc.artistKey);
      if (lt.inPlaylist) catAcc.playlistTrackKeys.add(lt.trackKey);
      if (lt.isLiked) catAcc.likedTrackKeys.add(lt.trackKey);
      if (recencyPts >= 2.5) catAcc.recentAddKeys.add(lt.trackKey);
      if (recencyPts > 0) {
        catAcc.recentAddsBonus = Math.min(35, catAcc.recentAddsBonus + recencyPts * 0.65);
      }
    }

    if (acc.subgenres.length > 0) {
      const subWeight = 1 / Math.sqrt(acc.subgenres.length);
      for (const sg of acc.subgenres) {
        const sgAcc = ensureGenreAcc(subgenreAccMap, 'subgenre', sg);
        sgAcc.artistKeys.add(acc.artistKey);
        if (lt.inPlaylist) sgAcc.playlistTrackKeys.add(lt.trackKey);
        if (lt.isLiked) sgAcc.likedTrackKeys.add(lt.trackKey);
        if (recencyPts >= 2.5) sgAcc.recentAddKeys.add(lt.trackKey);
        if (recencyPts > 0) {
          sgAcc.recentAddsBonus = Math.min(25, sgAcc.recentAddsBonus + recencyPts * 0.5 * subWeight);
        }
      }
    }
  }

  // Finalize artist ratings and propagate plays/top-bonuses/skips to categories & subgenres
  const artistRatings = new Map<string, ArtistRatingEntry>();
  let maxArtistRating = 0;

  for (const acc of artistAccMap.values()) {
    const multiBonus = Math.min(6, artistMultiPlaylistBonus.get(acc.artistKey) || 0);
    acc.playlistScore =
      (acc.playlistTracksCount > 0 ? 3.2 * Math.sqrt(acc.playlistTracksCount) + 0.6 * acc.playlistTracksCount : 0) +
      2.2 * acc.likedTracksCount +
      multiBonus +
      acc.recentAddsBonus;

    const positiveSum = acc.playScore + acc.topPlayBonus + acc.playlistScore;
    const skipPenaltyCapped = Math.min(15, positiveSum * 0.35, acc.rawSkipPenalty);
    const totalPenalty = acc.isBannedArtist
      ? positiveSum
      : skipPenaltyCapped + acc.blacklistPenalty;

    const finalRating = acc.isBannedArtist ? 0 : Math.max(0, positiveSum - totalPenalty);
    if (finalRating > maxArtistRating) maxArtistRating = finalRating;

    artistRatings.set(acc.artistKey, {
      artistKey: acc.artistKey,
      displayName: acc.displayName,
      category: acc.category,
      rating: round2(finalRating),
      playScore: round2(acc.playScore),
      topPlayBonus: round2(acc.topPlayBonus),
      playlistScore: round2(acc.playlistScore),
      penaltyScore: round2(totalPenalty),
      qualifiedPlays: acc.qualifiedPlays,
      shortSkips: acc.shortSkips,
      playlistTracksCount: acc.playlistTracksCount,
      likedTracksCount: acc.likedTracksCount,
      recentAddsCount: acc.recentAddsCount,
      isTopPlayed: acc.isTopPlayed
    });

    if (acc.category) {
      const catAcc = ensureGenreAcc(categoryAccMap, 'category', acc.category);
      catAcc.artistKeys.add(acc.artistKey);
      catAcc.playScore += acc.playScore;
      catAcc.topPlayBonus = Math.min(60, catAcc.topPlayBonus + acc.topPlayBonus);
      catAcc.rawSkipPenalty += acc.rawSkipPenalty;
      catAcc.qualifiedPlays += acc.qualifiedPlays;
      catAcc.shortSkips += acc.shortSkips;
    }

    if (acc.subgenres.length > 0) {
      const subWeight = 1 / Math.sqrt(acc.subgenres.length);
      for (const sg of acc.subgenres) {
        const sgAcc = ensureGenreAcc(subgenreAccMap, 'subgenre', sg);
        sgAcc.artistKeys.add(acc.artistKey);
        sgAcc.playScore += acc.playScore * subWeight;
        sgAcc.topPlayBonus = Math.min(45, sgAcc.topPlayBonus + acc.topPlayBonus * subWeight);
        sgAcc.rawSkipPenalty += acc.rawSkipPenalty * subWeight;
        sgAcc.qualifiedPlays += acc.qualifiedPlays;
        sgAcc.shortSkips += acc.shortSkips;
      }
    }
  }

  // Finalize category and subgenre ratings
  const finalizeGenreMap = (
    accMap: Map<string, InternalGenreAcc>,
    isSubgenre: boolean
  ): { entries: Map<string, GenreRatingEntry>; maxRating: number } => {
    const entries = new Map<string, GenreRatingEntry>();
    let maxRating = 0;

    for (const g of accMap.values()) {
      const plCount = g.playlistTrackKeys.size;
      const likedCount = g.likedTrackKeys.size;
      const artistCount = g.artistKeys.size;

      // Balanced library score for a genre: distinct tracks + distinct artists + likes + recent additions
      const baseLibScore =
        (plCount > 0 ? 5.0 * Math.sqrt(plCount) + 0.55 * plCount : 0) +
        (artistCount > 0 ? 2.2 * Math.sqrt(artistCount) : 0) +
        1.4 * likedCount +
        g.recentAddsBonus;

      g.playlistScore = isSubgenre ? baseLibScore * 0.75 : baseLibScore;

      const positiveSum = g.playScore + g.topPlayBonus + g.playlistScore;
      const penaltyCapped = Math.min(25, positiveSum * 0.25, g.rawSkipPenalty * 0.5);
      const finalRating = Math.max(0, positiveSum - penaltyCapped);

      if (finalRating > maxRating) maxRating = finalRating;

      entries.set(g.genreKey, {
        kind: g.kind,
        genreKey: g.genreKey,
        rating: round2(finalRating),
        playScore: round2(g.playScore),
        topPlayBonus: round2(g.topPlayBonus),
        playlistScore: round2(g.playlistScore),
        penaltyScore: round2(penaltyCapped),
        qualifiedPlays: g.qualifiedPlays,
        shortSkips: g.shortSkips,
        playlistTracksCount: plCount,
        likedTracksCount: likedCount,
        recentAddsCount: g.recentAddKeys.size
      });
    }

    return { entries, maxRating };
  };

  const { entries: categories, maxRating: maxCategoryRating } = finalizeGenreMap(categoryAccMap, false);
  const { entries: subgenres, maxRating: maxSubgenreRating } = finalizeGenreMap(subgenreAccMap, true);

  // Atomically persist to SQLite
  try {
    const deleteGenres = db.prepare('DELETE FROM user_genre_ratings WHERE user_id = ?');
    const deleteArtists = db.prepare('DELETE FROM user_artist_ratings WHERE user_id = ?');

    const insertGenre = db.prepare(`
      INSERT INTO user_genre_ratings (
        user_id, kind, genre_key, rating, play_score, top_play_bonus, playlist_score,
        penalty_score, qualified_plays, short_skips, playlist_tracks_count,
        liked_tracks_count, recent_adds_count, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    `);

    const insertArtist = db.prepare(`
      INSERT INTO user_artist_ratings (
        user_id, artist_key, display_name, category, rating, play_score, top_play_bonus,
        playlist_score, penalty_score, qualified_plays, short_skips,
        playlist_tracks_count, liked_tracks_count, recent_adds_count, is_top_played, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    `);

    const persistTx = db.transaction(() => {
      deleteGenres.run(userId);
      deleteArtists.run(userId);

      for (const g of categories.values()) {
        insertGenre.run(
          userId,
          g.kind,
          g.genreKey,
          g.rating,
          g.playScore,
          g.topPlayBonus,
          g.playlistScore,
          g.penaltyScore,
          g.qualifiedPlays,
          g.shortSkips,
          g.playlistTracksCount,
          g.likedTracksCount,
          g.recentAddsCount
        );
      }

      for (const sg of subgenres.values()) {
        insertGenre.run(
          userId,
          sg.kind,
          sg.genreKey,
          sg.rating,
          sg.playScore,
          sg.topPlayBonus,
          sg.playlistScore,
          sg.penaltyScore,
          sg.qualifiedPlays,
          sg.shortSkips,
          sg.playlistTracksCount,
          sg.likedTracksCount,
          sg.recentAddsCount
        );
      }

      for (const a of artistRatings.values()) {
        insertArtist.run(
          userId,
          a.artistKey,
          a.displayName,
          a.category,
          a.rating,
          a.playScore,
          a.topPlayBonus,
          a.playlistScore,
          a.penaltyScore,
          a.qualifiedPlays,
          a.shortSkips,
          a.playlistTracksCount,
          a.likedTracksCount,
          a.recentAddsCount,
          a.isTopPlayed ? 1 : 0
        );
      }
    });

    persistTx();
  } catch (err: any) {
    console.warn(`[TasteRating] Persist warning for user ${userId}:`, err?.message || err);
  }

  return {
    userId,
    resetAt,
    totalQualifiedPlays,
    maxCategoryRating: round2(maxCategoryRating),
    maxSubgenreRating: round2(maxSubgenreRating),
    maxArtistRating: round2(maxArtistRating),
    categories,
    subgenres,
    artists: artistRatings
  };
}

/**
 * Recomputes taste ratings for every user in the database.
 */
export function recomputeAllUsersTasteRatings(): void {
  try {
    const users = db.prepare('SELECT id FROM users').all() as Array<{ id: number }>;
    for (const u of users) {
      recomputeUserTasteRatings(u.id);
    }
  } catch (err: any) {
    console.warn('[TasteRating] recomputeAllUsersTasteRatings warning:', err?.message || err);
  }
}

/**
 * Debounced background recompute (max once per 10s per user) triggered on plays/likes/playlists/blacklist.
 */
export function scheduleUserRatingRefresh(userId: number): void {
  if (!Number.isInteger(userId) || userId <= 0) return;
  if (pendingRefreshTimers.has(userId)) return;

  const timer = setTimeout(() => {
    pendingRefreshTimers.delete(userId);
    try {
      recomputeUserTasteRatings(userId);
    } catch (err: any) {
      console.warn(`[TasteRating] Scheduled recompute warning for user ${userId}:`, err?.message || err);
    }
  }, REFRESH_DEBOUNCE_MS);

  if (typeof timer.unref === 'function') {
    timer.unref();
  }
  pendingRefreshTimers.set(userId, timer);
}

/**
 * Connects listeningStats record/reset events to the taste rating engine without circular imports.
 */
export function registerTasteRatingHooks(): void {
  if (listeningHookRegistered) return;
  listeningHookRegistered = true;

  registerListeningChangeListener((event) => {
    if (event.type === 'reset') {
      // Cancel pending debounced refreshes and immediately recompute all users after a stats reset
      for (const timer of pendingRefreshTimers.values()) {
        clearTimeout(timer);
      }
      pendingRefreshTimers.clear();
      recomputeAllUsersTasteRatings();
    } else if (event.type === 'record' && event.userId) {
      scheduleUserRatingRefresh(event.userId);
    }
  });
}

/**
 * Computes the dynamic number of NEW discovery tracks for a Daily Mix.
 * Higher genre rating + more genre plays + more total plays -> more new tracks added (10..34, mix cap 45).
 */
export function computeDynamicNewTrackTarget(input: DynamicMixQuotaInput): DynamicMixQuota {
  const baseNew =
    input.noveltyMode === 'familiar' ? 10 : input.noveltyMode === 'discovery' ? 17 : 13;

  const safeGenreRating = Math.max(0, Number(input.genreRating) || 0);
  const safeMaxRating = Math.max(1, Number(input.maxUserGenreRating) || 1);
  const safeGenrePlays = Math.max(0, Math.floor(Number(input.genreQualifiedPlays) || 0));
  const safeTotalPlays = Math.max(0, Math.floor(Number(input.totalQualifiedPlays) || 0));
  const safeFamiliar = Math.max(0, Math.floor(Number(input.familiarCount) || 0));
  const safeRecurrent = Math.max(0, Math.floor(Number(input.recurrentCount) || 0));

  const relativeShare = safeGenreRating > 0 ? Math.min(1, safeGenreRating / safeMaxRating) : 0;
  const absoluteStrength = 1 - Math.exp(-safeGenreRating / 120);
  const genreAffinity = Math.max(0, Math.min(1, 0.6 * relativeShare + 0.4 * absoluteStrength));
  const genreAffinityBonus = Math.round(genreAffinity * 10); // 0..10

  const genrePlayBonus = Math.min(7, Math.floor(2.4 * Math.log(1 + safeGenrePlays / 3))); // 0..7
  const globalPlayBonus = Math.min(3, Math.floor(1.1 * Math.log(1 + safeTotalPlays / 15))); // 0..3

  const rawFresh = baseNew + genreAffinityBonus + genrePlayBonus + globalPlayBonus;
  const clampedFresh = Math.max(MIN_FRESH_TRACKS, Math.min(MAX_FRESH_TRACKS, rawFresh));

  const maxAllowedFreshByCap = Math.max(MIN_FRESH_TRACKS, MAX_MIX_SIZE - safeFamiliar - safeRecurrent);
  const targetFreshCount = Math.min(clampedFresh, maxAllowedFreshByCap);
  const targetMixSize = Math.min(MAX_MIX_SIZE, safeFamiliar + safeRecurrent + targetFreshCount);

  return {
    targetFreshCount,
    targetMixSize,
    baseNew,
    genreAffinityBonus,
    genrePlayBonus,
    globalPlayBonus,
    genreRating: round2(safeGenreRating),
    genreAffinity: round2(genreAffinity),
    genreQualifiedPlays: safeGenrePlays,
    totalQualifiedPlays: safeTotalPlays
  };
}

/**
 * Returns an admin diagnostic summary of all users' current genre, subgenre & artist ratings
 * alongside their projected dynamic new-track quotas.
 */
export function getAdminTasteRatingsSummary() {
  const users = db.prepare('SELECT id, username, display_name FROM users ORDER BY id ASC').all() as Array<{
    id: number;
    username: string;
    display_name: string;
  }>;

  return users.map((u) => {
    const profile = recomputeUserTasteRatings(u.id);

    // Read user's noveltyMode & familiarCount from user_settings if present
    let noveltyMode: TasteNoveltyMode = 'balanced';
    let familiarCount = 6;
    try {
      const prefRow = db
        .prepare("SELECT value FROM user_settings WHERE user_id = ? AND key = 'daily_mix_prefs'")
        .get(u.id) as { value?: string } | undefined;
      if (prefRow?.value) {
        const parsed = JSON.parse(prefRow.value);
        if (parsed.noveltyMode === 'familiar' || parsed.noveltyMode === 'balanced' || parsed.noveltyMode === 'discovery') {
          noveltyMode = parsed.noveltyMode;
        }
        const fc = Number(parsed.familiarCount);
        if (Number.isFinite(fc) && fc >= 2 && fc <= 12) {
          familiarCount = Math.round(fc);
        }
      }
    } catch (_) {}

    const sortedCategories = Array.from(profile.categories.values())
      .sort((a, b) => b.rating - a.rating)
      .map((cat) => {
        const quota = computeDynamicNewTrackTarget({
          noveltyMode,
          familiarCount,
          recurrentCount: 0,
          genreRating: cat.rating,
          maxUserGenreRating: profile.maxCategoryRating,
          genreQualifiedPlays: cat.qualifiedPlays,
          totalQualifiedPlays: profile.totalQualifiedPlays
        });
        return {
          ...cat,
          projectedNewTracks: quota.targetFreshCount,
          projectedMixSizeBase: quota.targetMixSize,
          quotaBreakdown: {
            baseNew: quota.baseNew,
            genreAffinityBonus: quota.genreAffinityBonus,
            genrePlayBonus: quota.genrePlayBonus,
            globalPlayBonus: quota.globalPlayBonus
          }
        };
      });

    const topSubgenres = Array.from(profile.subgenres.values())
      .sort((a, b) => b.rating - a.rating)
      .slice(0, 15);

    const topArtists = Array.from(profile.artists.values())
      .sort((a, b) => b.rating - a.rating)
      .slice(0, 20);

    return {
      userId: u.id,
      username: u.username,
      displayName: u.display_name,
      resetAt: profile.resetAt,
      totalQualifiedPlays: profile.totalQualifiedPlays,
      noveltyMode,
      familiarCount,
      categories: sortedCategories,
      topSubgenres,
      topArtists
    };
  });
}
