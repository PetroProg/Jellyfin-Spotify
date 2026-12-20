import fs from 'fs';
import { db } from './db';
import { isTrackBlacklistedForUser, isPathInsideMusicDir } from './downloader';
import {
  extractPrimaryArtist,
  hasCyrillic,
  classifyArtistByAnchors,
  normalizeTrackKey,
  resolveArtistMetadata
} from './dailyMix';

export interface RecommendationTrack {
  id: number;
  title: string;
  artist: string;
  album: string;
  cover_url: string;
  duration_ms: number;
  is_local: boolean;
  spotify_id?: string;
}

export interface RecommendationOptions {
  playlistId?: number | null;
  seedArtists?: string[];
  seedTrackTitle?: string;
  excludeTrackIds?: number[];
  limit?: number;
}

interface ParsedArtistMeta {
  artist_name: string;
  category: string | null;
  genres: string[];
  relatedNames: string[];
}

interface ScoredCandidate {
  track: RecommendationTrack;
  primaryArtist: string;
  trackKey: string;
  baseScore: number;
  isAdjacent: boolean;
}

interface PoolCacheEntry {
  candidates: ScoredCandidate[];
  playlistExcludedIds: Set<number>;
  playlistExcludedKeys: Set<string>;
  cachedAt: number;
}

type CisProfile = 'non_cis' | 'cis' | 'mixed';

const recPoolCache = new Map<string, PoolCacheEntry>();
const REC_CACHE_TTL_MS = 3 * 60 * 1000; // 3 minutes TTL
const MAX_REC_CACHE_SIZE = 200;

const inFlightMetadataResolves = new Set<string>();
const MAX_IN_FLIGHT_RESOLVES = 16;

const ADJACENT_CATEGORIES: Record<string, string[]> = {
  rock: ['classic_rock'],
  classic_rock: ['rock', 'retro_pop'],
  phonk: ['electronic'],
  electronic: ['phonk'],
  hiphop_ru: ['pop_ru', 'hiphop_intl'],
  pop_ru: ['hiphop_ru', 'pop'],
  hiphop_intl: ['hiphop_ru'],
  pop: ['retro_pop', 'chill', 'pop_ru'],
  retro_pop: ['pop', 'classic_rock'],
  chill: ['pop']
};

export function invalidateUserRecCache(userId?: number) {
  if (!userId) {
    recPoolCache.clear();
    return;
  }
  const prefix = `${userId}:::`;
  for (const k of recPoolCache.keys()) {
    if (k.startsWith(prefix)) {
      recPoolCache.delete(k);
    }
  }
}

function pruneRecCache() {
  if (recPoolCache.size > MAX_REC_CACHE_SIZE) {
    const now = Date.now();
    for (const [k, v] of recPoolCache.entries()) {
      if (now - v.cachedAt > REC_CACHE_TTL_MS) {
        recPoolCache.delete(k);
      }
    }
    if (recPoolCache.size > MAX_REC_CACHE_SIZE) {
      let toRemove = recPoolCache.size - Math.floor(MAX_REC_CACHE_SIZE * 0.8);
      for (const k of recPoolCache.keys()) {
        recPoolCache.delete(k);
        if (--toRemove <= 0) break;
      }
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

function parseArtistMetaRow(row: any): ParsedArtistMeta {
  const genres = parseJsonArray<string>(row.genres)
    .map((g) => String(g || '').toLowerCase().trim())
    .filter(Boolean);
  const related = parseJsonArray<any>(row.related_artists);
  const relatedNames = related
    .map((r) => String(typeof r === 'string' ? r : r?.name || '').trim())
    .filter(Boolean);
  return {
    artist_name: String(row.artist_name || '').toLowerCase().trim(),
    category: row.category ? String(row.category).trim() : null,
    genres,
    relatedNames
  };
}

function loadArtistMetaBatch(artistKeys: string[]): Map<string, ParsedArtistMeta> {
  const result = new Map<string, ParsedArtistMeta>();
  const unique = Array.from(new Set(artistKeys.map((a) => a.toLowerCase().trim()).filter(Boolean)));
  if (unique.length === 0) return result;

  const CHUNK_SIZE = 200;
  for (let i = 0; i < unique.length; i += CHUNK_SIZE) {
    const chunk = unique.slice(i, i + CHUNK_SIZE);
    const placeholders = chunk.map(() => '?').join(',');
    const rows = db.prepare(`
      SELECT artist_name, category, genres, related_artists
      FROM artist_metadata
      WHERE artist_name IN (${placeholders})
    `).all(...chunk) as any[];
    for (const row of rows) {
      const parsed = parseArtistMetaRow(row);
      if (parsed.artist_name) {
        result.set(parsed.artist_name, parsed);
      }
    }
  }
  return result;
}

function isCandidateCis(
  title: string,
  artist: string,
  meta?: ParsedArtistMeta | null
): boolean {
  if (hasCyrillic(title) || hasCyrillic(artist)) return true;
  if (meta?.category === 'hiphop_ru' || meta?.category === 'pop_ru') return true;
  if (meta?.genres?.some((g) => /russian|ukrainian|kazakh|belarusian/i.test(g))) return true;
  if (meta?.relatedNames) {
    let cyrRel = 0;
    for (const rn of meta.relatedNames) {
      if (hasCyrillic(rn)) cyrRel++;
      if (cyrRel >= 2) return true;
    }
  }
  return false;
}

function inferCategoriesFromPlaylistName(playlistName: string, cisRatio: number): string[] {
  const name = (playlistName || '').toLowerCase().trim();
  if (!name) return [];

  const hints: string[] = [];

  if (/\b(classic\s*rock|old\s*songs?|retro\s*rock|70s|80s)\b|классическ\w*\s*рок/i.test(name)) {
    hints.push('classic_rock');
  } else if (/\b(rock|metal|metalcore|punk|grunge|alt[\s-]*rock|alternative|hard\s*rock)\b|рок|метал|альтернатив/i.test(name)) {
    hints.push('rock');
  }

  if (/\b(phonk|funk|drift|montagem|brazilian)\b|фонк/i.test(name)) {
    hints.push('phonk', 'electronic');
  } else if (/\b(electronic|edm|techno|house|trance|dnb|drum\s*and\s*bass|dubstep|rave|dance|club|synthwave|hardstyle|hardtekk)\b|электрон|дэнс|рейв|техно|хаус/i.test(name)) {
    hints.push('electronic');
  }

  if (/\b(rap|hip[\s-]*hop|trap|drill|grime)\b|рэп|хип[\s-]*хоп|трэп/i.test(name)) {
    if (cisRatio >= 0.65 || /русск\w*\s*(рэп|хип)/i.test(name)) {
      hints.push('hiphop_ru');
    } else if (cisRatio < 0.10 || /зарубежн\w*\s*(рэп|хип)/i.test(name)) {
      hints.push('hiphop_intl');
    } else {
      hints.push('hiphop_ru', 'hiphop_intl');
    }
  }

  if (/\b(pop|retro|disco|r&b|rnb|soul)\b|поп|ретро/i.test(name)) {
    hints.push('pop');
  }

  if (/\b(chill|lo[\s-]*fi|lofi|ambient|indie|acoustic|study|relax)\b|чилл|инди|лоуфай/i.test(name)) {
    hints.push('chill');
  }

  return Array.from(new Set(hints));
}

function scheduleBackgroundMetadataEnrich(artists: { artist: string; title?: string }[]) {
  if (inFlightMetadataResolves.size >= MAX_IN_FLIGHT_RESOLVES) return;
  let scheduled = 0;
  for (const item of artists) {
    if (scheduled >= 4 || inFlightMetadataResolves.size >= MAX_IN_FLIGHT_RESOLVES) break;
    const key = extractPrimaryArtist(item.artist).toLowerCase().trim();
    if (!key || key === 'unknown artist' || inFlightMetadataResolves.has(key)) continue;
    inFlightMetadataResolves.add(key);
    scheduled++;
    resolveArtistMetadata(item.artist, item.title)
      .catch(() => {})
      .finally(() => {
        inFlightMetadataResolves.delete(key);
      });
  }
}

function splitCollaboratorKeys(artistStr: string): string[] {
  const keys: string[] = [];
  const primary = extractPrimaryArtist(artistStr).toLowerCase().trim();
  if (primary && primary !== 'unknown artist') keys.push(primary);
  const parts = String(artistStr || '')
    .split(/[,&/;]| feat\.? | ft\.? | при уч\.? /i)
    .map((p) => p.trim().toLowerCase())
    .filter((p) => p.length > 0 && p !== 'unknown artist');
  for (const p of parts) {
    if (!keys.includes(p)) keys.push(p);
  }
  return keys;
}

function getEffectiveCategory(artistStr: string, metaMap: Map<string, ParsedArtistMeta>): string | null {
  const primary = extractPrimaryArtist(artistStr).toLowerCase().trim();
  const meta = metaMap.get(primary);
  if (meta?.category) return meta.category;
  return classifyArtistByAnchors(primary);
}

function sampleFromPool(
  pool: ScoredCandidate[],
  excludedIds: Set<number>,
  excludedKeys: Set<string>,
  limit: number
): RecommendationTrack[] {
  const primaryBucket: { item: ScoredCandidate; jittered: number }[] = [];
  const adjacentBucket: { item: ScoredCandidate; jittered: number }[] = [];

  for (const cand of pool) {
    if (excludedIds.has(cand.track.id)) continue;
    if (excludedKeys.has(cand.trackKey)) continue;
    const jittered = cand.baseScore + (Math.random() - 0.5) * 24;
    if (cand.isAdjacent) {
      adjacentBucket.push({ item: cand, jittered });
    } else {
      primaryBucket.push({ item: cand, jittered });
    }
  }

  primaryBucket.sort((a, b) => b.jittered - a.jittered);
  adjacentBucket.sort((a, b) => b.jittered - a.jittered);

  const ordered = [...primaryBucket, ...adjacentBucket];
  const selected: RecommendationTrack[] = [];
  const chosenIds = new Set<number>();
  const chosenKeys = new Set<string>();
  const artistCounts = new Map<string, number>();

  // Pass 1: maximize artist variety (max 1 track per artist)
  for (const { item } of ordered) {
    if (selected.length >= limit) break;
    if (chosenIds.has(item.track.id) || chosenKeys.has(item.trackKey)) continue;
    const cnt = artistCounts.get(item.primaryArtist) || 0;
    if (cnt >= 1) continue;
    chosenIds.add(item.track.id);
    chosenKeys.add(item.trackKey);
    artistCounts.set(item.primaryArtist, cnt + 1);
    selected.push(item.track);
  }

  // Pass 2: allow up to 2 tracks per artist if needed
  if (selected.length < limit) {
    for (const { item } of ordered) {
      if (selected.length >= limit) break;
      if (chosenIds.has(item.track.id) || chosenKeys.has(item.trackKey)) continue;
      const cnt = artistCounts.get(item.primaryArtist) || 0;
      if (cnt >= 2) continue;
      chosenIds.add(item.track.id);
      chosenKeys.add(item.trackKey);
      artistCounts.set(item.primaryArtist, cnt + 1);
      selected.push(item.track);
    }
  }

  // Pass 3: allow up to 3 tracks per artist only if local pool is still tiny
  if (selected.length < limit) {
    for (const { item } of ordered) {
      if (selected.length >= limit) break;
      if (chosenIds.has(item.track.id) || chosenKeys.has(item.trackKey)) continue;
      const cnt = artistCounts.get(item.primaryArtist) || 0;
      if (cnt >= 3) continue;
      chosenIds.add(item.track.id);
      chosenKeys.add(item.trackKey);
      artistCounts.set(item.primaryArtist, cnt + 1);
      selected.push(item.track);
    }
  }

  return selected;
}

async function buildRecommendationPool(
  userId: number,
  playlistId: number | null,
  cleanSeedArtists: string[],
  cleanTrackTitle: string
): Promise<PoolCacheEntry> {
  const playlistExcludedIds = new Set<number>();
  const playlistExcludedKeys = new Set<string>();

  let playlistName = '';
  const seedTrackEntries: { title: string; artist: string }[] = [];

  // 1. Load full playlist tracks when playlistId > 0 (with strict user ownership check)
  if (playlistId && playlistId > 0) {
    const playlist: any = db.prepare(
      'SELECT id, name, is_daily_mix FROM playlists WHERE id = ? AND user_id = ? AND deleted_at IS NULL'
    ).get(playlistId, userId);

    if (playlist) {
      playlistName = String(playlist.name || '');
      const plTracks = db.prepare(`
        SELECT t.id, t.title, t.artist
        FROM playlist_tracks pt
        JOIN tracks t ON t.id = pt.track_id
        WHERE pt.playlist_id = ?
      `).all(playlist.id) as any[];

      for (const tr of plTracks) {
        if (typeof tr.id === 'number' && tr.id > 0) {
          playlistExcludedIds.add(tr.id);
        }
        playlistExcludedKeys.add(normalizeTrackKey(tr.artist || '', tr.title || ''));
        seedTrackEntries.push({
          title: String(tr.title || ''),
          artist: String(tr.artist || '')
        });
      }
    }
  }

  // Fallback / supplement with explicit seed artists when no playlist or empty playlist
  if (seedTrackEntries.length === 0) {
    for (let i = 0; i < cleanSeedArtists.length; i++) {
      seedTrackEntries.push({
        title: i === 0 ? cleanTrackTitle : '',
        artist: cleanSeedArtists[i]
      });
    }
  }

  const seedPrimaryKeys: string[] = [];
  const seedPrimaryKeySet = new Set<string>();
  const seedAllArtistKeys = new Set<string>();

  for (const entry of seedTrackEntries) {
    const primary = extractPrimaryArtist(entry.artist).toLowerCase().trim();
    if (primary && primary !== 'unknown artist' && !seedPrimaryKeySet.has(primary)) {
      seedPrimaryKeySet.add(primary);
      seedPrimaryKeys.push(primary);
    }
    for (const k of splitCollaboratorKeys(entry.artist)) {
      seedAllArtistKeys.add(k);
    }
  }

  // 2. Load artist_metadata for all seed artists
  const seedMetaMap = loadArtistMetaBatch(Array.from(seedAllArtistKeys));

  // Identify missing seed artists
  const missingSeeds: { artist: string; title?: string }[] = [];
  const seenMissing = new Set<string>();
  for (const entry of seedTrackEntries) {
    const primary = extractPrimaryArtist(entry.artist).toLowerCase().trim();
    if (!primary || primary === 'unknown artist' || seenMissing.has(primary)) continue;
    if (!seedMetaMap.has(primary)) {
      seenMissing.add(primary);
      missingSeeds.push({ artist: entry.artist, title: entry.title });
    }
  }

  // Check if we have ANY category signal right now
  let knownSeedCategoryCount = 0;
  for (const entry of seedTrackEntries) {
    if (getEffectiveCategory(entry.artist, seedMetaMap)) {
      knownSeedCategoryCount++;
    }
  }

  // Pre-compute rough CIS ratio to check playlist name hints
  let roughCisCount = 0;
  for (const entry of seedTrackEntries) {
    const primary = extractPrimaryArtist(entry.artist).toLowerCase().trim();
    const meta = seedMetaMap.get(primary);
    if (isCandidateCis(entry.title, entry.artist, meta)) roughCisCount++;
  }
  const roughCisRatio = seedTrackEntries.length > 0 ? roughCisCount / seedTrackEntries.length : 0;
  const initialNameHints = inferCategoriesFromPlaylistName(playlistName, roughCisRatio);

  // If zero category signal at all (e.g. single unknown artist from Search), do bounded fast resolve (1.5s cap)
  if (knownSeedCategoryCount === 0 && initialNameHints.length === 0 && missingSeeds.length > 0) {
    const toResolveNow = missingSeeds.slice(0, 2);
    try {
      await Promise.race([
        Promise.allSettled(toResolveNow.map((s) => resolveArtistMetadata(s.artist, s.title))),
        new Promise((resolve) => setTimeout(resolve, 1500))
      ]);
      const refreshed = loadArtistMetaBatch(toResolveNow.map((s) => extractPrimaryArtist(s.artist).toLowerCase()));
      for (const [k, v] of refreshed.entries()) {
        seedMetaMap.set(k, v);
      }
    } catch (_) {}
  }

  // Schedule non-blocking background enrichment for remaining uncached seed artists
  const stillMissing = missingSeeds.filter((s) => !seedMetaMap.has(extractPrimaryArtist(s.artist).toLowerCase().trim()));
  if (stillMissing.length > 0) {
    scheduleBackgroundMetadataEnrich(stillMissing);
  }

  // 3. Build Playlist / Seed Genre + Language + Related Artists Profile
  const categoryVotes = new Map<string, number>();
  const genreTokens = new Set<string>();
  const relatedArtistScores = new Map<string, number>();
  let cisCount = 0;

  for (const entry of seedTrackEntries) {
    const primary = extractPrimaryArtist(entry.artist).toLowerCase().trim();
    const meta = seedMetaMap.get(primary);
    const cat = meta?.category || classifyArtistByAnchors(primary);

    if (cat) {
      categoryVotes.set(cat, (categoryVotes.get(cat) || 0) + 1);
    }
    if (meta) {
      for (const g of meta.genres) {
        if (g.length >= 2) genreTokens.add(g);
      }
      for (const relName of meta.relatedNames) {
        const relKey = extractPrimaryArtist(relName).toLowerCase().trim();
        if (!relKey || seedPrimaryKeySet.has(relKey)) continue;
        relatedArtistScores.set(relKey, (relatedArtistScores.get(relKey) || 0) + 1);
      }
    }

    if (isCandidateCis(entry.title, entry.artist, meta)) {
      cisCount++;
    }
  }

  const cisRatio = seedTrackEntries.length > 0 ? cisCount / seedTrackEntries.length : 0;
  const cisProfile: CisProfile = cisRatio < 0.10 ? 'non_cis' : (cisRatio >= 0.65 ? 'cis' : 'mixed');

  // Apply playlist name genre hint as a calibrated prior
  const nameHintCategories = inferCategoriesFromPlaylistName(playlistName, cisRatio);
  if (nameHintCategories.length > 0) {
    const priorWeight = Math.max(3, Math.round(seedTrackEntries.length * 0.35));
    const perHint = priorWeight / nameHintCategories.length;
    for (const hintCat of nameHintCategories) {
      categoryVotes.set(hintCat, (categoryVotes.get(hintCat) || 0) + perHint);
    }
  }

  // Determine primaryCategories and adjacentCategories
  const primaryCategories = new Set<string>();
  const sortedVotes = Array.from(categoryVotes.entries()).sort((a, b) => b[1] - a[1]);
  const totalVotes = sortedVotes.reduce((acc, [, v]) => acc + v, 0);

  if (totalVotes > 0) {
    // Always include the top category
    primaryCategories.add(sortedVotes[0][0]);
    for (let i = 1; i < sortedVotes.length; i++) {
      const [cat, votes] = sortedVotes[i];
      const share = votes / totalVotes;
      // Include secondary category only if it represents a meaningful share (>= 22%) of the playlist
      if (share >= 0.22) {
        primaryCategories.add(cat);
      }
    }
  }

  // Explicit playlist name hints are always primary
  for (const hintCat of nameHintCategories) {
    primaryCategories.add(hintCat);
  }

  // If non_cis, never keep hiphop_ru in primaryCategories
  if (cisProfile === 'non_cis') {
    primaryCategories.delete('hiphop_ru');
  }

  const adjacentCategories = new Set<string>();
  for (const pCat of primaryCategories) {
    for (const adj of ADJACENT_CATEGORIES[pCat] || []) {
      if (primaryCategories.has(adj)) continue;
      if (cisProfile === 'non_cis' && adj === 'hiphop_ru') continue;
      adjacentCategories.add(adj);
    }
  }

  const allowedCategories = new Set<string>([...primaryCategories, ...adjacentCategories]);

  // 4. Collect user's liked tracks and co-occurring playlists
  const likedTrackIds = new Set<number>();
  try {
    const likedRows = db.prepare('SELECT track_id FROM liked_tracks WHERE user_id = ?').all(userId) as any[];
    for (const r of likedRows) {
      if (typeof r.track_id === 'number') likedTrackIds.add(r.track_id);
    }
  } catch (_) {}

  // Co-occurring user playlists: find other playlists sharing >= 2 seed artists
  const coOccurringTrackIds = new Set<number>();
  const trustedSameGenreTrackIds = new Set<number>();
  try {
    if (seedPrimaryKeys.length > 0) {
      const userPlaylists = db.prepare(`
        SELECT id, name, is_daily_mix
        FROM playlists
        WHERE user_id = ? AND id != ? AND deleted_at IS NULL
      `).all(userId, playlistId && playlistId > 0 ? playlistId : -999999) as any[];

      const minOverlap = seedPrimaryKeys.length <= 2 ? 1 : 2;
      const matchingPlIds: number[] = [];

      for (const pl of userPlaylists) {
        const plTracks = db.prepare(`
          SELECT t.id, t.artist
          FROM playlist_tracks pt
          JOIN tracks t ON t.id = pt.track_id
          WHERE pt.playlist_id = ?
        `).all(pl.id) as any[];

        let overlap = 0;
        const matchedArtists = new Set<string>();
        for (const tr of plTracks) {
          const pArt = extractPrimaryArtist(tr.artist || '').toLowerCase().trim();
          if (seedPrimaryKeySet.has(pArt) && !matchedArtists.has(pArt)) {
            matchedArtists.add(pArt);
            overlap++;
          }
        }

        if (overlap >= minOverlap) {
          matchingPlIds.push(pl.id);
          // Check if this co-occurring playlist is strongly aligned with our primaryCategories
          let aligned = 0;
          let classified = 0;
          if (primaryCategories.size > 0) {
            const plArtistKeys = plTracks.map((t) => extractPrimaryArtist(t.artist || '').toLowerCase().trim());
            const plMeta = loadArtistMetaBatch(plArtistKeys);
            for (const tr of plTracks) {
              const cat = getEffectiveCategory(tr.artist || '', plMeta);
              if (cat) {
                classified++;
                if (primaryCategories.has(cat)) aligned++;
              }
            }
          }
          const isStronglyAligned = classified > 0 && (aligned / classified) >= 0.65;
          for (const tr of plTracks) {
            if (typeof tr.id === 'number') {
              coOccurringTrackIds.add(tr.id);
              if (isStronglyAligned) {
                trustedSameGenreTrackIds.add(tr.id);
              }
            }
          }
        }
      }
    }
  } catch (_) {}

  // 5. Gather local track candidates across Tiers 1–4
  const candidateRowsById = new Map<number, any>();

  const addRows = (rows: any[]) => {
    for (const r of rows) {
      if (typeof r.id === 'number' && !candidateRowsById.has(r.id)) {
        candidateRowsById.set(r.id, r);
      }
    }
  };

  // Load artist_metadata for all artists in primaryCategories + relatedArtists + seedArtists
  const candidateMetaMap = new Map<string, ParsedArtistMeta>(seedMetaMap);

  const primaryCatArtistNames: string[] = [];
  if (primaryCategories.size > 0) {
    const catList = Array.from(primaryCategories);
    const placeholders = catList.map(() => '?').join(',');
    const metaRows = db.prepare(`
      SELECT artist_name, category, genres, related_artists
      FROM artist_metadata
      WHERE category IN (${placeholders})
    `).all(...catList) as any[];
    for (const r of metaRows) {
      const parsed = parseArtistMetaRow(r);
      if (parsed.artist_name) {
        candidateMetaMap.set(parsed.artist_name, parsed);
        primaryCatArtistNames.push(parsed.artist_name);
      }
    }
  }

  // Also load metadata for related artists so we can verify their categories & CIS status
  const relatedKeys = Array.from(relatedArtistScores.keys()).slice(0, 250);
  if (relatedKeys.length > 0) {
    const relMeta = loadArtistMetaBatch(relatedKeys);
    for (const [k, v] of relMeta.entries()) {
      candidateMetaMap.set(k, v);
    }
  }

  const queryTracksByLowerArtists = (artistNames: string[], maxRows: number) => {
    const unique = Array.from(new Set(artistNames.map((a) => a.toLowerCase().trim()).filter(Boolean)));
    if (unique.length === 0) return;
    const CHUNK_SIZE = 200;
    let remaining = maxRows;
    for (let i = 0; i < unique.length && remaining > 0; i += CHUNK_SIZE) {
      const chunk = unique.slice(i, i + CHUNK_SIZE);
      const placeholders = chunk.map(() => '?').join(',');
      const rows = db.prepare(`
        SELECT id, title, artist, album, duration_ms, cover_url, spotify_id, file_path
        FROM tracks
        WHERE LOWER(artist) IN (${placeholders})
        LIMIT ?
      `).all(...chunk, remaining) as any[];
      addRows(rows);
      remaining -= rows.length;
    }
  };

  // Tier 1 & Tier 2: Seed artists + Related artists from Deezer graph
  queryTracksByLowerArtists([...seedPrimaryKeys, ...relatedKeys], 400);

  // Tier 3: Same primary categories from artist_metadata
  if (primaryCatArtistNames.length > 0) {
    queryTracksByLowerArtists(primaryCatArtistNames, 600);
  }

  // Co-occurring user playlists (catches composite artist names & uncached aligned tracks)
  if (coOccurringTrackIds.size > 0) {
    const ids = Array.from(coOccurringTrackIds).slice(0, 400);
    const CHUNK_SIZE = 200;
    for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
      const chunk = ids.slice(i, i + CHUNK_SIZE);
      const placeholders = chunk.map(() => '?').join(',');
      const rows = db.prepare(`
        SELECT id, title, artist, album, duration_ms, cover_url, spotify_id, file_path
        FROM tracks
        WHERE id IN (${placeholders})
      `).all(...chunk) as any[];
      addRows(rows);
    }
  }

  // Ensure metadata is loaded for any primary artist discovered via co-occurring playlists
  const extraArtistKeys: string[] = [];
  for (const row of candidateRowsById.values()) {
    const p = extractPrimaryArtist(row.artist || '').toLowerCase().trim();
    if (p && !candidateMetaMap.has(p)) extraArtistKeys.push(p);
  }
  if (extraArtistKeys.length > 0) {
    const extraMeta = loadArtistMetaBatch(extraArtistKeys);
    for (const [k, v] of extraMeta.entries()) {
      candidateMetaMap.set(k, v);
    }
  }

  // Tier 4: Adjacent compatible categories (only when primary pool is small)
  const adjacentCatArtistNames: string[] = [];
  if (adjacentCategories.size > 0 && candidateRowsById.size < 80) {
    const adjList = Array.from(adjacentCategories);
    const placeholders = adjList.map(() => '?').join(',');
    const adjMetaRows = db.prepare(`
      SELECT artist_name, category, genres, related_artists
      FROM artist_metadata
      WHERE category IN (${placeholders})
    `).all(...adjList) as any[];
    for (const r of adjMetaRows) {
      const parsed = parseArtistMetaRow(r);
      if (parsed.artist_name) {
        candidateMetaMap.set(parsed.artist_name, parsed);
        adjacentCatArtistNames.push(parsed.artist_name);
      }
    }
    queryTracksByLowerArtists(adjacentCatArtistNames, 250);
  }

  // 6. Score, Filter, and Deduplicate all candidates
  const bestByTrackKey = new Map<string, ScoredCandidate>();

  for (const tr of candidateRowsById.values()) {
    if (!tr || typeof tr.id !== 'number' || tr.id <= 0) continue;
    if (playlistExcludedIds.has(tr.id)) continue;

    // Security & playability: audio file must be inside MUSIC_DIR and exist on disk
    if (!tr.file_path || !isPathInsideMusicDir(tr.file_path) || !fs.existsSync(tr.file_path)) {
      continue;
    }

    if (isTrackBlacklistedForUser(userId, tr.title, tr.artist, tr.spotify_id)) {
      continue;
    }

    const trackKey = normalizeTrackKey(tr.artist || '', tr.title || '');
    if (playlistExcludedKeys.has(trackKey)) continue;

    const primaryArtist = extractPrimaryArtist(tr.artist || '').toLowerCase().trim();
    const meta = candidateMetaMap.get(primaryArtist) || null;
    const candCat = meta?.category || classifyArtistByAnchors(primaryArtist);
    const candIsCis = isCandidateCis(tr.title || '', tr.artist || '', meta);

    // Hard Language / CIS Guard: never serve Russian/CIS tracks to a non-CIS playlist
    if (cisProfile === 'non_cis' && candIsCis) {
      continue;
    }

    const isSeedArtist = seedPrimaryKeySet.has(primaryArtist);
    const relOverlap = relatedArtistScores.get(primaryArtist) || 0;
    const isCoOccurring = coOccurringTrackIds.has(tr.id);
    const isTrustedAligned = trustedSameGenreTrackIds.has(tr.id);

    // Hard Category Guard when playlist has a clear genre profile
    let isAdjacent = false;
    if (primaryCategories.size > 0) {
      if (candCat) {
        if (primaryCategories.has(candCat)) {
          isAdjacent = false;
        } else if (adjacentCategories.has(candCat)) {
          isAdjacent = true;
        } else {
          // Conflicting category (e.g. pop / hiphop_ru / electronic for a strict Rock playlist) -> reject
          continue;
        }
      } else {
        // Unclassified artist: allow ONLY if it is a related artist of a seed, a seed artist itself,
        // or comes from a strongly genre-aligned co-occurring playlist
        if (relOverlap === 0 && !isSeedArtist && !isTrustedAligned) {
          continue;
        }
      }
    }

    // Compute relevance score
    let score = 0;

    if (isAdjacent) {
      score = 40;
      if (relOverlap > 0) score += Math.min(15, relOverlap * 5);
    } else {
      if (relOverlap > 0) {
        score = Math.max(score, 95 + Math.min(30, relOverlap * 10));
      }
      if (isSeedArtist) {
        score = Math.max(score, 85);
      }
      if (candCat && primaryCategories.has(candCat)) {
        score = Math.max(score, 70);
      }
      if (isTrustedAligned && score === 0) {
        score = 65;
      }
    }

    if (score === 0) {
      // Only reachable when primaryCategories is completely empty (brand-new unclassified seed)
      if (isSeedArtist) score = 80;
      else if (relOverlap > 0) score = 75;
      else if (isCoOccurring) score = 60;
      else continue;
    }

    // Fine-grained genre tag overlap bonus
    if (meta && genreTokens.size > 0) {
      let genreMatches = 0;
      for (const g of meta.genres) {
        if (genreTokens.has(g)) genreMatches++;
      }
      score += Math.min(20, genreMatches * 7);
    }

    // Co-occurrence in user's own playlists bonus
    if (isCoOccurring) {
      score += isTrustedAligned ? 18 : 10;
    }

    // Subtle liked-track affinity
    if (likedTrackIds.has(tr.id)) {
      score += 6;
    }

    // Language affinity for CIS playlists
    if (cisProfile === 'cis') {
      score += candIsCis ? 25 : -30;
    }

    const candidate: ScoredCandidate = {
      track: {
        id: tr.id,
        title: tr.title,
        artist: tr.artist,
        album: tr.album || '',
        cover_url: tr.cover_url || '',
        duration_ms: tr.duration_ms || 180000,
        is_local: true,
        spotify_id: tr.spotify_id || undefined
      },
      primaryArtist,
      trackKey,
      baseScore: score,
      isAdjacent
    };

    const existing = bestByTrackKey.get(trackKey);
    if (!existing || candidate.baseScore > existing.baseScore) {
      bestByTrackKey.set(trackKey, candidate);
    }
  }

  const allCandidates = Array.from(bestByTrackKey.values())
    .sort((a, b) => {
      if (a.isAdjacent !== b.isAdjacent) return a.isAdjacent ? 1 : -1;
      return b.baseScore - a.baseScore;
    })
    .slice(0, 220);

  return {
    candidates: allCandidates,
    playlistExcludedIds,
    playlistExcludedKeys,
    cachedAt: Date.now()
  };
}

export async function getRecommendations(
  userId: number,
  optionsOrArtists: RecommendationOptions | string[],
  legacySeedTrackTitle?: string
): Promise<RecommendationTrack[]> {
  const opts: RecommendationOptions = Array.isArray(optionsOrArtists)
    ? { seedArtists: optionsOrArtists, seedTrackTitle: legacySeedTrackTitle }
    : (optionsOrArtists || {});

  const playlistId =
    typeof opts.playlistId === 'number' && Number.isInteger(opts.playlistId) && opts.playlistId > 0
      ? opts.playlistId
      : null;

  const cleanArtists = (opts.seedArtists || [])
    .slice(0, 25)
    .map((a) => String(a || '').trim().slice(0, 100))
    .filter(Boolean);

  const cleanTrackTitle = opts.seedTrackTitle ? String(opts.seedTrackTitle).trim().slice(0, 100) : '';
  const limit = Math.max(1, Math.min(25, Number(opts.limit) || 12));

  const requestExcludedIds = new Set<number>();
  if (Array.isArray(opts.excludeTrackIds)) {
    for (const rawId of opts.excludeTrackIds.slice(0, 300)) {
      const n = Number(rawId);
      if (Number.isInteger(n) && n > 0) requestExcludedIds.add(n);
    }
  }

  // Build stable pool cache key (playlistId takes priority when present so pool is shared across batches)
  const seedKey = playlistId
    ? `pl:${playlistId}`
    : `art:${cleanArtists.map((a) => extractPrimaryArtist(a).toLowerCase()).sort().join('|')}:::${cleanTrackTitle.toLowerCase()}`;
  const cacheKey = `${userId}:::${seedKey}`;

  const now = Date.now();
  let poolEntry = recPoolCache.get(cacheKey);
  if (!poolEntry || (now - poolEntry.cachedAt) >= REC_CACHE_TTL_MS) {
    poolEntry = await buildRecommendationPool(userId, playlistId, cleanArtists, cleanTrackTitle);
    pruneRecCache();
    recPoolCache.set(cacheKey, poolEntry);
  }

  // Combine playlist-level exclusions with per-request queue exclusions
  const excludedIds = new Set<number>(poolEntry.playlistExcludedIds);
  for (const id of requestExcludedIds) excludedIds.add(id);

  // Also resolve normalized keys for explicitly excluded IDs (so remixes/dupes in queue aren't recommended)
  const excludedKeys = new Set<string>(poolEntry.playlistExcludedKeys);
  if (requestExcludedIds.size > 0) {
    const idsArr = Array.from(requestExcludedIds).slice(0, 200);
    const placeholders = idsArr.map(() => '?').join(',');
    try {
      const rows = db.prepare(`SELECT title, artist FROM tracks WHERE id IN (${placeholders})`).all(...idsArr) as any[];
      for (const r of rows) {
        excludedKeys.add(normalizeTrackKey(r.artist || '', r.title || ''));
      }
    } catch (_) {}
  }

  return sampleFromPool(poolEntry.candidates, excludedIds, excludedKeys, limit);
}
