import fs from 'fs';
import { db } from './db';
import { SpotifyTrack, getAccessToken, inspectSpotifyApiFailure } from './spotify';
import { enqueuePlaylistDownload, cancelPlaylistDownloads, isTrackBlacklistedForUser, isPathInsideMusicDir } from './downloader';
import {
  getLastFmApiKey,
  fetchLastFmSimilarTracks,
  fetchLastFmSimilarArtists,
  fetchLastFmArtistTags,
  pruneStaleLastFmCache
} from './lastfm';
import {
  fetchListenBrainzRecommendations,
  fetchListenBrainzTagsForSample
} from './listenbrainz';
import { getListeningStatsResetAt } from './listeningStats';
import {
  recomputeUserTasteRatings,
  computeDynamicNewTrackTarget,
  UserTasteProfile
} from './tasteRating';

export interface CategoryConfig {
  key: string;
  title: string;
  badge: string;
  accentColor: string;
  keywords: string[];
}

export type NoveltyMode = 'familiar' | 'balanced' | 'discovery';

export interface DailyMixPreferences {
  noveltyMode: NoveltyMode;
  familiarCount: number; // 2..12
  sourcePlaylistIds: number[]; // empty = all permanent playlists
  includeLiked: boolean;
}

const DAILY_MIX_PREFS_KEY = 'daily_mix_prefs';

const DEFAULT_DAILY_MIX_PREFS: DailyMixPreferences = {
  noveltyMode: 'balanced',
  familiarCount: 6,
  sourcePlaylistIds: [],
  includeLiked: true
};

export const CATEGORY_DEFINITIONS: Record<string, CategoryConfig> = {
  phonk: {
    key: 'phonk',
    title: 'Фонк и Бразильский Фанк',
    badge: 'PHONK & FUNK',
    accentColor: 'sapphire',
    keywords: [
      'phonk', 'drift phonk', 'brazilian phonk', 'brazilian funk', 'aggressive phonk',
      'chill phonk', 'funk carioca', 'funk mandelao', 'funk brasileiro', 'baile funk',
      'montagem', 'ultrafunk', 'krushclub', 'wave', 'hardwave', 'memphis', 'cowbell',
      'фонк', 'jumpstyle'
    ]
  },
  electronic: {
    key: 'electronic',
    title: 'Электроника и Дэнс',
    badge: 'ELECTRONIC & EDM',
    accentColor: 'blue',
    keywords: [
      'electronic', 'edm', 'house', 'techno', 'trance', 'dubstep',
      'drum and bass', 'dnb', 'jungle', 'synthwave', 'retrowave',
      'hardstyle', 'electro', 'club', 'dance', 'bass', 'breakbeat',
      'future bass', 'garage', 'rave', 'hyperpop', 'melodic dubstep',
      'tech house', 'deep house', 'big room', 'electronica', 'электроника', 'рейв', 'хаус', 'техно'
    ]
  },
  rock: {
    key: 'rock',
    title: 'Рок и Альтернатива',
    badge: 'MODERN ROCK & METAL',
    accentColor: 'red',
    keywords: [
      'alternative metal', 'nu metal', 'metalcore', 'deathcore', 'post-hardcore',
      'post-grunge', 'modern rock', 'electronic rock', 'hard rock', 'heavy metal',
      'alternative rock', 'alt-rock', 'pop punk', 'emo', 'industrial metal',
      'symphonic metal', 'rap metal', 'rap rock', 'grunge', 'punk', 'post-punk',
      'индастриал', 'металкор', 'пост-гранж', 'альтернативный рок', 'альт-метал'
    ]
  },
  classic_rock: {
    key: 'classic_rock',
    title: 'Классический Рок',
    badge: 'CLASSIC ROCK',
    accentColor: 'peach',
    keywords: [
      'classic rock', 'arena rock', 'album rock', 'soft rock', 'glam metal',
      'southern rock', 'heartland rock', 'yacht rock', 'psychedelic rock',
      'progressive rock', 'blues rock', 'folk rock', 'art rock', 'roots rock',
      'rock & roll', 'rockabilly', 'british invasion', 'классический рок', 'русский рок'
    ]
  },
  retro_pop: {
    key: 'retro_pop',
    title: 'Ретро Поп и 80–90е',
    badge: 'RETRO POP 80s–90s',
    accentColor: 'peach',
    keywords: [
      'eurodisco', 'italo-disco', 'eurodance', 'disco', 'new wave', 'new romantic',
      '80s', '90s', 'oldies', 'synthpop', 'synth-pop', 'boy band', 'europop',
      'ретро', 'диско'
    ]
  },
  pop_ru: {
    key: 'pop_ru',
    title: 'Русский Поп и Лирика',
    badge: 'RU POP & LYRICS',
    accentColor: 'pink',
    keywords: [
      'russian pop', 'ukrainian pop', 'estrada', 'русский поп', 'попса',
      'русская поп-музыка', 'российская поп-музыка'
    ]
  },
  hiphop_ru: {
    key: 'hiphop_ru',
    title: 'Русский Рэп и Хип-Хоп',
    badge: 'RU RAP & HIP-HOP',
    accentColor: 'peach',
    keywords: [
      'russian hip hop', 'russian rap', 'russian trap', 'russian drill',
      'russian plugg', 'ukrainian hip hop', 'kazakh hip hop',
      'русский рэп', 'русский хип-хоп', 'русский трэп', 'каспийский'
    ]
  },
  hiphop_intl: {
    key: 'hiphop_intl',
    title: 'Зарубежный Хип-Хоп',
    badge: 'HIP-HOP & TRAP',
    accentColor: 'mauve',
    keywords: [
      'hip hop', 'hip-hop', 'hip-hop/rap', 'rap', 'trap', 'drill', 'grime', 'boom bap',
      'cloud rap', 'rage', 'melodic rap', 'atl hip hop', 'chicago rap',
      'gangsta rap', 'west coast rap', 'east coast hip hop', 'southern hip hop',
      'underground hip hop', 'dirty south', 'рэп', 'хип-хоп', 'трэп'
    ]
  },
  pop: {
    key: 'pop',
    title: 'Современный Поп',
    badge: 'MODERN POP & R&B',
    accentColor: 'pink',
    keywords: [
      'pop', 'dance pop', 'electropop', 'teen pop', 'k-pop',
      'j-pop', 'r&b', 'rnb', 'r&b/soul', 'soul', 'neo soul',
      'funk', 'contemporary r&b', 'art pop', 'latin pop',
      'alt-pop', 'indie pop', 'поп', 'соул'
    ]
  },
  chill: {
    key: 'chill',
    title: 'Инди и Lo-Fi',
    badge: 'INDIE & CHILL',
    accentColor: 'teal',
    keywords: [
      'lo-fi', 'lofi', 'chill', 'ambient', 'acoustic', 'folk',
      'singer-songwriter', 'downtempo', 'trip hop', 'dream pop',
      'bedroom pop', 'neoclassical', 'piano', 'инди', 'чилл'
    ]
  }
};

/**
 * Curated anchor sets to disambiguate Modern Rock vs Classic Rock vs Retro 80s/90s Pop
 * when external APIs return generic tags like "Rock" or "Pop".
 */
const MODERN_ROCK_ANCHORS = new Set<string>([
  'starset', 'skillet', 'bad omens', 'bring me the horizon', 'motionless in white',
  'asking alexandria', 'thousand foot krutch', 'three days grace', 'breaking benjamin',
  'red', 'until i wake', 'the veer union', 'project vela', 'solence', 'caskets',
  'our last night', 'falling in reverse', 'i prevail', 'papa roach', 'shinedown',
  'from ashes to new', 'smash into pieces', 'citizen soldier', 'onlap', 'fame on fire',
  'written by wolves', 'the plot in you', 'the word alive', 'memphis may fire',
  'escape the fate', 'black veil brides', 'we came as romans', 'beartooth',
  'a day to remember', 'architects', 'sleep token', 'spiritbox', 'dayseeker',
  'imminence', 'catch your breath', 'point north', 'rain city drive', 'normandie',
  'hands like houses', '10 years', 'evans blue', 'my darkest days', 'theory of a deadman',
  'seether', 'staind', 'disturbed', 'godsmack', 'five finger death punch',
  'avenged sevenfold', 'bullet for my valentine', 'trivium', 'slipknot', 'korn',
  'system of a down', 'deftones', 'linkin park', 'evanescence', 'halestorm',
  'the pretty reckless', 'amaranthe', 'within temptation', 'nightwish', 'renegade five',
  'silent theory', 'ashes remain', 'manafest', 'dangerkids', 'hollywood undead',
  'cult to follow', 'blacklite district', 'throw the fight', 'villain of the story',
  'like a storm', 'nothing more', 'palisades', 'too close to touch', 'crown the empire',
  'wage war', 'fit for a king', 'ice nine kills', 'pierce the veil', 'sleeping with sirens',
  'all time low', 'fall out boy', 'panic! at the disco', 'my chemical romance',
  'paramore', 'sum 41', 'the offspring', 'rise against', 'billy talent', 'silverstein',
  'underneath', 'blessthefall', 'of mice & men', 'atreyu', 'killswitch engage',
  'parkway drive', 'while she sleeps', 'bury tomorrow', 'polaris', 'currents',
  'erra', 'northlane', 'landmvrks', 'zero 9:36', 'poorstacy',
  'grandson', 'barns courtney', 'royal blood', 'highly suspect', 'cleopatrick',
  'badflower', 'dead poet society', 'yonaka', 'pvris', 'new years day', 'in this moment',
  'lacuna coil', 'epica', 'delain', 'beast in black', 'battle beast', 'sabaton',
  'powerwolf', 'alestorm', 'wind rose', 'daughtry', 'nickelback', 'hinder',
  'default', 'saliva', 'trapt', 'puddle of mudd', 'chevelle', 'flyleaf',
  'sick puppies', 'adelitas way', 'pop evil', 'devour the day', 'saint asonia',
  'starbenders', 'self deception', 'dead by april', 'enmy', 'hollow front',
  'cold kingdom', 'oceans divide', 'bridge to grace', 'limp bizkit'
].map(s => s.toLowerCase().trim()));

const CLASSIC_ROCK_ANCHORS = new Set<string>([
  'scorpions', 'foreigner', 'bon jovi', 'aerosmith', 'bryan adams', 'journey',
  'deep purple', 'the rolling stones', 'the beatles', 'the animals', 'kiss',
  'kansas', 'the police', 'guns n\' roses', 'guns n roses', 'ac/dc', 'queen',
  'def leppard', 'whitesnake', 'van halen', 'toto', 'reo speedwagon', 'europe',
  'rod stewart', 'elton john', 'styx', 'asia', 'pat benatar', 'alice cooper',
  'metallica', 'led zeppelin', 'pink floyd', 'black sabbath', 'iron maiden',
  'judas priest', 'mötley crüe', 'motley crue', 'poison', 'skid row',
  'twisted sister', 'zz top', 'creedence clearwater revival', 'dire straits',
  'eagles', 'fleetwood mac', 'heart', 'boston', 'chicago', 'supertramp',
  'genesis', 'phil collins', 'billy idol', 'billy joel', 'bruce springsteen',
  'tom petty', 'u2', 'r.e.m.', 'oasis', 'blur', 'the verve', 'the cranberries',
  'richard marx', 'bonnie tyler', 'chris rea', 'status quo',
  'rainbow', 'uriah heep', 'nazareth', 'golden earring', 'slade', 'sweet',
  'smokie', 'shocking blue', 'the mamas & the papas', 'steppenwolf', 'the doors',
  'jimi hendrix', 'cream', 'eric clapton', 'santana', 'lynyrd skynyrd',
  'blue öyster cult', 'cheap trick', 'joan jett', 'blondie', 'talking heads',
  'the cure', 'depeche mode', 'tears for fears', 'simple minds', 'inxs',
  'midnight oil', 'men at work', 'crowded house', 'john lennon', 'paul mccartney',
  'george harrison', 'ozzy osbourne', 'dio', 'accept', 'helloween', 'saxon',
  'motorhead', 'motörhead', 'thin lizzy', 'ufo', 'bad company', 'free',
  'grand funk railroad', 'the who', 'the kinks', 'yardbirds',
  'yes', 'emerson, lake & palmer', 'jethro tull', 'king crimson', 'rush',
  'marillion', 'alan parsons project', 'electric light orchestra', 'elo',
  '10cc', 'the moody blues', 'procol harum', 't. rex',
  'david bowie', 'iggy pop', 'lou reed', 'velvet underground', 'ramones',
  'the clash', 'sex pistols', 'sting', 'peter gabriel',
  'mike oldfield', 'gary moore', 'jeff beck', 'rory gallagher', 'stevie ray vaughan',
  'bb king', 'b.b. king', 'johnny cash', 'bob dylan', 'neil young',
  'simon & garfunkel', 'cat stevens', 'don mclean', 'america', 'bread',
  'air supply', 'christopher cross', 'michael bolton', 'meat loaf', 'mr. big',
  'extreme', 'warrant', 'cinderella', 'ratt', 'dokken', 'quiet riot',
  'great white', 'tesla', 'winger', 'firehouse', 'steelheart', 'damn yankees',
  'bad english', 'night ranger', 'survivor', 'loverboy', 'starship',
  'jefferson airplane', 'jefferson starship', 'the doobie brothers',
  'steve miller band', 'bob seger', 'john mellencamp', 'huey lewis & the news',
  'the cars', 'pretenders', 'the bangles', 'the go-go\'s', 'opus', '3 doors down', 'the calling'
].map(s => s.toLowerCase().trim()));

const RETRO_POP_ANCHORS = new Set<string>([
  'bad boys blue', 'modern talking', 'c.c. catch', 'cc catch', 'sandra', 'alphaville',
  'a-ha', 'backstreet boys', '*nsync', 'nsync', 'ace of base', 'abba', 'boney m.', 'boney m',
  'michael jackson', 'madonna', 'whitney houston', 'george michael', 'wham!',
  'pet shop boys', 'eurythmics', 'duran duran', 'culture club', 'rick astley',
  'laura branigan', 'kim wilde', 'kylie minogue', 'dr. alban', 'haddaway', 'snap!',
  '2 unlimited', 'scooter', 'vengaboys', 'aqua', 'spice girls', 'britney spears',
  'cher', 'celine dion', 'mariah carey', 'shania twain', 'savage garden',
  'robbie williams', 'blue', 'westlife', 'five', 'take that', 'la bouche',
  'mr. president', 'corona', 'eiffel 65', 'atb', 'gigi d\'agostino', 'alice deejay',
  'daddy dj', 'o-zone', 'roxette', 'cyndi lauper', 'nena', 'fancy', 'joy', 'silent circle',
  'sabrina', 'savage', 'ken laszlo', 'ottawan', 'erasure', 'camouflage', 'omd',
  'bobby hebb', 'bobby mcferrin', 'bee gees', 'earth, wind & fire', 'kool & the gang',
  'village people', 'donna summer', 'gloria gaynor', 'lipps inc.', 't.a.t.u.', 'mirami',
  'руки вверх', 'ласковый май', 'мираж', 'комбинация', 'дискотека авария'
].map(s => s.toLowerCase().trim()));

interface ArtistMetadataRecord {
  artist_name: string;
  spotify_id: string | null;
  deezer_id: number | null;
  genres: string[];
  category: string | null;
  related_artists: { name: string; deezer_id?: number; cover_url?: string }[];
  cover_url: string | null;
}

interface CandidateTrack extends SpotifyTrack {
  rank?: number;
}

interface ScoredDiscoveryCandidate {
  track: CandidateTrack;
  primaryArtist: string;
  trackKey: string;
  score: number;
  sources: Set<string>;
  seedHits: number;
  categoryVerified: boolean;
}

const generationInProgress = new Map<number, Promise<any[]>>();

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export function hasCyrillic(text: string): boolean {
  return /[а-яёіїєґ]/i.test(text || '');
}

function normalizeArtistNameStrict(name: string): string {
  return (name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-zа-яёіїєґ0-9]/gi, '');
}

function stripLeadingThe(name: string): string {
  return (name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/^the\s+/i, '')
    .replace(/[^a-zа-яёіїєґ0-9]/gi, '');
}

/**
 * Strict artist name matcher: eliminates false prefix matches (e.g., "Alter." -> "Alter Bridge", "AK" -> "Akmal'").
 */
export function isNameMatch(candidateName: string, targetName: string): boolean {
  const normCand = normalizeArtistNameStrict(candidateName);
  const normTarget = normalizeArtistNameStrict(targetName);
  if (!normCand || !normTarget) return false;
  if (normCand === normTarget) return true;

  const noTheCand = stripLeadingThe(candidateName);
  const noTheTarget = stripLeadingThe(targetName);
  if (noTheCand && noTheCand === noTheTarget) return true;

  return false;
}

export function extractPrimaryArtist(artistStr: string): string {
  if (!artistStr) return 'Unknown Artist';
  const cleaned = artistStr
    .replace(/\u00A0/g, ' ')
    .split(/\s*(?:,|feat\.|ft\.|&|;|\/|\bx\b|\bпри уч\.)\s*/i)[0]
    .trim();
  return cleaned || artistStr.trim();
}

export function normalizeTrackKey(artist: string, title: string): string {
  const cleanArtist = normalizeArtistNameStrict(extractPrimaryArtist(artist));
  const cleanTitle = (title || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\(.*?\)|\[.*?\]/g, '')
    .replace(/[^a-zа-яёіїєґ0-9]/gi, '');
  return `${cleanArtist}:::${cleanTitle}`;
}

async function fetchWithTimeout(url: string, options: RequestInit = {}, timeoutMs = 5000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// ----------------- USER PREFERENCES -----------------

function sanitizeDailyMixPreferences(raw: any, userId?: number): DailyMixPreferences {
  const modeRaw = raw?.noveltyMode;
  const noveltyMode: NoveltyMode =
    modeRaw === 'familiar' || modeRaw === 'balanced' || modeRaw === 'discovery'
      ? modeRaw
      : DEFAULT_DAILY_MIX_PREFS.noveltyMode;

  const defaultFamiliarForMode =
    noveltyMode === 'familiar' ? 9 : noveltyMode === 'discovery' ? 3 : 6;

  const famNum = Number(raw?.familiarCount);
  const familiarCount = Number.isFinite(famNum)
    ? Math.max(2, Math.min(12, Math.round(famNum)))
    : defaultFamiliarForMode;

  let sourcePlaylistIds: number[] = [];
  if (Array.isArray(raw?.sourcePlaylistIds)) {
    const unique = new Set<number>();
    for (const id of raw.sourcePlaylistIds) {
      const n = Number(id);
      if (Number.isInteger(n) && n > 0) unique.add(n);
    }
    sourcePlaylistIds = Array.from(unique).slice(0, 100);
  }

  // Filter sourcePlaylistIds to actual non-deleted permanent playlists owned by this user
  if (userId && sourcePlaylistIds.length > 0) {
    try {
      const placeholders = sourcePlaylistIds.map(() => '?').join(',');
      const validRows = db.prepare(`
        SELECT id FROM playlists
        WHERE user_id = ? AND COALESCE(is_daily_mix, 0) = 0 AND deleted_at IS NULL
          AND id IN (${placeholders})
      `).all(userId, ...sourcePlaylistIds) as { id: number }[];
      sourcePlaylistIds = validRows.map(r => r.id);
    } catch (_) {}
  }

  const includeLiked = raw?.includeLiked === undefined ? true : Boolean(raw.includeLiked);

  return {
    noveltyMode,
    familiarCount,
    sourcePlaylistIds,
    includeLiked
  };
}

export function getDailyMixPreferences(userId: number): DailyMixPreferences {
  try {
    const row = db
      .prepare('SELECT value FROM user_settings WHERE user_id = ? AND key = ?')
      .get(userId, DAILY_MIX_PREFS_KEY) as { value?: string } | undefined;
    if (row?.value) {
      return sanitizeDailyMixPreferences(JSON.parse(row.value), userId);
    }
  } catch (_) {}
  return { ...DEFAULT_DAILY_MIX_PREFS };
}

export function updateDailyMixPreferences(
  userId: number,
  patch: Partial<DailyMixPreferences>
): DailyMixPreferences {
  const current = getDailyMixPreferences(userId);
  const mergedInput: Partial<DailyMixPreferences> = {
    ...current,
    ...patch
  };

  // If user switched noveltyMode without explicitly passing familiarCount, sync familiarCount to preset
  if (patch.noveltyMode !== undefined && patch.familiarCount === undefined) {
    mergedInput.familiarCount =
      patch.noveltyMode === 'familiar' ? 9 : patch.noveltyMode === 'discovery' ? 3 : 6;
  }

  const sanitized = sanitizeDailyMixPreferences(mergedInput, userId);

  db.prepare(`
    INSERT INTO user_settings (user_id, key, value, updated_at)
    VALUES (?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(user_id, key) DO UPDATE SET
      value = excluded.value,
      updated_at = CURRENT_TIMESTAMP
  `).run(userId, DAILY_MIX_PREFS_KEY, JSON.stringify(sanitized));

  return sanitized;
}

// ----------------- CLASSIFICATION -----------------

export function classifyArtistByAnchors(artistName: string): string | null {
  const cleanArtist = extractPrimaryArtist(artistName).toLowerCase().trim();
  if (!cleanArtist) return null;
  if (MODERN_ROCK_ANCHORS.has(cleanArtist)) return 'rock';
  if (CLASSIC_ROCK_ANCHORS.has(cleanArtist)) return 'classic_rock';
  if (RETRO_POP_ANCHORS.has(cleanArtist)) return 'retro_pop';
  return null;
}

export function isCisArtist(
  artistName: string,
  sampleTitle?: string,
  genres: string[] = [],
  relatedNames: string[] = []
): boolean {
  if (hasCyrillic(artistName)) return true;
  if (sampleTitle && hasCyrillic(sampleTitle)) return true;
  if (genres.some(g => /russian|ukrainian|kazakh|belarusian/i.test(g))) return true;
  let cyrRel = 0;
  for (const name of relatedNames) {
    if (hasCyrillic(name)) cyrRel++;
    if (cyrRel >= 2) return true;
  }
  return false;
}

function isPhonkTrackHint(title?: string | null): boolean {
  if (!title) return false;
  return /\b(phonk|montagem|ultrafunk|sigilfunk|brazilian\s*funk|krushfunk|automotivo|jumpstyle)\b/i.test(title);
}

/**
 * Classifies a list of genre strings + artist/track context + related_artists graph into a strict category key.
 */
export function classifyGenresToCategory(
  genres: string[],
  artistName: string,
  sampleTitle?: string,
  isRuHint = false,
  relatedNames: string[] = []
): string | null {
  const cleanArtist = extractPrimaryArtist(artistName).toLowerCase().trim();
  const gList = genres.map(g => g.toLowerCase().trim()).filter(Boolean);
  const joined = gList.join(' | ');
  const relLower = relatedNames.map(r => r.toLowerCase().trim()).filter(Boolean);

  const isRu = isRuHint ||
    hasCyrillic(artistName) ||
    hasCyrillic(sampleTitle || '') ||
    joined.includes('russian') ||
    joined.includes('ukrainian') ||
    joined.includes('kazakh') ||
    joined.includes('belarusian');

  // 0. Direct anchor membership
  if (MODERN_ROCK_ANCHORS.has(cleanArtist)) return 'rock';
  if (CLASSIC_ROCK_ANCHORS.has(cleanArtist)) return 'classic_rock';
  if (RETRO_POP_ANCHORS.has(cleanArtist)) return 'retro_pop';

  let modernRockRelCount = 0;
  let classicRockRelCount = 0;
  let retroPopRelCount = 0;
  for (const rName of relLower) {
    if (MODERN_ROCK_ANCHORS.has(rName)) modernRockRelCount++;
    if (CLASSIC_ROCK_ANCHORS.has(rName)) classicRockRelCount++;
    if (RETRO_POP_ANCHORS.has(rName)) retroPopRelCount++;
  }

  const hasRockGenre = gList.some(g => /rock|metal|alternative|grunge|punk/i.test(g));
  const hasPurePopGenre = gList.some(g => /^(pop|dance pop|teen pop|boy band|k-pop|r&b|disco|synthpop|synth-pop|eurodance|eurodisco)$/i.test(g)) && !hasRockGenre;
  const hasPureHipHop = gList.some(g => /^(hip hop|hip-hop|rap|trap|drill)$/i.test(g)) && !hasRockGenre;

  if (!hasPurePopGenre && !hasPureHipHop) {
    if (modernRockRelCount >= 2 && modernRockRelCount >= classicRockRelCount) return 'rock';
    if (classicRockRelCount >= 2 && classicRockRelCount > modernRockRelCount) return 'classic_rock';
  }

  if (retroPopRelCount >= 2 && !hasRockGenre && !hasPureHipHop) {
    return 'retro_pop';
  }

  // 1. Phonk & Brazilian Funk first
  if (
    CATEGORY_DEFINITIONS.phonk.keywords.some(kw => joined.includes(kw)) ||
    isPhonkTrackHint(sampleTitle)
  ) {
    return 'phonk';
  }

  // 2. Classic Rock vs Modern Rock
  const hasClassicRockTag = CATEGORY_DEFINITIONS.classic_rock.keywords.some(kw =>
    gList.some(g => g === kw || g.includes(kw))
  );
  const isNonRockAlternative = gList.some(g =>
    /alternative (folk|r&b|country|hip-hop|rap|pop)/i.test(g)
  );
  const hasModernRockTag = CATEGORY_DEFINITIONS.rock.keywords.some(kw =>
    gList.some(g => g === kw || g.includes(kw))
  ) || (!isNonRockAlternative && gList.some(g => g === 'rock' || g === 'metal' || g === 'alternative'));

  // 3. Hip-Hop / Rap / Trap
  const hiphopKws = [
    'hip hop', 'hip-hop', 'hip-hop/rap', 'rap', 'trap', 'drill', 'grime', 'boom bap',
    'cloud rap', 'rage', 'melodic rap', 'gangsta rap', 'рэп', 'хип-хоп', 'трэп'
  ];
  const hasHipHopGenre = gList.some(g =>
    hiphopKws.some(kw => g === kw || g.split(/[\s/]+/).includes(kw) || g.includes(kw))
  );

  // 4. Electronic / Dance / EDM
  const hasElectronicGenre = CATEGORY_DEFINITIONS.electronic.keywords.some(kw =>
    gList.some(g => g === kw || g.includes(kw))
  );

  // 5. Retro Pop tags
  const hasRetroPopTag = CATEGORY_DEFINITIONS.retro_pop.keywords.some(kw =>
    gList.some(g => g === kw || g.includes(kw))
  );

  // 6. Pop tags
  const hasPopGenre = CATEGORY_DEFINITIONS.pop.keywords.some(kw =>
    gList.some(g => g === kw || g.includes(kw))
  );

  if (hasClassicRockTag && modernRockRelCount === 0) {
    return 'classic_rock';
  }

  if (hasModernRockTag) {
    if (classicRockRelCount >= 1 && modernRockRelCount === 0) return 'classic_rock';
    if (modernRockRelCount >= 1) return 'rock';
    if ((hasHipHopGenre || hasElectronicGenre) && gList[0] !== 'rock' && gList[0] !== 'hard rock' && gList[0] !== 'metal') {
      if (hasHipHopGenre) return isRu ? 'hiphop_ru' : 'hiphop_intl';
      if (hasElectronicGenre) return 'electronic';
    }
    return 'rock';
  }

  // For CIS artists whose primary genre is Pop (e.g. JONY, Akmal', Dabro, МОТ, ANNA ASTI) -> pop_ru instead of hiphop_ru
  if (isRu) {
    const hasRuPopTag = CATEGORY_DEFINITIONS.pop_ru.keywords.some(kw => gList.some(g => g === kw || g.includes(kw)));
    const primaryIsPop = gList[0] === 'pop' || gList[0] === 'russian pop' || gList[0] === 'dance pop';
    if (hasRuPopTag || (primaryIsPop && !gList.some(g => /russian rap|russian hip hop|russian trap|russian drill/i.test(g)))) {
      return 'pop_ru';
    }
  }

  if (hasHipHopGenre) {
    return isRu ? 'hiphop_ru' : 'hiphop_intl';
  }

  if (hasRetroPopTag) {
    return 'retro_pop';
  }

  if (hasElectronicGenre) {
    return 'electronic';
  }

  if (hasPopGenre) {
    if (retroPopRelCount >= 1) return 'retro_pop';
    return isRu ? 'pop_ru' : 'pop';
  }

  if (CATEGORY_DEFINITIONS.chill.keywords.some(kw => gList.some(g => g === kw || g.includes(kw)))) {
    return 'chill';
  }

  return isRu ? 'pop_ru' : 'pop';
}

/**
 * Resolves and caches artist metadata (genres, category, Deezer ID, related artists, cover).
 * Uses strict name matching and enriches missing genres via Last.fm tags when configured.
 */
export async function resolveArtistMetadata(artistName: string, sampleTrackTitle?: string): Promise<ArtistMetadataRecord> {
  const primary = extractPrimaryArtist(artistName);
  const key = primary.toLowerCase();

  try {
    const cached: any = db.prepare('SELECT * FROM artist_metadata WHERE artist_name = ?').get(key);
    if (cached && cached.category && cached.deezer_id) {
      const rels = JSON.parse(cached.related_artists || '[]');
      let cachedGenres: string[] = JSON.parse(cached.genres || '[]');

      // Backfill empty genres via free ListenBrainz tags (and optional Last.fm if configured)
      if (cachedGenres.length === 0) {
        const extraTags = sampleTrackTitle
          ? await fetchListenBrainzTagsForSample(primary, sampleTrackTitle)
          : [];
        const lfmTags = extraTags.length === 0 && getLastFmApiKey()
          ? await fetchLastFmArtistTags(primary)
          : [];
        const merged = extraTags.length > 0 ? extraTags : lfmTags;
        if (merged.length > 0) {
          cachedGenres = merged;
          try {
            db.prepare('UPDATE artist_metadata SET genres = ?, updated_at = CURRENT_TIMESTAMP WHERE artist_name = ?')
              .run(JSON.stringify(cachedGenres), key);
          } catch (_) {}
        }
      }

      if (rels.length > 0) {
        const relNames = rels.map((r: any) => r.name || '');
        const isRu = isCisArtist(primary, sampleTrackTitle, cachedGenres, relNames);
        const freshCategory = classifyGenresToCategory(cachedGenres, primary, sampleTrackTitle, isRu, relNames) || cached.category;
        if (freshCategory !== cached.category) {
          try {
            db.prepare('UPDATE artist_metadata SET category = ?, updated_at = CURRENT_TIMESTAMP WHERE artist_name = ?')
              .run(freshCategory, key);
          } catch (_) {}
        }
        return {
          artist_name: key,
          spotify_id: cached.spotify_id,
          deezer_id: cached.deezer_id,
          genres: cachedGenres,
          category: freshCategory,
          related_artists: rels,
          cover_url: cached.cover_url
        };
      }
    }
  } catch (_) {}

  const genres: string[] = [];
  let spotifyId: string | null = null;
  let deezerId: number | null = null;
  let coverUrl: string | null = null;
  const relatedArtists: { name: string; deezer_id?: number; cover_url?: string }[] = [];

  await delay(50);

  // 1. iTunes search (strict artist match)
  try {
    const itArtistRes = await fetchWithTimeout(
      `https://itunes.apple.com/search?term=${encodeURIComponent(primary)}&entity=musicArtist&limit=5`
    );
    if (itArtistRes.ok) {
      const data: any = await itArtistRes.json();
      for (const item of data.results || []) {
        if (isNameMatch(item.artistName || '', primary)) {
          if (item.primaryGenreName && item.primaryGenreName !== 'Music') {
            const g = String(item.primaryGenreName).toLowerCase();
            if (!genres.includes(g)) genres.push(g);
          }
        }
      }
    }
  } catch (_) {}

  if (genres.length === 0) {
    try {
      const itSongRes = await fetchWithTimeout(
        `https://itunes.apple.com/search?term=${encodeURIComponent(primary)}&entity=song&limit=6`
      );
      if (itSongRes.ok) {
        const data: any = await itSongRes.json();
        for (const item of data.results || []) {
          if (isNameMatch(extractPrimaryArtist(item.artistName || ''), primary)) {
            if (item.primaryGenreName && item.primaryGenreName !== 'Music') {
              const g = String(item.primaryGenreName).toLowerCase();
              if (!genres.includes(g)) genres.push(g);
            }
          }
        }
      }
    } catch (_) {}
  }

  // 2. Deezer search with STRICT exact-name match + nb_fan sorting
  try {
    const dzRes = await fetchWithTimeout(
      `https://api.deezer.com/search/artist?q=${encodeURIComponent(primary)}&limit=10`
    );
    if (dzRes.ok) {
      const dzData: any = await dzRes.json();
      const matching = (dzData.data || []).filter((a: any) => isNameMatch(a.name, primary));
      const candidates = matching.sort((a: any, b: any) => {
        const exactA = String(a.name || '').toLowerCase().trim() === key ? 1 : 0;
        const exactB = String(b.name || '').toLowerCase().trim() === key ? 1 : 0;
        if (exactB !== exactA) return exactB - exactA;
        return (b.nb_fan || 0) - (a.nb_fan || 0);
      });
      const best = candidates[0];
      if (best && best.id) {
        deezerId = Number(best.id);
        coverUrl = best.picture_xl || best.picture_big || best.picture_medium || null;

        await delay(40);
        const relRes = await fetchWithTimeout(
          `https://api.deezer.com/artist/${deezerId}/related?limit=20`
        );
        if (relRes.ok) {
          const relData: any = await relRes.json();
          for (const r of relData.data || []) {
            if (r.name) {
              relatedArtists.push({
                name: r.name,
                deezer_id: r.id,
                cover_url: r.picture_xl || r.picture_big || r.picture_medium
              });
            }
          }
        }
      }
    }
  } catch (_) {}

  // 3. Spotify search (for additional genre precision)
  try {
    const token = await getAccessToken();
    if (token) {
      const spRes = await fetchWithTimeout(
        `https://api.spotify.com/v1/search?type=artist&limit=3&q=${encodeURIComponent(primary)}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (!spRes.ok && spRes.status === 403) {
        await inspectSpotifyApiFailure(spRes);
      }
      if (spRes.ok) {
        const spData: any = await spRes.json();
        const spArtist = (spData.artists?.items || []).find((a: any) => isNameMatch(a.name, primary));
        if (spArtist) {
          spotifyId = spArtist.id || null;
          if (!coverUrl && spArtist.images?.[0]?.url) {
            coverUrl = spArtist.images[0].url;
          }
          for (const g of spArtist.genres || []) {
            const cleanG = g.toLowerCase();
            if (!genres.includes(cleanG)) genres.push(cleanG);
          }
        }
      }
    }
  } catch (_) {}

  // 4. Community tags fallback (free ListenBrainz tags first, optional Last.fm second)
  if (genres.length < 2) {
    if (sampleTrackTitle) {
      const lbTags = await fetchListenBrainzTagsForSample(primary, sampleTrackTitle);
      for (const tag of lbTags) {
        if (!genres.includes(tag)) genres.push(tag);
      }
    }
    if (genres.length < 2 && getLastFmApiKey()) {
      const lfmTags = await fetchLastFmArtistTags(primary);
      for (const tag of lfmTags) {
        if (!genres.includes(tag)) genres.push(tag);
      }
    }
  }

  const relNames = relatedArtists.map(r => r.name);
  const isRu = isCisArtist(primary, sampleTrackTitle, genres, relNames);
  const category = classifyGenresToCategory(genres, primary, sampleTrackTitle, isRu, relNames);

  const record: ArtistMetadataRecord = {
    artist_name: key,
    spotify_id: spotifyId,
    deezer_id: deezerId,
    genres,
    category,
    related_artists: relatedArtists,
    cover_url: coverUrl
  };

  try {
    db.prepare(`
      INSERT INTO artist_metadata (artist_name, spotify_id, deezer_id, genres, category, related_artists, cover_url, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(artist_name) DO UPDATE SET
        spotify_id = COALESCE(excluded.spotify_id, artist_metadata.spotify_id),
        deezer_id = COALESCE(excluded.deezer_id, artist_metadata.deezer_id),
        genres = excluded.genres,
        category = COALESCE(excluded.category, artist_metadata.category),
        related_artists = excluded.related_artists,
        cover_url = COALESCE(excluded.cover_url, artist_metadata.cover_url),
        updated_at = CURRENT_TIMESTAMP
    `).run(
      key,
      spotifyId,
      deezerId,
      JSON.stringify(genres),
      category,
      JSON.stringify(relatedArtists),
      coverUrl
    );
  } catch (_) {}

  return record;
}

// ----------------- TRACK QUALITY & VERSION FILTERING -----------------

const JUNK_VERSION_REGEX = /\b(cover|rock\s*cover|metal\s*cover|acoustic\s*cover|tribute|karaoke|караоке|кавер|remake|instrumental|инструментал|acapella|a\s*cappella|backing\s*track|demo|commentary|interview|skit|voice\s*memo|live\s+(?:at|in|from|on)|unplugged|stripped|acoustic\s*version|mashup|megamix|8d\s*audio|ringtone)\b/i;
const SLOWED_SPED_REGEX = /\b(slowed|sped\s*up|speed\s*up|nightcore|super\s*slowed|ultra\s*slowed|reverb)\b/i;
const HOLIDAY_REGEX = /\b(christmas|xmas|jingle\s*bells|silent\s*night|santa\s*claus|winter\s*wonderland|feliz\s*navidad|новогодн|рождеств)\b/i;

function isJunkTrackVersion(
  title: string,
  album: string | undefined,
  durationMs: number | undefined,
  opts: { allowSlowed: boolean; allowHoliday: boolean; minDurationMs: number; maxDurationMs: number }
): boolean {
  const t = title || '';
  const alb = album || '';

  if (JUNK_VERSION_REGEX.test(t) || JUNK_VERSION_REGEX.test(alb)) {
    return true;
  }
  if (!opts.allowSlowed && (SLOWED_SPED_REGEX.test(t) || SLOWED_SPED_REGEX.test(alb))) {
    return true;
  }
  if (!opts.allowHoliday && (HOLIDAY_REGEX.test(t) || HOLIDAY_REGEX.test(alb))) {
    return true;
  }
  if (typeof durationMs === 'number' && durationMs > 0) {
    if (durationMs < opts.minDurationMs || durationMs > opts.maxDurationMs) {
      return true;
    }
  }
  return false;
}

/**
 * Fetches top tracks for an artist via Deezer API (rank-sorted top 15) and strict iTunes fallback.
 */
async function fetchArtistCandidateTracks(
  artistName: string,
  deezerId?: number | null,
  maxTracks = 15
): Promise<CandidateTrack[]> {
  const results: CandidateTrack[] = [];

  try {
    let resolvedDzId = deezerId;
    if (!resolvedDzId) {
      const sRes = await fetchWithTimeout(
        `https://api.deezer.com/search/artist?q=${encodeURIComponent(artistName)}&limit=8`
      );
      if (sRes.ok) {
        const sData: any = await sRes.json();
        const matching = (sData.data || []).filter((a: any) => isNameMatch(a.name, artistName));
        const best = matching.sort((a: any, b: any) => (b.nb_fan || 0) - (a.nb_fan || 0))[0];
        resolvedDzId = best?.id;
      }
    }

    if (resolvedDzId) {
      const topRes = await fetchWithTimeout(
        `https://api.deezer.com/artist/${resolvedDzId}/top?limit=25`
      );
      if (topRes.ok) {
        const topData: any = await topRes.json();
        const items = (topData.data || [])
          .filter((item: any) => item && item.title)
          .sort((a: any, b: any) => (Number(b.rank) || 0) - (Number(a.rank) || 0))
          .slice(0, maxTracks);

        for (const item of items) {
          results.push({
            id: `dz_${item.id}`,
            title: item.title_short || item.title,
            artist: item.artist?.name || artistName,
            album: item.album?.title || '',
            duration_ms: (item.duration || 180) * 1000,
            cover_url: item.album?.cover_xl || item.album?.cover_big || item.album?.cover_medium || '',
            rank: Number(item.rank) || 0
          });
        }
      }
    }
  } catch (_) {}

  // Strict fallback to iTunes only if Deezer returned < 4 tracks
  if (results.length < 4) {
    try {
      const res = await fetchWithTimeout(
        `https://itunes.apple.com/search?term=${encodeURIComponent(artistName)}&entity=song&limit=20`
      );
      if (res.ok) {
        const data: any = await res.json();
        for (const item of data.results || []) {
          if (!item.trackName || !item.artistName) continue;
          if (!isNameMatch(extractPrimaryArtist(item.artistName), artistName)) continue;
          results.push({
            id: `it_${item.trackId}`,
            title: item.trackName,
            artist: item.artistName,
            album: item.collectionName || '',
            duration_ms: item.trackTimeMillis || 180000,
            cover_url: (item.artworkUrl100 || '').replace('100x100bb', '600x600bb'),
            rank: 0
          });
          if (results.length >= maxTracks) break;
        }
      }
    } catch (_) {}
  }

  return results;
}

/**
 * Fetches Deezer's curated track-level Artist Radio for a seed artist (high relevance, includes rank & metadata).
 */
async function fetchDeezerArtistRadioTracks(deezerId: number, limit = 30): Promise<CandidateTrack[]> {
  if (!deezerId) return [];
  try {
    const res = await fetchWithTimeout(`https://api.deezer.com/artist/${deezerId}/radio?limit=${limit}`);
    if (!res.ok) return [];
    const data: any = await res.json();
    const out: CandidateTrack[] = [];
    for (const item of data.data || []) {
      if (!item?.title || !item?.artist?.name) continue;
      out.push({
        id: `dz_${item.id}`,
        title: item.title_short || item.title,
        artist: item.artist.name,
        album: item.album?.title || '',
        duration_ms: (item.duration || 180) * 1000,
        cover_url: item.album?.cover_xl || item.album?.cover_big || item.album?.cover_medium || '',
        rank: Number(item.rank) || 0
      });
    }
    return out;
  } catch (_) {
    return [];
  }
}

/**
 * Fetches tracks from human-curated Deezer playlists that pair two of the user's top seed artists.
 * 100% free, zero API key, excels at niche vibes (Phonk, 80s Eurodisco, CIS, Alt-Metal).
 */
async function fetchDeezerCoOccurrencePlaylistTracks(
  seedArtistNames: string[],
  clusterArtistKeySet: Set<string>
): Promise<{ track: CandidateTrack; playlistHits: number }[]> {
  if (seedArtistNames.length < 2) return [];

  const pairs: [string, string][] = [
    [seedArtistNames[0], seedArtistNames[1]]
  ];
  if (seedArtistNames.length >= 3) {
    pairs.push([seedArtistNames[0], seedArtistNames[2]]);
  }
  if (seedArtistNames.length >= 4) {
    pairs.push([seedArtistNames[1], seedArtistNames[3]]);
  }

  const playlistIds = new Set<number>();
  await Promise.all(
    pairs.map(async ([a, b]) => {
      try {
        const res = await fetchWithTimeout(
          `https://api.deezer.com/search/playlist?q=${encodeURIComponent(`${a} ${b}`)}&limit=5`
        );
        if (!res.ok) return;
        const data: any = await res.json();
        const eligible = (data.data || [])
          .filter((p: any) => p?.id && Number(p.nb_tracks) >= 10 && Number(p.nb_tracks) <= 160)
          .slice(0, 2);
        for (const p of eligible) {
          playlistIds.add(Number(p.id));
        }
      } catch (_) {}
    })
  );

  const selectedIds = Array.from(playlistIds).slice(0, 4);
  if (selectedIds.length === 0) return [];

  const trackAgg = new Map<string, { track: CandidateTrack; playlistHits: number }>();

  await Promise.all(
    selectedIds.map(async (pid) => {
      try {
        const res = await fetchWithTimeout(`https://api.deezer.com/playlist/${pid}/tracks?limit=50`);
        if (!res.ok) return;
        const data: any = await res.json();
        const items = data.data || [];
        if (items.length < 5) return;

        // Verify the playlist actually contains at least 1 artist from this cluster
        const hasClusterSeed = items.some((it: any) => {
          const pa = extractPrimaryArtist(it?.artist?.name || '').toLowerCase();
          return clusterArtistKeySet.has(pa);
        });
        if (!hasClusterSeed) return;

        const seenInPl = new Set<string>();
        for (const item of items) {
          if (!item?.title || !item?.artist?.name) continue;
          const tKey = normalizeTrackKey(item.artist.name, item.title_short || item.title);
          if (seenInPl.has(tKey)) continue;
          seenInPl.add(tKey);

          const cand: CandidateTrack = {
            id: `dz_${item.id}`,
            title: item.title_short || item.title,
            artist: item.artist.name,
            album: item.album?.title || '',
            duration_ms: (item.duration || 180) * 1000,
            cover_url: item.album?.cover_xl || item.album?.cover_big || item.album?.cover_medium || '',
            rank: Number(item.rank) || 0
          };

          const prev = trackAgg.get(tKey);
          if (prev) {
            prev.playlistHits++;
          } else {
            trackAgg.set(tKey, { track: cand, playlistHits: 1 });
          }
        }
      } catch (_) {}
    })
  );

  return Array.from(trackAgg.values())
    .sort((a, b) => (b.playlistHits * 200000 + (b.track.rank || 0)) - (a.playlistHits * 200000 + (a.track.rank || 0)))
    .slice(0, 45);
}

/**
 * Enriches a Last.fm (artist, title) track suggestion with verified cover, duration & Deezer rank.
 */
async function enrichTrackViaDeezerSearch(artist: string, title: string): Promise<CandidateTrack | null> {
  try {
    const q = `artist:"${artist}" track:"${title}"`;
    const res = await fetchWithTimeout(
      `https://api.deezer.com/search?q=${encodeURIComponent(q)}&limit=3`
    );
    if (res.ok) {
      const data: any = await res.json();
      const targetKey = normalizeTrackKey(artist, title);
      for (const item of data.data || []) {
        if (!item?.title || !item?.artist?.name) continue;
        const itemKey = normalizeTrackKey(item.artist.name, item.title_short || item.title);
        if (itemKey === targetKey || isNameMatch(item.artist.name, artist)) {
          return {
            id: `dz_${item.id}`,
            title: item.title_short || item.title,
            artist: item.artist.name,
            album: item.album?.title || '',
            duration_ms: (item.duration || 180) * 1000,
            cover_url: item.album?.cover_xl || item.album?.cover_big || item.album?.cover_medium || '',
            rank: Number(item.rank) || 0
          };
        }
      }
    }
  } catch (_) {}
  return {
    id: `lfm_${Math.abs(hashCode(normalizeTrackKey(artist, title)))}`,
    title,
    artist,
    album: '',
    duration_ms: 190000,
    cover_url: '',
    rank: 0
  };
}

/**
 * Cleans up orphan tracks on disk & DB that were only in old Daily Mixes
 * and were not liked or added to any permanent playlist.
 */
export function cleanupOrphanDailyMixTracks() {
  try {
    const unlinkedTracks: any[] = db.prepare(`
      SELECT t.id, t.file_path, t.artist, t.title, t.spotify_id
      FROM tracks t
      LEFT JOIN playlist_tracks pt ON pt.track_id = t.id
      LEFT JOIN liked_tracks lt ON lt.track_id = t.id
      WHERE pt.track_id IS NULL
        AND lt.track_id IS NULL
        AND t.created_at < datetime('now', '-24 hours')
        AND NOT EXISTS (
          SELECT 1 FROM listening_logs ll
          WHERE ll.track_id = t.id AND ll.played_at >= datetime('now', '-7 days')
        )
    `).all();

    if (unlinkedTracks.length > 0) {
      const recentHistoryRows: any[] = db.prepare(`
        SELECT track_key, spotify_id FROM daily_mix_history
        WHERE created_at >= datetime('now', '-7 days')
      `).all();

      const recentKeys = new Set<string>();
      const recentSpIds = new Set<string>();
      for (const r of recentHistoryRows) {
        if (r.track_key) recentKeys.add(r.track_key);
        if (r.spotify_id) recentSpIds.add(r.spotify_id);
      }

      const toDelete: any[] = [];
      for (const tr of unlinkedTracks) {
        if (tr.spotify_id && recentSpIds.has(tr.spotify_id)) continue;
        const key = normalizeTrackKey(tr.artist, tr.title);
        if (recentKeys.has(key)) continue;
        toDelete.push(tr);
      }

      if (toDelete.length > 0) {
        const deleteStmt = db.prepare('DELETE FROM tracks WHERE id = ?');
        const deleteTx = db.transaction((items: any[]) => {
          for (const item of items) {
            if (item.file_path && fs.existsSync(item.file_path) && isPathInsideMusicDir(item.file_path)) {
              try {
                fs.unlinkSync(item.file_path);
              } catch (_) {}
            }
            deleteStmt.run(item.id);
          }
        });

        deleteTx(toDelete);
        console.log(`[DailyMix Cleanup] Removed ${toDelete.length} unliked orphan track(s) from old mixes.`);
      }
    }

    try {
      db.prepare("DELETE FROM daily_mix_history WHERE created_at < datetime('now', '-30 days')").run();
    } catch (_) {}
    pruneStaleLastFmCache();
  } catch (err: any) {
    console.warn('[DailyMix Cleanup Warning]:', err.message);
  }
}

function hashCode(str: string): number {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = (hash << 5) - hash + str.charCodeAt(i);
    hash |= 0;
  }
  return hash;
}

function escapeSqlLike(str: string): string {
  return str.replace(/([%_\\])/g, '\\$1');
}

export function findLocalTrackByInfo(title: string, artist: string, spotifyId?: string | null): any {
  try {
    if (spotifyId) {
      const bySp: any = db.prepare('SELECT * FROM tracks WHERE spotify_id = ?').get(spotifyId);
      if (bySp && bySp.file_path && isPathInsideMusicDir(bySp.file_path) && fs.existsSync(bySp.file_path)) return bySp;
    }
    const cleanT = (title || '').toLowerCase().trim();
    const cleanA = extractPrimaryArtist(artist).toLowerCase().trim();
    if (!cleanT) return null;

    let cand: any = null;
    if (cleanA) {
      const escapedA = escapeSqlLike(cleanA);
      cand = db.prepare(`
        SELECT * FROM tracks
        WHERE LOWER(title) = ? AND LOWER(artist) LIKE ? ESCAPE '\\'
        LIMIT 1
      `).get(cleanT, `%${escapedA}%`);
    } else {
      cand = db.prepare(`
        SELECT * FROM tracks
        WHERE LOWER(title) = ?
        LIMIT 1
      `).get(cleanT);
    }

    if (cand && cand.file_path && isPathInsideMusicDir(cand.file_path) && fs.existsSync(cand.file_path)) return cand;
    return null;
  } catch (_) {
    return null;
  }
}

export function getRecentDailyMixHistoryKeys(userId: number, days = 14): Set<string> {
  const set = new Set<string>();
  try {
    const rows = db.prepare(`
      SELECT track_key FROM daily_mix_history
      WHERE user_id = ? AND created_at >= datetime('now', '-' || ? || ' days')
    `).all(userId, days) as { track_key: string }[];
    for (const r of rows) {
      if (r.track_key) set.add(r.track_key);
    }
  } catch (err: any) {
    console.warn('[DailyMix History Error]:', err.message);
  }
  return set;
}

/**
 * Returns ONLY qualified recurrent tracks from previous Daily Mixes (2 to 21 days ago)
 * that the user actually listened to (>= 60% of duration, or >= 90s when duration unknown).
 * Never resurfaces tracks the user ignored or skipped!
 */
export function getRecurrentCandidatesForCategory(
  userId: number,
  categoryKey: string,
  todayDate: string,
  ownedTrackKeys: Set<string>,
  isBlacklisted: (artist: string, title: string, spId?: string) => boolean,
  qualifiedPlayCounts?: Map<string, { qualifiedPlays: number; weightedScore: number }>
): SpotifyTrack[] {
  try {
    const rows = db.prepare(`
      SELECT DISTINCT title, artist, album, duration_ms, cover_url, spotify_id, track_key, recommended_date
      FROM daily_mix_history
      WHERE user_id = ?
        AND category = ?
        AND recommended_date != ?
        AND recommended_date < date(?, '-1 day')
        AND created_at >= datetime('now', '-21 days')
      ORDER BY created_at DESC
      LIMIT 120
    `).all(userId, categoryKey, todayDate, todayDate) as any[];

    let playMap = qualifiedPlayCounts;
    if (!playMap) {
      playMap = loadUserListeningEngagement(userId).trackStats;
    }

    const qualified: { track: SpotifyTrack; score: number }[] = [];
    const seen = new Set<string>();

    for (const r of rows) {
      const key = r.track_key || normalizeTrackKey(r.artist, r.title);
      if (seen.has(key)) continue;
      if (ownedTrackKeys.has(key)) continue;
      if (isBlacklisted(r.artist, r.title, r.spotify_id)) continue;

      const stat = playMap.get(key);
      if (!stat || stat.qualifiedPlays < 1) {
        continue; // STRICT: only return tracks the user genuinely listened through!
      }

      seen.add(key);
      qualified.push({
        track: {
          id: r.spotify_id || `hist_${Math.abs(hashCode(key))}`,
          title: r.title,
          artist: r.artist,
          album: r.album || '',
          duration_ms: r.duration_ms || 180000,
          cover_url: r.cover_url || ''
        },
        score: stat.weightedScore + stat.qualifiedPlays * 2 + Math.random() * 1.5
      });
    }

    qualified.sort((a, b) => b.score - a.score);
    return qualified.map(q => q.track);
  } catch (err: any) {
    console.warn('[DailyMix] getRecurrentCandidates error:', err.message);
    return [];
  }
}

export function recordDailyMixHistory(
  userId: number,
  category: string,
  today: string,
  tracks: { title: string; artist: string; album?: string; duration_ms?: number; cover_url?: string; spotify_id?: string }[]
): void {
  try {
    const stmt = db.prepare(`
      INSERT OR IGNORE INTO daily_mix_history (
        user_id, track_key, title, artist, album, duration_ms, cover_url, spotify_id, category, recommended_date, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    `);
    const insertMany = db.transaction((items: typeof tracks) => {
      for (const t of items) {
        const key = normalizeTrackKey(t.artist, t.title);
        stmt.run(
          userId,
          key,
          t.title,
          t.artist,
          t.album || '',
          t.duration_ms || 180000,
          t.cover_url || '',
          t.spotify_id || null,
          category,
          today
        );
      }
    });
    insertMany(tracks);
  } catch (err: any) {
    console.warn('[DailyMix] Error recording history:', err.message);
  }
}

interface TrackEngagementStat {
  qualifiedPlays: number;
  shortPlays: number;
  weightedScore: number;
}

interface ArtistEngagementStat {
  qualifiedPlays: number;
  shortPlays: number;
  weightedScore: number;
}

/**
 * Computes time-decayed listening engagement from listening_logs (last 90 days).
 * Full listens (>=60% duration or >=120s) boost artist/track scores; short abandons dampen them slightly.
 */
function loadUserListeningEngagement(userId: number): {
  trackStats: Map<string, TrackEngagementStat>;
  artistStats: Map<string, ArtistEngagementStat>;
} {
  const trackStats = new Map<string, TrackEngagementStat>();
  const artistStats = new Map<string, ArtistEngagementStat>();

  try {
    const resetAt = getListeningStatsResetAt();
    const rows = (resetAt
      ? db.prepare(`
          SELECT track_title, track_artist, duration_sec, listened_sec, played_at
          FROM listening_logs
          WHERE user_id = ? AND played_at > ? AND played_at >= datetime('now', '-90 days')
        `).all(userId, resetAt)
      : db.prepare(`
          SELECT track_title, track_artist, duration_sec, listened_sec, played_at
          FROM listening_logs
          WHERE user_id = ? AND played_at >= datetime('now', '-90 days')
        `).all(userId)) as Array<{
      track_title: string;
      track_artist: string;
      duration_sec: number;
      listened_sec: number;
      played_at: string;
    }>;

    const nowMs = Date.now();
    const DAY_MS = 24 * 60 * 60 * 1000;

    for (const r of rows) {
      const tKey = normalizeTrackKey(r.track_artist || '', r.track_title || '');
      const aKey = extractPrimaryArtist(r.track_artist || '').toLowerCase().trim();
      if (!tKey || !aKey) continue;

      const playedMs = Date.parse((r.played_at || '').replace(' ', 'T') + 'Z');
      const ageDays = Number.isFinite(playedMs) ? Math.max(0, (nowMs - playedMs) / DAY_MS) : 30;
      const decay = ageDays <= 7 ? 3.0 : ageDays <= 30 ? 2.0 : 1.0;

      const dur = Number(r.duration_sec) || 0;
      const listened = Number(r.listened_sec) || 0;
      const isQualified = dur > 0
        ? (listened >= dur * 0.60 || listened >= 120)
        : (listened >= 90);
      const isShort = dur > 0
        ? (listened < dur * 0.35 && listened < 45)
        : (listened < 30);

      let ts = trackStats.get(tKey);
      if (!ts) {
        ts = { qualifiedPlays: 0, shortPlays: 0, weightedScore: 0 };
        trackStats.set(tKey, ts);
      }
      let as = artistStats.get(aKey);
      if (!as) {
        as = { qualifiedPlays: 0, shortPlays: 0, weightedScore: 0 };
        artistStats.set(aKey, as);
      }

      if (isQualified) {
        ts.qualifiedPlays++;
        ts.weightedScore += decay;
        as.qualifiedPlays++;
        as.weightedScore += decay;
      } else if (isShort) {
        ts.shortPlays++;
        as.shortPlays++;
      } else {
        // Medium listen (35–60%): small positive credit
        ts.weightedScore += decay * 0.35;
        as.weightedScore += decay * 0.35;
      }
    }
  } catch (err: any) {
    console.warn('[DailyMix] loadUserListeningEngagement warning:', err.message);
  }

  return { trackStats, artistStats };
}

export function getUserTimezone(userId: number): string {
  try {
    const row = db.prepare('SELECT timezone FROM users WHERE id = ?').get(userId) as any;
    if (row && row.timezone) return row.timezone;
  } catch (_) {}
  return process.env.TIMEZONE || 'Europe/Kyiv';
}

export function getLocalTimeParts(timeZone?: string): { dateKey: string; hour: number; minute: number } {
  const tz = timeZone || process.env.TIMEZONE || 'Europe/Kyiv';
  const now = new Date();
  try {
    const dateKey = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(now);
    const hourRaw = parseInt(
      new Intl.DateTimeFormat('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: tz }).format(now),
      10
    );
    const minRaw = parseInt(
      new Intl.DateTimeFormat('en-US', { minute: 'numeric', timeZone: tz }).format(now),
      10
    );
    return {
      dateKey,
      hour: Number.isFinite(hourRaw) ? (hourRaw % 24) : now.getUTCHours(),
      minute: Number.isFinite(minRaw) ? minRaw : now.getUTCMinutes()
    };
  } catch (_) {
    return {
      dateKey: now.toISOString().slice(0, 10),
      hour: now.getUTCHours(),
      minute: now.getUTCMinutes()
    };
  }
}

export function getTodayDateKey(timeZone?: string): string {
  return getLocalTimeParts(timeZone).dateKey;
}

export const MIN_LIBRARY_TRACKS_FOR_DAILY_MIX = 10;

export function countUserLibraryTracks(userId: number): number {
  const row = db.prepare(`
    SELECT COUNT(*) as cnt FROM (
      SELECT t.id FROM tracks t
      JOIN playlist_tracks pt ON pt.track_id = t.id
      JOIN playlists p ON p.id = pt.playlist_id
        AND COALESCE(p.is_daily_mix, 0) = 0
        AND p.deleted_at IS NULL
      WHERE p.user_id = ?
      UNION
      SELECT lt.track_id FROM liked_tracks lt
      JOIN tracks t ON t.id = lt.track_id
      WHERE lt.user_id = ?
    )
  `).get(userId, userId) as { cnt?: number } | undefined;
  return Number(row?.cnt || 0);
}

export async function getOrGenerateDailyMixes(userId: number, forceRefresh = false, timeZone?: string): Promise<any[]> {
  if (countUserLibraryTracks(userId) < MIN_LIBRARY_TRACKS_FOR_DAILY_MIX) {
    return [];
  }

  if (generationInProgress.has(userId)) {
    return await generationInProgress.get(userId)!;
  }

  const resolvedTz = timeZone || getUserTimezone(userId);
  const { dateKey: today, hour: localHour } = getLocalTimeParts(resolvedTz);

  if (!forceRefresh) {
    const existingMixes: any[] = db.prepare(`
      SELECT p.*,
        (SELECT COUNT(*) FROM playlist_tracks pt WHERE pt.playlist_id = p.id) as track_count
      FROM playlists p
      WHERE p.user_id = ? AND p.is_daily_mix = 1 AND p.daily_mix_date = ?
      ORDER BY p.daily_mix_number ASC
    `).all(userId, today);

    if (existingMixes.length > 0) {
      return existingMixes.map(enrichDailyMixRow);
    }

    const sched = db.prepare(`
      SELECT COALESCE(nightly_mix_enabled, 1) as nightly_mix_enabled,
             COALESCE(nightly_mix_hour, 3) as nightly_mix_hour
      FROM users WHERE id = ?
    `).get(userId) as { nightly_mix_enabled: number; nightly_mix_hour: number } | undefined;

    const nightlyEnabled = sched ? Boolean(sched.nightly_mix_enabled) : true;
    const targetHour = Math.max(0, Math.min(23, Number(sched?.nightly_mix_hour ?? 3)));

    if (nightlyEnabled && localHour < targetHour) {
      const previousMixes: any[] = db.prepare(`
        SELECT p.*,
          (SELECT COUNT(*) FROM playlist_tracks pt WHERE pt.playlist_id = p.id) as track_count
        FROM playlists p
        WHERE p.user_id = ? AND p.is_daily_mix = 1
        ORDER BY p.daily_mix_date DESC, p.daily_mix_number ASC
      `).all(userId);

      if (previousMixes.length > 0) {
        const latestDate = previousMixes[0].daily_mix_date;
        const latestMixes = previousMixes.filter(m => m.daily_mix_date === latestDate);
        return latestMixes.map(enrichDailyMixRow);
      }
    }
  }

  if (generationInProgress.has(userId)) {
    return await generationInProgress.get(userId)!;
  }

  const genPromise = generateDailyMixesInternal(userId, today);
  generationInProgress.set(userId, genPromise);
  try {
    return await genPromise;
  } finally {
    generationInProgress.delete(userId);
  }
}

function enrichDailyMixRow(row: any) {
  const cat = CATEGORY_DEFINITIONS[row.daily_mix_category] || {
    key: row.daily_mix_category || 'mix',
    title: row.name,
    badge: 'DAILY MIX',
    accentColor: 'mauve'
  };
  const activeJob = db.prepare(`
    SELECT id, status, total_tracks, downloaded_tracks, current_track
    FROM download_jobs
    WHERE playlist_id = ? AND status IN ('pending', 'downloading')
    ORDER BY created_at DESC LIMIT 1
  `).get(row.id);

  let seedArtists: string[] = [];
  try {
    seedArtists = JSON.parse(row.daily_mix_seed_artists || '[]');
  } catch (_) {}

  const summary: any = db.prepare(`
    SELECT COUNT(pt.track_id) as track_count, MAX(pt.added_at) as max_added_at, MAX(pt.position) as max_position
    FROM playlist_tracks pt
    WHERE pt.playlist_id = ?
  `).get(row.id);

  const version = `v_${row.id}_${summary?.track_count || row.track_count || 0}_${summary?.max_position ?? -1}_${summary?.max_added_at || ''}_${row.name}_${row.cover_url || ''}`;

  return {
    ...row,
    version,
    category_title: cat.title,
    category_badge: cat.badge,
    accent_color: cat.accentColor,
    seed_artists: seedArtists,
    activeJob: activeJob || null
  };
}

// ----------------- PLAYLIST CONTEXT HEURISTICS -----------------

function isRetroPlaylistName(name?: string | null): boolean {
  if (!name) return false;
  return /\b(old|retro|classic|70s|80s|90s|vintage|gold|старые|ретро|классика)\b/i.test(name);
}

function isModernWorkoutPlaylistName(name?: string | null): boolean {
  if (!name) return false;
  return /\b(gym|workout|fitness|sport|rage|hard|зал|тренировка)\b/i.test(name);
}

function isPhonkPlaylistName(name?: string | null): boolean {
  if (!name) return false;
  return /\b(phonk|funk|drift|montagem|brazil|фонк|фанк)\b/i.test(name);
}

function isPopPlaylistName(name?: string | null): boolean {
  if (!name) return false;
  return /\b(pop|поп)\b/i.test(name);
}

function isRockPlaylistName(name?: string | null): boolean {
  if (!name) return false;
  return /\b(rock|metal|рок|метал)\b/i.test(name);
}

function isRapPlaylistName(name?: string | null): boolean {
  if (!name) return false;
  return /\b(rap|hip[\s-]*hop|trap|рэп|хип[\s-]*хоп)\b/i.test(name);
}

/**
 * Weighted sampling without replacement: prioritizes high-score items while preserving day-to-day variety.
 */
function weightedSample<T>(items: T[], getWeight: (item: T) => number, count: number): T[] {
  const pool = items.map(item => ({ item, weight: Math.max(0.05, getWeight(item)) }));
  const chosen: T[] = [];
  while (chosen.length < count && pool.length > 0) {
    const total = pool.reduce((acc, p) => acc + p.weight, 0);
    let r = Math.random() * total;
    let idx = 0;
    for (let i = 0; i < pool.length; i++) {
      r -= pool[i].weight;
      if (r <= 0) {
        idx = i;
        break;
      }
    }
    chosen.push(pool[idx].item);
    pool.splice(idx, 1);
  }
  return chosen;
}

// ----------------- CORE GENERATION ENGINE -----------------

async function generateDailyMixesInternal(userId: number, today: string): Promise<any[]> {
  if (countUserLibraryTracks(userId) < MIN_LIBRARY_TRACKS_FOR_DAILY_MIX) {
    return [];
  }

  const prefs = getDailyMixPreferences(userId);
  const { trackStats, artistStats } = loadUserListeningEngagement(userId);

  // Load liked track IDs
  const likedTrackIds = new Set<number>();
  try {
    const likedRows = db.prepare('SELECT track_id FROM liked_tracks WHERE user_id = ?').all(userId) as { track_id: number }[];
    for (const r of likedRows) likedTrackIds.add(r.track_id);
  } catch (_) {}

  // 1. Gather user tracks respecting sourcePlaylistIds & includeLiked
  const queryAllUserTracks = (): any[] => db.prepare(`
    SELECT DISTINCT
      t.id, t.title, t.artist, t.album, t.duration_ms, t.cover_url, t.spotify_id,
      p.id as source_playlist_id,
      p.name as source_playlist_name
    FROM tracks t
    LEFT JOIN playlist_tracks pt ON pt.track_id = t.id
    LEFT JOIN playlists p ON p.id = pt.playlist_id AND COALESCE(p.is_daily_mix, 0) = 0 AND p.deleted_at IS NULL
    LEFT JOIN liked_tracks lt ON lt.track_id = t.id AND lt.user_id = ?
    WHERE p.user_id = ? OR lt.user_id = ?
  `).all(userId, userId, userId);

  let userTracks: any[] = [];
  if (prefs.sourcePlaylistIds.length > 0 || !prefs.includeLiked) {
    const parts: any[] = [];
    if (prefs.sourcePlaylistIds.length > 0) {
      const placeholders = prefs.sourcePlaylistIds.map(() => '?').join(',');
      const plRows = db.prepare(`
        SELECT DISTINCT
          t.id, t.title, t.artist, t.album, t.duration_ms, t.cover_url, t.spotify_id,
          p.id as source_playlist_id,
          p.name as source_playlist_name
        FROM tracks t
        JOIN playlist_tracks pt ON pt.track_id = t.id
        JOIN playlists p ON p.id = pt.playlist_id
        WHERE p.user_id = ? AND COALESCE(p.is_daily_mix, 0) = 0 AND p.deleted_at IS NULL
          AND p.id IN (${placeholders})
      `).all(userId, ...prefs.sourcePlaylistIds);
      parts.push(...plRows);
    } else {
      // All permanent playlists (without liked)
      const plRows = db.prepare(`
        SELECT DISTINCT
          t.id, t.title, t.artist, t.album, t.duration_ms, t.cover_url, t.spotify_id,
          p.id as source_playlist_id,
          p.name as source_playlist_name
        FROM tracks t
        JOIN playlist_tracks pt ON pt.track_id = t.id
        JOIN playlists p ON p.id = pt.playlist_id
        WHERE p.user_id = ? AND COALESCE(p.is_daily_mix, 0) = 0 AND p.deleted_at IS NULL
      `).all(userId);
      parts.push(...plRows);
    }

    if (prefs.includeLiked) {
      const likedRows = db.prepare(`
        SELECT DISTINCT
          t.id, t.title, t.artist, t.album, t.duration_ms, t.cover_url, t.spotify_id,
          NULL as source_playlist_id,
          NULL as source_playlist_name
        FROM tracks t
        JOIN liked_tracks lt ON lt.track_id = t.id
        WHERE lt.user_id = ?
      `).all(userId);
      parts.push(...likedRows);
    }

    userTracks = parts;
    if (userTracks.length === 0) {
      userTracks = queryAllUserTracks();
    }
  } else {
    userTracks = queryAllUserTracks();
  }

  if (userTracks.length === 0) {
    return [];
  }

  // Always exclude ALL tracks owned across the user's entire library from "new" discoveries
  const allLibraryTracks = prefs.sourcePlaylistIds.length > 0 || !prefs.includeLiked
    ? queryAllUserTracks()
    : userTracks;

  const isBlacklisted = (artist: string, title: string, spId?: string) => {
    return isTrackBlacklistedForUser(userId, title, artist, spId);
  };

  const ownedTrackKeys = new Set<string>();
  const ownedSpotifyIds = new Set<string>();
  const ownedTitleToArtists = new Map<string, Set<string>>();
  for (const ut of allLibraryTracks) {
    ownedTrackKeys.add(normalizeTrackKey(ut.artist, ut.title));
    if (ut.spotify_id) ownedSpotifyIds.add(ut.spotify_id);
    const cleanT = (ut.title || '').toLowerCase().replace(/\s*[\(\[].*?[\)\]]/g, '').trim();
    if (cleanT.length >= 4) {
      if (!ownedTitleToArtists.has(cleanT)) ownedTitleToArtists.set(cleanT, new Set());
      ownedTitleToArtists.get(cleanT)!.add(extractPrimaryArtist(ut.artist).toLowerCase());
    }
  }

  // 2. Build artist profiles weighted by listening_logs + liked_tracks + library presence
  const artistMap = new Map<string, {
    displayName: string;
    count: number;
    likedCount: number;
    engagementScore: number;
    sampleTitle: string;
    tracks: (any & { engagementScore: number })[];
    playlistIds: Set<number>;
    playlistNames: Set<string>;
  }>();

  for (const ut of userTracks) {
    if (isBlacklisted(ut.artist, ut.title, ut.spotify_id)) continue;
    const primary = extractPrimaryArtist(ut.artist);
    const key = primary.toLowerCase();
    const tKey = normalizeTrackKey(ut.artist, ut.title);
    const isLiked = likedTrackIds.has(ut.id);
    const tStat = trackStats.get(tKey);

    const trackEngagement = Math.max(
      0.3,
      1.0 +
        (isLiked ? 4.5 : 0) +
        Math.min(18, (tStat?.weightedScore || 0) * 1.6) -
        Math.min(2.5, (tStat?.shortPlays || 0) * 0.6)
    );

    if (!artistMap.has(key)) {
      artistMap.set(key, {
        displayName: primary,
        count: 0,
        likedCount: 0,
        engagementScore: 0,
        sampleTitle: ut.title,
        tracks: [],
        playlistIds: new Set(),
        playlistNames: new Set()
      });
    }

    const entry = artistMap.get(key)!;
    if (!entry.tracks.some(t => t.id === ut.id)) {
      entry.tracks.push({ ...ut, engagementScore: trackEngagement });
      entry.count++;
      if (isLiked) entry.likedCount++;
    }
    if (ut.source_playlist_id) entry.playlistIds.add(ut.source_playlist_id);
    if (ut.source_playlist_name) entry.playlistNames.add(ut.source_playlist_name);
  }

  for (const [key, info] of artistMap.entries()) {
    const aStat = artistStats.get(key);
    info.engagementScore = Math.max(
      0.5,
      Math.sqrt(info.count) * 2.2 +
        info.likedCount * 3.5 +
        Math.min(45, (aStat?.weightedScore || 0) * 1.4) -
        Math.min(6, (aStat?.shortPlays || 0) * 0.4)
    );
    // Keep highest-engaged track title as sampleTitle for better genre/language hints
    info.tracks.sort((a, b) => b.engagementScore - a.engagementScore);
    if (info.tracks[0]?.title) {
      info.sampleTitle = info.tracks[0].title;
    }
  }

  // Sort artists by engagementScore descending (top 85)
  const sortedArtists = Array.from(artistMap.entries())
    .sort((a, b) => b[1].engagementScore - a[1].engagementScore)
    .slice(0, 85);

  // Resolve artist metadata in batches of 4
  const metadataByArtist = new Map<string, ArtistMetadataRecord>();
  const batchSize = 4;
  for (let i = 0; i < sortedArtists.length; i += batchSize) {
    const batch = sortedArtists.slice(i, i + batchSize);
    const resolved = await Promise.all(
      batch.map(([_, info]) => resolveArtistMetadata(info.displayName, info.sampleTitle))
    );
    for (const meta of resolved) {
      metadataByArtist.set(meta.artist_name, meta);
    }
    if (i + batchSize < sortedArtists.length) {
      await delay(80);
    }
  }

  // 3. Smart Vibe & Playlist-Context Clustering
  type ClusterArtist = {
    key: string;
    displayName: string;
    count: number;
    likedCount: number;
    engagementScore: number;
    playlistIds: Set<number>;
    playlistNames: Set<string>;
    meta: ArtistMetadataRecord;
    graphDegree?: number;
  };

  const rawClusters = new Map<string, {
    artists: ClusterArtist[];
    userTracks: (any & { engagementScore: number })[];
  }>();
  const artistCategoryOverrides = new Map<string, string>();

  const ensureCluster = (catKey: string) => {
    if (!rawClusters.has(catKey)) {
      rawClusters.set(catKey, { artists: [], userTracks: [] });
    }
    return rawClusters.get(catKey)!;
  };

  for (const [artistKey, info] of sortedArtists) {
    const meta = metadataByArtist.get(artistKey);
    let cat = meta?.category || null;

    if (!cat) {
      const isRu = isCisArtist(info.displayName, info.sampleTitle);
      cat = isRu ? 'pop_ru' : 'pop';
    }

    const pNames = Array.from(info.playlistNames);
    const inRetroPlaylist = pNames.some(isRetroPlaylistName);
    const inModernWorkoutPlaylist = pNames.some(isModernWorkoutPlaylistName);
    const inPhonkPlaylist = pNames.some(isPhonkPlaylistName);
    const inRockPlaylist = pNames.some(isRockPlaylistName);
    const inPopPlaylist = pNames.some(isPopPlaylistName);
    const inRapPlaylist = pNames.some(isRapPlaylistName);

    const hasPhonkTracks = info.tracks.some(t => isPhonkTrackHint(t.title));

    // Context overrides from user's own playlists (smart vibe separation!)
    if ((inPhonkPlaylist || hasPhonkTracks) && (cat === 'electronic' || cat === 'pop' || cat === 'hiphop_intl')) {
      cat = 'phonk';
    } else if (cat === 'rock' && inRetroPlaylist && !inModernWorkoutPlaylist && !inRockPlaylist) {
      const relLower = (meta?.related_artists || []).map(r => r.name.toLowerCase().trim());
      const modernOverlap = relLower.filter(r => MODERN_ROCK_ANCHORS.has(r)).length;
      if (!MODERN_ROCK_ANCHORS.has(artistKey) && modernOverlap < 2) {
        cat = 'classic_rock';
      }
    } else if (cat === 'classic_rock' && inModernWorkoutPlaylist && !inRetroPlaylist) {
      if (!CLASSIC_ROCK_ANCHORS.has(artistKey)) {
        cat = 'rock';
      }
    } else if (cat === 'pop' && inRetroPlaylist && !inPopPlaylist) {
      cat = 'retro_pop';
    } else if (cat === 'hiphop_ru' && inPopPlaylist && !inRapPlaylist) {
      cat = 'pop_ru';
    }

    artistCategoryOverrides.set(artistKey, cat);

    const cluster = ensureCluster(cat);
    cluster.artists.push({
      key: artistKey,
      displayName: info.displayName,
      count: info.count,
      likedCount: info.likedCount,
      engagementScore: info.engagementScore,
      playlistIds: info.playlistIds,
      playlistNames: info.playlistNames,
      meta: meta || {
        artist_name: artistKey,
        spotify_id: null,
        deezer_id: null,
        genres: [],
        category: cat,
        related_artists: [],
        cover_url: null
      }
    });

    for (const t of info.tracks) {
      if (!cluster.userTracks.some(existing => existing.id === t.id)) {
        cluster.userTracks.push(t);
      }
    }
  }

  // Recompute fresh persistent genre/subgenre/artist taste ratings using newly resolved metadata + context overrides
  const tasteProfile: UserTasteProfile = recomputeUserTasteRatings(userId, artistCategoryOverrides);

  // Enrich cluster artist & familiar track weights with persistent artist taste ratings
  for (const cluster of rawClusters.values()) {
    for (const a of cluster.artists) {
      const aRating = tasteProfile.artists.get(a.key);
      if (aRating) {
        const ratingBoost = aRating.rating > 0
          ? Math.min(35, aRating.rating * 0.45) + (aRating.isTopPlayed ? 6 : 0)
          : 0;
        const ratingPenalty = aRating.penaltyScore > 0
          ? Math.min(8, aRating.penaltyScore * 0.5)
          : 0;
        a.engagementScore = Math.max(0.5, a.engagementScore + ratingBoost - ratingPenalty);
      }
    }
    for (const ut of cluster.userTracks) {
      const pa = extractPrimaryArtist(ut.artist).toLowerCase();
      const aRating = tasteProfile.artists.get(pa);
      if (aRating && aRating.rating > 0) {
        ut.engagementScore = (ut.engagementScore || 1) + Math.min(12, aRating.rating * 0.2) + (aRating.isTopPlayed ? 2.5 : 0);
      }
    }
  }

  // 4. Graph + Playlist Co-occurrence Outlier Pruning
  for (const [catKey, cluster] of rawClusters.entries()) {
    if (cluster.artists.length < 4) continue;

    const relSets = new Map<string, Set<string>>();
    for (const a of cluster.artists) {
      const s = new Set<string>();
      for (const r of a.meta.related_artists || []) {
        if (r.name) s.add(r.name.toLowerCase().trim());
      }
      relSets.set(a.key, s);
    }

    let connectedArtistsCount = 0;
    for (const a of cluster.artists) {
      const aRels = relSets.get(a.key)!;
      let degree = 0;
      for (const b of cluster.artists) {
        if (a.key === b.key) continue;
        const bRels = relSets.get(b.key)!;
        const directLink = aRels.has(b.key) || bRels.has(a.key);
        let sharedNeighbor = false;
        if (!directLink) {
          for (const nr of aRels) {
            if (bRels.has(nr)) {
              sharedNeighbor = true;
              break;
            }
          }
        }
        // Also count playlist co-occurrence inside dedicated single-vibe playlists
        let sharedPlaylist = false;
        for (const pid of a.playlistIds) {
          if (b.playlistIds.has(pid)) {
            sharedPlaylist = true;
            break;
          }
        }
        if (directLink || sharedNeighbor || sharedPlaylist) {
          degree++;
        }
      }
      a.graphDegree = degree;
      if (degree >= 1) connectedArtistsCount++;
    }

    if (connectedArtistsCount >= 3) {
      const isAnchorForCat = (artistKey: string): boolean => {
        if (catKey === 'rock') return MODERN_ROCK_ANCHORS.has(artistKey);
        if (catKey === 'classic_rock') return CLASSIC_ROCK_ANCHORS.has(artistKey);
        if (catKey === 'retro_pop') return RETRO_POP_ANCHORS.has(artistKey);
        return false;
      };

      const filteredArtists = cluster.artists.filter(
        a => (a.graphDegree || 0) >= 1 || isAnchorForCat(a.key) || a.engagementScore >= 12
      );

      if (filteredArtists.length >= 3) {
        const allowedKeys = new Set(filteredArtists.map(a => a.key));
        cluster.artists = filteredArtists;
        cluster.userTracks = cluster.userTracks.filter(t =>
          allowedKeys.has(extractPrimaryArtist(t.artist).toLowerCase())
        );
      }
    }
  }

  // Only keep clusters with >= 3 distinct user artists and >= 3 tracks (eliminates 1-artist fallback garbage mixes!)
  const scoreCluster = (catKey: string, c: { artists: ClusterArtist[]; userTracks: any[] }) => {
    const clusterEng = c.artists.reduce((acc, a) => acc + a.engagementScore, 0);
    const catRating = tasteProfile.categories.get(catKey)?.rating || 0;
    return clusterEng + catRating * 1.4;
  };

  let validClusters = Array.from(rawClusters.entries())
    .filter(([_, c]) => c.artists.length >= 3 && c.userTracks.length >= 3)
    .sort((a, b) => scoreCluster(b[0], b[1]) - scoreCluster(a[0], a[1]))
    .slice(0, 6);

  // Relax threshold ONLY for very small user libraries that have no cluster with >= 3 artists
  if (validClusters.length === 0) {
    validClusters = Array.from(rawClusters.entries())
      .filter(([_, c]) => c.userTracks.length >= 2)
      .sort((a, b) => scoreCluster(b[0], b[1]) - scoreCluster(a[0], a[1]))
      .slice(0, 3);
  }
  if (validClusters.length === 0 && rawClusters.size > 0) {
    validClusters = [Array.from(rawClusters.entries())[0]];
  }

  const recentHistoryKeys = getRecentDailyMixHistoryKeys(userId, 14);
  const lastFmEnabled = Boolean(getLastFmApiKey());

  const preparedMixes: Array<{
    catKey: string;
    mixNumber: number;
    mixName: string;
    mixDesc: string;
    mixCover: string;
    seedNames: string[];
    finalMixItems: { type: 'familiar' | 'recurrent' | 'new'; track: any; position: number }[];
    reserveTracks: SpotifyTrack[];
    discoveryTracksToRecord: any[];
  }> = [];

  for (let idx = 0; idx < validClusters.length; idx++) {
    const [catKey, cluster] = validClusters[idx];
    const mixNumber = idx + 1;
    const catDef = CATEGORY_DEFINITIONS[catKey] || {
      key: catKey,
      title: 'Разное',
      badge: 'DAILY MIX',
      accentColor: 'mauve',
      keywords: []
    };

    const isCisCluster = catKey === 'hiphop_ru' || catKey === 'pop_ru';
    const clusterSlowedRatio = cluster.userTracks.length > 0
      ? cluster.userTracks.filter(t => SLOWED_SPED_REGEX.test(t.title || '')).length / cluster.userTracks.length
      : 0;
    const clusterHasHoliday = cluster.userTracks.some(t => HOLIDAY_REGEX.test(t.title || ''));

    const versionFilterOpts = {
      allowSlowed: catKey === 'phonk' || clusterSlowedRatio >= 0.25,
      allowHoliday: clusterHasHoliday,
      minDurationMs: catKey === 'phonk' ? 55_000 : 75_000,
      maxDurationMs: catKey === 'classic_rock' ? 570_000 : 480_000
    };

    // Rank cluster artists by engagementScore + graph connectivity
    const rankedClusterArtists = [...cluster.artists].sort((a, b) => {
      const scoreA = a.engagementScore * 1.8 + (a.graphDegree || 0) * 1.2;
      const scoreB = b.engagementScore * 1.8 + (b.graphDegree || 0) * 1.2;
      return scoreB - scoreA;
    });

    const coreArtistKeys = new Set(rankedClusterArtists.map(a => a.key));
    const clusterGenreTokens = new Set<string>();
    for (const ca of rankedClusterArtists.slice(0, 15)) {
      for (const g of ca.meta.genres || []) {
        if (g.length >= 2) clusterGenreTokens.add(g);
      }
    }

    // 1. Familiar tracks from user's library (respects user's noveltyMode / familiarCount preference!)
    const targetFamiliarCount = Math.min(
      prefs.familiarCount,
      Math.max(2, Math.min(cluster.userTracks.length, prefs.familiarCount))
    );

    const eligibleUserTracks = cluster.userTracks.filter(ut =>
      coreArtistKeys.has(extractPrimaryArtist(ut.artist).toLowerCase())
    );
    const weightedFamiliarPick = weightedSample(
      eligibleUserTracks,
      (ut) => Math.pow(ut.engagementScore || 1, 1.25),
      Math.min(eligibleUserTracks.length, targetFamiliarCount * 3)
    );

    const familiarTracks: any[] = [];
    const familiarArtistsUsed = new Set<string>();
    for (const ut of weightedFamiliarPick) {
      if (familiarTracks.length >= targetFamiliarCount) break;
      const pa = extractPrimaryArtist(ut.artist).toLowerCase();
      if (!familiarArtistsUsed.has(pa)) {
        familiarTracks.push(ut);
        familiarArtistsUsed.add(pa);
      }
    }
    for (const ut of weightedFamiliarPick) {
      if (familiarTracks.length >= targetFamiliarCount) break;
      if (!familiarTracks.some(f => f.id === ut.id)) {
        familiarTracks.push(ut);
      }
    }

    // 2. Qualified Recurrent tracks (ONLY songs the user actually listened through >= 60% in prior mixes!)
    const maxRecurrentCount = Math.min(6, Math.max(3, Math.round((25 - familiarTracks.length) * 0.25)));
    const recurrentPool = getRecurrentCandidatesForCategory(
      userId,
      catKey,
      today,
      ownedTrackKeys,
      isBlacklisted,
      trackStats
    );

    const recurrentTracks: SpotifyTrack[] = [];
    const recurrentArtistsUsed = new Set<string>();
    for (const rec of recurrentPool) {
      if (recurrentTracks.length >= maxRecurrentCount) break;
      const pa = extractPrimaryArtist(rec.artist).toLowerCase();
      if (recurrentArtistsUsed.has(pa)) continue;
      if (isJunkTrackVersion(rec.title, rec.album, rec.duration_ms, versionFilterOpts)) continue;
      recurrentTracks.push(rec);
      recurrentArtistsUsed.add(pa);
    }

    // 3. Dynamic fresh discovery quota driven by Genre Rating + Genre Plays + Total Plays
    const catRatingEntry = tasteProfile.categories.get(catKey);
    const dynamicQuota = computeDynamicNewTrackTarget({
      noveltyMode: prefs.noveltyMode,
      familiarCount: familiarTracks.length,
      recurrentCount: recurrentTracks.length,
      genreRating: catRatingEntry?.rating || 0,
      maxUserGenreRating: tasteProfile.maxCategoryRating,
      genreQualifiedPlays: catRatingEntry?.qualifiedPlays || 0,
      totalQualifiedPlays: tasteProfile.totalQualifiedPlays
    });
    const TARGET_FRESH_COUNT = dynamicQuota.targetFreshCount;
    const TARGET_MIX_SIZE = dynamicQuota.targetMixSize;

    console.log(
      `[DailyMix] User ${userId} Mix #${mixNumber} (${catKey}): rating=${dynamicQuota.genreRating}, ` +
      `genrePlays=${dynamicQuota.genreQualifiedPlays}, totalPlays=${dynamicQuota.totalQualifiedPlays} -> ` +
      `fresh=${TARGET_FRESH_COUNT} (base=${dynamicQuota.baseNew}+aff=${dynamicQuota.genreAffinityBonus}+gPlay=${dynamicQuota.genrePlayBonus}+tPlay=${dynamicQuota.globalPlayBonus}), ` +
      `familiar=${familiarTracks.length}, recurrent=${recurrentTracks.length}, total=${TARGET_MIX_SIZE}`
    );

    // Track exclusions for fresh discovery candidates
    const excludedKeys = new Set<string>(ownedTrackKeys);
    for (const ft of familiarTracks) excludedKeys.add(normalizeTrackKey(ft.artist, ft.title));
    for (const rt of recurrentTracks) excludedKeys.add(normalizeTrackKey(rt.artist, rt.title));

    const isEligibleFreshCandidate = (cand: CandidateTrack): boolean => {
      if (!cand.title || !cand.artist) return false;
      const pa = extractPrimaryArtist(cand.artist).toLowerCase();

      if (isJunkTrackVersion(cand.title, cand.album, cand.duration_ms, versionFilterOpts)) {
        return false;
      }

      // Reject remake/cover of a song title already owned by a different artist
      const cleanCandTitle = (cand.title || '').toLowerCase().replace(/\s*[\(\[].*?[\)\]]/g, '').trim();
      if (cleanCandTitle.length >= 4 && ownedTitleToArtists.has(cleanCandTitle)) {
        const owners = ownedTitleToArtists.get(cleanCandTitle)!;
        if (!owners.has(pa)) return false;
      }

      // Known rock cover-band pop rework guard
      if (catKey === 'rock' || catKey === 'classic_rock') {
        if (/^(no resolve|fame on fire|our last night|leo moracchioli|punk goes pop|goblins from mars)$/i.test(pa)) {
          if (/set fire to the rain|easy on me|someone you loved|stay|counting stars|hello|rolling in the deep|shape of you|bad guy|blank space|drivers license|industry baby|as it was|anti-hero|flowers|unstoppable|surface pressure/i.test(cleanCandTitle)) {
            return false;
          }
        }
      }

      // Anchor separation guards
      if (catKey === 'rock' && (CLASSIC_ROCK_ANCHORS.has(pa) || RETRO_POP_ANCHORS.has(pa))) return false;
      if (catKey === 'classic_rock' && (MODERN_ROCK_ANCHORS.has(pa) || RETRO_POP_ANCHORS.has(pa))) return false;
      if (catKey === 'pop' && (RETRO_POP_ANCHORS.has(pa) || CLASSIC_ROCK_ANCHORS.has(pa))) return false;
      if (catKey === 'retro_pop' && MODERN_ROCK_ANCHORS.has(pa)) return false;

      // Language / CIS guard
      const candHasCyr = hasCyrillic(cand.artist) || hasCyrillic(cand.title);
      if (!isCisCluster && candHasCyr) return false;
      if (isCisCluster && !candHasCyr) {
        // Allow Latin-named CIS artists only if they are already classified as CIS in metadata
        const cachedMeta = metadataByArtist.get(pa);
        if (cachedMeta && cachedMeta.category !== 'hiphop_ru' && cachedMeta.category !== 'pop_ru') {
          return false;
        }
      }

      // Reject obvious cross-genre collabs in rock
      if (catKey === 'rock' || catKey === 'classic_rock') {
        if (/pitbull|flo rida|cardi b|nicki minaj|drake|travis scott|kanye|gucci mane|backstreet boys|\*nsync|westlife|spice girls/i.test(pa)) {
          return false;
        }
      }

      const tKey = normalizeTrackKey(cand.artist, cand.title);
      if (excludedKeys.has(tKey)) return false;
      if (recentHistoryKeys.has(tKey)) return false;
      if (cand.id && ownedSpotifyIds.has(cand.id)) return false;
      if (isBlacklisted(cand.artist, cand.title, cand.id)) return false;
      return true;
    };

    // ----------------- UNIFIED MULTI-SOURCE SCORING POOL -----------------
    const candidatePool = new Map<string, ScoredDiscoveryCandidate>();

    const upsertDiscoveryCandidate = (
      cand: CandidateTrack,
      sourceTag: string,
      basePoints: number,
      categoryVerified = true
    ) => {
      if (!isEligibleFreshCandidate(cand)) return;
      const tKey = normalizeTrackKey(cand.artist, cand.title);
      const pa = extractPrimaryArtist(cand.artist).toLowerCase();

      const existing = candidatePool.get(tKey);
      if (existing) {
        existing.sources.add(sourceTag);
        existing.seedHits++;
        existing.score += Math.min(22, basePoints * 0.4);
        existing.categoryVerified = existing.categoryVerified || categoryVerified;
        // Prefer richer Deezer metadata (cover + rank) if replacing a Last.fm stub
        if (!existing.track.cover_url && cand.cover_url) {
          existing.track = { ...existing.track, ...cand };
        } else if ((cand.rank || 0) > (existing.track.rank || 0)) {
          existing.track.rank = cand.rank;
        }
      } else {
        candidatePool.set(tKey, {
          track: cand,
          primaryArtist: pa,
          trackKey: tKey,
          score: basePoints,
          sources: new Set([sourceTag]),
          seedHits: 1,
          categoryVerified
        });
      }
    };

    // Weighted selection of seed artists: top engaged favorites lead, with mild rotation
    const seedPoolLimit = TARGET_FRESH_COUNT >= 24 ? 10 : TARGET_FRESH_COUNT >= 18 ? 9 : 8;
    const topPoolCandidates = rankedClusterArtists.slice(0, 24);
    const seedArtistsPool = weightedSample(
      topPoolCandidates,
      (a) => Math.pow(a.engagementScore, 1.35),
      Math.min(seedPoolLimit, topPoolCandidates.length)
    );
    // Guarantee the #1 most engaged artist in this cluster is always among seeds
    if (rankedClusterArtists[0] && !seedArtistsPool.some(s => s.key === rankedClusterArtists[0].key)) {
      seedArtistsPool.pop();
      seedArtistsPool.unshift(rankedClusterArtists[0]);
    }

    // Track subgenre metadata for discovery candidates (for subgenre rating boost)
    const candidateArtistGenres = new Map<string, string[]>();
    for (const [aKey, meta] of metadataByArtist.entries()) {
      if (meta.genres && meta.genres.length > 0) {
        candidateArtistGenres.set(aKey, meta.genres);
      }
    }

    // Signal 1: Seed artists' unheard top tracks (rank-sorted top 12)
    const seedTrackLists = await Promise.all(
      seedArtistsPool.map(sa => fetchArtistCandidateTracks(sa.displayName, sa.meta.deezer_id, 12))
    );
    seedTrackLists.forEach((trackList, sIdx) => {
      const sa = seedArtistsPool[sIdx];
      const engBonus = Math.min(18, sa.engagementScore * 0.5);
      const maxRank = Math.max(1, ...trackList.map(t => t.rank || 0));
      for (const cand of trackList) {
        const rankBonus = cand.rank ? Math.round((cand.rank / maxRank) * 14) : 5;
        upsertDiscoveryCandidate(cand, 'seed_top', 46 + engBonus + rankBonus, true);
      }
    });

    // Signal 2: Deezer Artist Radio (/artist/{id}/radio) for top 5 engaged seed artists
    const radioSeeds = seedArtistsPool.filter(sa => Boolean(sa.meta.deezer_id)).slice(0, 5);
    const radioTrackLists = await Promise.all(
      radioSeeds.map(sa => fetchDeezerArtistRadioTracks(sa.meta.deezer_id!, 25))
    );
    const radioArtistNames = new Set<string>();
    for (const rList of radioTrackLists) {
      for (const cand of rList) {
        const pa = extractPrimaryArtist(cand.artist).toLowerCase();
        if (!coreArtistKeys.has(pa)) radioArtistNames.add(pa);
      }
    }

    // Fast category lookup from DB cache for radio artists (avoid blowing up API calls)
    const cachedRadioMeta = new Map<string, ArtistMetadataRecord>();
    if (radioArtistNames.size > 0) {
      const namesArr = Array.from(radioArtistNames).slice(0, 150);
      const ph = namesArr.map(() => '?').join(',');
      try {
        const rows = db.prepare(`SELECT * FROM artist_metadata WHERE artist_name IN (${ph})`).all(...namesArr) as any[];
        for (const r of rows) {
          cachedRadioMeta.set(r.artist_name, {
            artist_name: r.artist_name,
            spotify_id: r.spotify_id,
            deezer_id: r.deezer_id,
            genres: JSON.parse(r.genres || '[]'),
            category: r.category,
            related_artists: JSON.parse(r.related_artists || '[]'),
            cover_url: r.cover_url
          });
        }
      } catch (_) {}
    }

    for (const rList of radioTrackLists) {
      const maxRank = Math.max(1, ...rList.map(t => t.rank || 0));
      for (const cand of rList) {
        const pa = extractPrimaryArtist(cand.artist).toLowerCase();
        const rMeta = cachedRadioMeta.get(pa);
        // Reject if cached metadata clearly puts this artist in an incompatible category
        if (rMeta?.category && rMeta.category !== catKey) {
          continue;
        }
        const rankBonus = cand.rank ? Math.round((cand.rank / maxRank) * 12) : 4;
        upsertDiscoveryCandidate(cand, 'deezer_radio', 50 + rankBonus, Boolean(rMeta?.category === catKey || coreArtistKeys.has(pa)));
      }
    }

    // Signal 3A (FREE, ALWAYS-ON): ListenBrainz Labs collaborative track & artist similarity
    // + Signal 3B (FREE, ALWAYS-ON): Deezer Human Co-Occurrence Playlists
    const topSeedTracks = [...cluster.userTracks]
      .sort((a, b) => (b.engagementScore || 0) - (a.engagementScore || 0))
      .slice(0, 8);

    const [lbRecs, coOccurTracks] = await Promise.all([
      fetchListenBrainzRecommendations(
        topSeedTracks.map(st => ({ artist: extractPrimaryArtist(st.artist), title: st.title }))
      ),
      fetchDeezerCoOccurrencePlaylistTracks(
        seedArtistsPool.slice(0, 4).map(sa => sa.displayName),
        coreArtistKeys
      )
    ]);

    // Unified collaborative similar-artist map (combines ListenBrainz + optional Last.fm)
    const collabSimilarArtistMap = new Map<string, { name: string; score: number; hits: number }>();

    if (lbRecs.similarArtists.length > 0) {
      const maxLbArtScore = Math.max(1, ...lbRecs.similarArtists.map(a => a.score));
      for (const item of lbRecs.similarArtists) {
        const aKey = extractPrimaryArtist(item.name).toLowerCase().trim();
        if (!aKey || coreArtistKeys.has(aKey)) continue;
        const normScore = item.score / maxLbArtScore; // 0..1
        collabSimilarArtistMap.set(aKey, { name: item.name, score: normScore, hits: item.hits });
      }
    }

    // Enrich top ListenBrainz track-level recommendations via Deezer search (scaled for larger mixes)
    if (lbRecs.similarTracks.length > 0) {
      const lbLimit = TARGET_FRESH_COUNT >= 24 ? 22 : TARGET_FRESH_COUNT >= 18 ? 19 : 16;
      const topLbTracks = lbRecs.similarTracks
        .filter(item => {
          const tKey = normalizeTrackKey(item.artist, item.title);
          return !excludedKeys.has(tKey) && !recentHistoryKeys.has(tKey);
        })
        .slice(0, lbLimit);

      const maxLbTrackScore = Math.max(1, ...topLbTracks.map(t => t.score));
      for (let i = 0; i < topLbTracks.length; i += 4) {
        const batch = topLbTracks.slice(i, i + 4);
        const enriched = await Promise.all(
          batch.map(item => enrichTrackViaDeezerSearch(item.artist, item.title))
        );
        enriched.forEach((cand, bIdx) => {
          if (!cand) return;
          const src = batch[bIdx];
          const normMatch = src.score / maxLbTrackScore;
          const pts = 58 + normMatch * 34 + Math.min(28, (src.hits - 1) * 14);
          upsertDiscoveryCandidate(cand, 'listenbrainz_track', pts, true);
        });
      }
    }

    // Ingest Deezer Co-Occurrence Human Playlist tracks with cached category guard
    if (coOccurTracks.length > 0) {
      const coArtistsToCheck = Array.from(
        new Set(coOccurTracks.map(c => extractPrimaryArtist(c.track.artist).toLowerCase()))
      ).filter(a => !cachedRadioMeta.has(a) && !coreArtistKeys.has(a)).slice(0, 100);

      if (coArtistsToCheck.length > 0) {
        try {
          const ph = coArtistsToCheck.map(() => '?').join(',');
          const rows = db.prepare(`SELECT * FROM artist_metadata WHERE artist_name IN (${ph})`).all(...coArtistsToCheck) as any[];
          for (const r of rows) {
            cachedRadioMeta.set(r.artist_name, {
              artist_name: r.artist_name,
              spotify_id: r.spotify_id,
              deezer_id: r.deezer_id,
              genres: JSON.parse(r.genres || '[]'),
              category: r.category,
              related_artists: JSON.parse(r.related_artists || '[]'),
              cover_url: r.cover_url
            });
          }
        } catch (_) {}
      }

      const maxCoRank = Math.max(1, ...coOccurTracks.map(c => c.track.rank || 0));
      for (const { track: cand, playlistHits } of coOccurTracks) {
        const pa = extractPrimaryArtist(cand.artist).toLowerCase();
        const rMeta = cachedRadioMeta.get(pa);
        if (rMeta?.category && rMeta.category !== catKey) continue;
        const rankBonus = cand.rank ? Math.round((cand.rank / maxCoRank) * 10) : 4;
        const hitBonus = Math.min(24, (playlistHits - 1) * 14);
        upsertDiscoveryCandidate(
          cand,
          'deezer_playlist',
          50 + hitBonus + rankBonus,
          Boolean(rMeta?.category === catKey || coreArtistKeys.has(pa) || playlistHits >= 2)
        );
      }
    }

    // Signal 3C (Optional): Last.fm track.getSimilar & artist.getSimilar if LASTFM_API_KEY is explicitly configured
    if (lastFmEnabled) {
      const lfmTrackLists = await Promise.all(
        topSeedTracks.slice(0, 6).map(st => fetchLastFmSimilarTracks(extractPrimaryArtist(st.artist), st.title, 20))
      );

      const rawLfmTrackAgg = new Map<string, { artist: string; title: string; totalMatch: number; hits: number }>();
      for (const list of lfmTrackLists) {
        for (const item of list) {
          const tKey = normalizeTrackKey(item.artist, item.title);
          if (excludedKeys.has(tKey) || recentHistoryKeys.has(tKey)) continue;
          const prev = rawLfmTrackAgg.get(tKey);
          if (prev) {
            prev.totalMatch += item.match;
            prev.hits++;
          } else {
            rawLfmTrackAgg.set(tKey, {
              artist: item.artist,
              title: item.title,
              totalMatch: item.match,
              hits: 1
            });
          }
        }
      }

      const topLfmTracks = Array.from(rawLfmTrackAgg.values())
        .sort((a, b) => (b.hits * 0.6 + b.totalMatch) - (a.hits * 0.6 + a.totalMatch))
        .slice(0, 12);

      for (let i = 0; i < topLfmTracks.length; i += 4) {
        const batch = topLfmTracks.slice(i, i + 4);
        const enriched = await Promise.all(
          batch.map(item => enrichTrackViaDeezerSearch(item.artist, item.title))
        );
        enriched.forEach((cand, bIdx) => {
          if (!cand) return;
          const src = batch[bIdx];
          const avgMatch = src.totalMatch / Math.max(1, src.hits);
          const pts = 58 + avgMatch * 36 + Math.min(30, (src.hits - 1) * 16);
          upsertDiscoveryCandidate(cand, 'lastfm_track', pts, true);
        });
      }

      const lfmArtistLists = await Promise.all(
        seedArtistsPool.slice(0, 5).map(sa => fetchLastFmSimilarArtists(sa.displayName, 15))
      );
      for (const aList of lfmArtistLists) {
        for (const item of aList) {
          const aKey = extractPrimaryArtist(item.name).toLowerCase().trim();
          if (!aKey || coreArtistKeys.has(aKey)) continue;
          const prev = collabSimilarArtistMap.get(aKey);
          if (prev) {
            prev.score += item.match;
            prev.hits++;
          } else {
            collabSimilarArtistMap.set(aKey, { name: item.name, score: item.match, hits: 1 });
          }
        }
      }
    }

    // Signal 4: Related Artists (Deezer related + ListenBrainz/Last.fm similar artists consensus, verified by Category & Graph)
    const relatedRecommendationCount = new Map<string, number>();
    const clusterNeighborhood = new Set<string>(cluster.artists.map(a => a.key));

    for (const ca of cluster.artists) {
      for (const rel of ca.meta.related_artists || []) {
        const rKey = rel.name.toLowerCase().trim();
        clusterNeighborhood.add(rKey);
        relatedRecommendationCount.set(rKey, (relatedRecommendationCount.get(rKey) || 0) + 1);
      }
    }

    const relatedPoolMap = new Map<string, {
      name: string;
      deezer_id?: number;
      recCount: number;
      collabScore: number;
      fromBoth: boolean;
    }>();

    for (const sa of seedArtistsPool) {
      for (const rel of sa.meta.related_artists || []) {
        const rKey = rel.name.toLowerCase().trim();
        if (coreArtistKeys.has(rKey)) continue;
        const collab = collabSimilarArtistMap.get(rKey);
        if (!relatedPoolMap.has(rKey)) {
          relatedPoolMap.set(rKey, {
            name: rel.name,
            deezer_id: rel.deezer_id,
            recCount: relatedRecommendationCount.get(rKey) || 1,
            collabScore: collab ? collab.score + collab.hits * 0.5 : 0,
            fromBoth: Boolean(collab)
          });
        }
      }
    }

    // Also include top ListenBrainz/Last.fm similar artists not yet in Deezer related
    for (const [aKey, collab] of collabSimilarArtistMap.entries()) {
      if (coreArtistKeys.has(aKey) || relatedPoolMap.has(aKey)) continue;
      relatedPoolMap.set(aKey, {
        name: collab.name,
        recCount: collab.hits,
        collabScore: collab.score + collab.hits * 0.6,
        fromBoth: false
      });
    }

    const relatedArtistLimit = TARGET_FRESH_COUNT >= 24 ? 26 : TARGET_FRESH_COUNT >= 18 ? 23 : 20;
    const sortedRelated = Array.from(relatedPoolMap.values())
      .sort((a, b) => {
        const sA = (a.fromBoth ? 5 : 0) + a.recCount * 1.4 + a.collabScore * 2.2 + Math.random() * 0.8;
        const sB = (b.fromBoth ? 5 : 0) + b.recCount * 1.4 + b.collabScore * 2.2 + Math.random() * 0.8;
        return sB - sA;
      })
      .slice(0, relatedArtistLimit);

    for (let rIdx = 0; rIdx < sortedRelated.length; rIdx += 5) {
      const rBatch = sortedRelated.slice(rIdx, rIdx + 5);
      const batchResults = await Promise.all(
        rBatch.map(async (rel) => {
          const relKey = rel.name.toLowerCase().trim();
          if (catKey === 'rock' && (CLASSIC_ROCK_ANCHORS.has(relKey) || RETRO_POP_ANCHORS.has(relKey))) return null;
          if (catKey === 'classic_rock' && (MODERN_ROCK_ANCHORS.has(relKey) || RETRO_POP_ANCHORS.has(relKey))) return null;
          if (catKey === 'pop' && RETRO_POP_ANCHORS.has(relKey)) return null;

          const relMeta = await resolveArtistMetadata(rel.name);
          if (relMeta.category !== catKey) {
            return null;
          }

          const candNeighbors = (relMeta.related_artists || []).map(r => r.name.toLowerCase().trim());
          let graphOverlap = 0;
          for (const cn of candNeighbors) {
            if (clusterNeighborhood.has(cn)) graphOverlap++;
          }

          if (graphOverlap === 0 && rel.recCount < 2 && !rel.fromBoth && rel.collabScore < 0.7 && cluster.artists.length >= 2) {
            return null;
          }

          let genreMatches = 0;
          for (const g of relMeta.genres || []) {
            if (clusterGenreTokens.has(g)) genreMatches++;
          }

          const tracks = await fetchArtistCandidateTracks(rel.name, rel.deezer_id || relMeta.deezer_id, 10);
          return { rel, tracks, genreMatches, relGenres: relMeta.genres || [] };
        })
      );

      for (const res of batchResults) {
        if (!res || res.tracks.length === 0) continue;
        if (res.relGenres.length > 0) {
          candidateArtistGenres.set(res.rel.name.toLowerCase().trim(), res.relGenres);
        }
        const maxRank = Math.max(1, ...res.tracks.map(t => t.rank || 0));
        for (const cand of res.tracks) {
          const rankBonus = cand.rank ? Math.round((cand.rank / maxRank) * 12) : 4;
          const consensusBonus = Math.min(24, res.rel.recCount * 8) + (res.rel.fromBoth ? 22 : 0) + Math.min(15, res.genreMatches * 5);
          const srcTag = res.rel.fromBoth ? 'deezer_related' : (res.rel.collabScore > 0 && !res.rel.deezer_id ? 'collab_artist' : 'deezer_related');
          upsertDiscoveryCandidate(cand, srcTag, 42 + consensusBonus + rankBonus, true);
          if (res.rel.fromBoth) {
            const entry = candidatePool.get(normalizeTrackKey(cand.artist, cand.title));
            if (entry) entry.sources.add('collab_artist');
          }
        }
      }
    }

    // Collect cached subgenres for remaining candidate artists (from cachedRadioMeta + 1 fast SQLite batch query)
    for (const [aKey, rMeta] of cachedRadioMeta.entries()) {
      if (rMeta.genres && rMeta.genres.length > 0 && !candidateArtistGenres.has(aKey)) {
        candidateArtistGenres.set(aKey, rMeta.genres);
      }
    }
    const missingGenreArtists = Array.from(
      new Set(Array.from(candidatePool.values()).map(c => c.primaryArtist))
    ).filter(a => !candidateArtistGenres.has(a)).slice(0, 200);
    if (missingGenreArtists.length > 0) {
      try {
        const ph = missingGenreArtists.map(() => '?').join(',');
        const rows = db.prepare(`SELECT artist_name, genres FROM artist_metadata WHERE artist_name IN (${ph})`).all(...missingGenreArtists) as Array<{ artist_name: string; genres: string | null }>;
        for (const r of rows) {
          const parsed = JSON.parse(r.genres || '[]');
          if (Array.isArray(parsed) && parsed.length > 0) {
            candidateArtistGenres.set(r.artist_name, parsed);
          }
        }
      } catch (_) {}
    }

    // Apply cross-source consensus bonus, collaborative similar-artist boost & Taste Ratings (artist + subgenres)
    const scoredList: { item: ScoredDiscoveryCandidate; finalScore: number }[] = [];
    for (const item of candidatePool.values()) {
      let s = item.score;

      const collabArt = collabSimilarArtistMap.get(item.primaryArtist);
      if (collabArt) {
        item.sources.add('collab_artist');
        s += Math.min(24, collabArt.score * 15 + collabArt.hits * 5);
      }

      // Artist Taste Rating boost / skip & blacklist dampening
      const artistRatingEntry = tasteProfile.artists.get(item.primaryArtist);
      if (artistRatingEntry) {
        if (artistRatingEntry.rating > 0) {
          const normArtist = tasteProfile.maxArtistRating > 0
            ? Math.min(1, artistRatingEntry.rating / tasteProfile.maxArtistRating)
            : 0;
          s += Math.min(26, normArtist * 18 + Math.min(8, Math.log1p(artistRatingEntry.rating) * 2.2));
          if (artistRatingEntry.isTopPlayed) s += 5;
        }
        if (artistRatingEntry.penaltyScore > 0) {
          s -= Math.min(18, artistRatingEntry.penaltyScore * 1.4);
        }
      }

      // Subgenre Taste Rating boost (aligns candidates with user's favorite subgenres within the category)
      const candGenres = candidateArtistGenres.get(item.primaryArtist);
      if (candGenres && candGenres.length > 0 && tasteProfile.maxSubgenreRating > 0) {
        let subScoreSum = 0;
        let matchedSubCount = 0;
        for (const g of candGenres) {
          const sgEntry = tasteProfile.subgenres.get(String(g || '').toLowerCase().trim());
          if (sgEntry && sgEntry.rating > 0) {
            subScoreSum += Math.min(1, sgEntry.rating / tasteProfile.maxSubgenreRating);
            matchedSubCount++;
          }
        }
        if (matchedSubCount > 0) {
          s += Math.min(22, (subScoreSum / Math.sqrt(matchedSubCount)) * 16);
        }
      }

      // Multi-source agreement bonus (e.g. Last.fm + Deezer Radio + Deezer Related)
      if (item.sources.size >= 3) {
        s += 38;
      } else if (item.sources.size === 2) {
        s += 24;
      }

      if (!item.categoryVerified) {
        s -= 14;
      }

      // Controlled daily variety jitter
      const finalScore = s + Math.random() * 12;
      scoredList.push({ item, finalScore });
    }

    scoredList.sort((a, b) => b.finalScore - a.finalScore);

    // Select TARGET_FRESH_COUNT tracks with strict artist variety (pass 1: max 1/artist, pass 2: max 2/artist, pass 3 if expanded mix)
    const finalNewTracks: CandidateTrack[] = [];
    const artistCountInMix = new Map<string, number>();
    for (const ft of familiarTracks) {
      const pa = extractPrimaryArtist(ft.artist).toLowerCase();
      artistCountInMix.set(pa, (artistCountInMix.get(pa) || 0) + 1);
    }
    for (const rt of recurrentTracks) {
      const pa = extractPrimaryArtist(rt.artist).toLowerCase();
      artistCountInMix.set(pa, (artistCountInMix.get(pa) || 0) + 1);
    }

    const pickedNewKeys = new Set<string>();
    const pickPass = (maxPerArtist: number) => {
      for (const { item } of scoredList) {
        if (finalNewTracks.length >= TARGET_FRESH_COUNT) break;
        if (pickedNewKeys.has(item.trackKey)) continue;
        if ((artistCountInMix.get(item.primaryArtist) || 0) >= maxPerArtist) continue;
        pickedNewKeys.add(item.trackKey);
        artistCountInMix.set(item.primaryArtist, (artistCountInMix.get(item.primaryArtist) || 0) + 1);
        finalNewTracks.push(item.track);
      }
    };

    pickPass(1);
    if (finalNewTracks.length < TARGET_FRESH_COUNT) {
      pickPass(2);
    }
    if (TARGET_FRESH_COUNT > 22 && finalNewTracks.length < TARGET_FRESH_COUNT) {
      pickPass(3);
    }

    // 4. Assemble final dynamic mix slots evenly spaced (pos 0 is ALWAYS a familiar favorite for 0 ms instant play!)
    const mixSlots: ({ type: 'familiar' | 'recurrent' | 'new'; track: any } | null)[] = new Array(TARGET_MIX_SIZE).fill(null);
    const placedTrackKeys = new Set<string>();

    const tryPlaceSlot = (pos: number, type: 'familiar' | 'recurrent' | 'new', track: any): boolean => {
      if (pos < 0 || pos >= TARGET_MIX_SIZE || mixSlots[pos]) return false;
      if (!track || !track.title || !track.artist) return false;
      if (isBlacklisted(track.artist, track.title, track.id)) return false;
      const key = normalizeTrackKey(track.artist, track.title);
      if (placedTrackKeys.has(key)) return false;
      placedTrackKeys.add(key);
      mixSlots[pos] = { type, track };
      return true;
    };

    // Evenly distribute familiar tracks starting at slot 0
    if (familiarTracks.length > 0) {
      const step = familiarTracks.length > 1
        ? (TARGET_MIX_SIZE - 1) / (familiarTracks.length - 1)
        : 0;
      for (let i = 0; i < familiarTracks.length; i++) {
        const targetPos = i === 0 ? 0 : Math.min(TARGET_MIX_SIZE - 1, Math.round(i * step));
        if (!tryPlaceSlot(targetPos, 'familiar', familiarTracks[i])) {
          const fallbackPos = mixSlots.findIndex(s => s === null);
          if (fallbackPos !== -1) tryPlaceSlot(fallbackPos, 'familiar', familiarTracks[i]);
        }
      }
    }

    // Space recurrent tracks proportionally across dynamic TARGET_MIX_SIZE
    let rI = 0;
    if (recurrentTracks.length > 0) {
      const recStep = (TARGET_MIX_SIZE - 3) / Math.max(1, recurrentTracks.length);
      for (let i = 0; i < recurrentTracks.length; i++) {
        const preferred = Math.max(2, Math.min(TARGET_MIX_SIZE - 2, Math.round(2 + (i + 0.5) * recStep)));
        let placed = tryPlaceSlot(preferred, 'recurrent', recurrentTracks[i]);
        if (!placed) {
          for (let offset = 1; offset < TARGET_MIX_SIZE && !placed; offset++) {
            if (preferred + offset < TARGET_MIX_SIZE && tryPlaceSlot(preferred + offset, 'recurrent', recurrentTracks[i])) {
              placed = true;
            } else if (preferred - offset >= 1 && tryPlaceSlot(preferred - offset, 'recurrent', recurrentTracks[i])) {
              placed = true;
            }
          }
        }
        if (placed) rI++;
      }
    }

    // Fill remaining slots with top scored fresh discoveries
    let nI = 0;
    for (let pos = 0; pos < TARGET_MIX_SIZE; pos++) {
      if (!mixSlots[pos]) {
        while (nI < finalNewTracks.length) {
          if (tryPlaceSlot(pos, 'new', finalNewTracks[nI++])) break;
        }
      }
    }

    // Build extra pool from remaining high-scoring candidates + user cluster tracks (NO blind genre fallback!)
    const extraPool: { type: 'familiar' | 'recurrent' | 'new'; track: any }[] = [];
    const extraSeenKeys = new Set<string>(placedTrackKeys);

    const pushExtra = (type: 'familiar' | 'recurrent' | 'new', cand: any) => {
      if (!cand || !cand.title || !cand.artist) return;
      if (isBlacklisted(cand.artist, cand.title, cand.id)) return;
      const key = normalizeTrackKey(cand.artist, cand.title);
      if (extraSeenKeys.has(key)) return;
      extraSeenKeys.add(key);
      extraPool.push({ type, track: cand });
    };

    const extraNewCap = Math.max(24, TARGET_FRESH_COUNT + 6);
    for (const { item } of scoredList) {
      if (extraPool.length >= extraNewCap) break;
      pushExtra('new', item.track);
    }
    for (const rec of recurrentPool) {
      if (extraPool.length >= extraNewCap + 6) break;
      pushExtra('recurrent', rec);
    }
    for (const ut of eligibleUserTracks) {
      if (extraPool.length >= extraNewCap + 16) break;
      pushExtra('familiar', ut);
    }

    let eI = 0;
    for (let pos = 0; pos < TARGET_MIX_SIZE; pos++) {
      if (!mixSlots[pos]) {
        while (eI < extraPool.length) {
          const item = extraPool[eI++];
          if (tryPlaceSlot(pos, item.type, item.track)) break;
        }
      }
    }

    const remainingExtra = extraPool.slice(eI);
    const reserveNewCount = Math.min(18, Math.max(10, Math.ceil(TARGET_FRESH_COUNT * 0.45)));
    const reserveNew = remainingExtra.filter(e => e.type === 'new').slice(0, reserveNewCount);
    const reserveFallback = remainingExtra.filter(e => e.type !== 'new').slice(0, 6);
    const reserveTracks: SpotifyTrack[] = [...reserveNew, ...reserveFallback]
      .map(e => ({
        id: e.track.spotify_id || e.track.id || `res_${Math.abs(hashCode(normalizeTrackKey(e.track.artist, e.track.title)))}`,
        title: e.track.title,
        artist: e.track.artist,
        album: e.track.album || '',
        duration_ms: e.track.duration_ms || 180000,
        cover_url: e.track.cover_url || ''
      }));

    const finalMixItems: { type: 'familiar' | 'recurrent' | 'new'; track: any; position: number }[] = [];
    let currentPos = 0;
    for (let i = 0; i < TARGET_MIX_SIZE; i++) {
      if (mixSlots[i]) {
        finalMixItems.push({
          type: mixSlots[i]!.type,
          track: mixSlots[i]!.track,
          position: currentPos++
        });
      }
    }

    const discoveryTracksToRecord = finalMixItems
      .filter(item => item.type === 'recurrent' || item.type === 'new')
      .map(item => item.track);

    const seedNames = seedArtistsPool.slice(0, 4).map(a => a.displayName);
    const mixName = `Микс дня #${mixNumber} • ${catDef.title}`;
    const mixDesc = `${catDef.title} • На основе ${seedNames.join(', ')} и новых исполнителей`;
    const mixCover =
      seedArtistsPool.find(a => a.meta.cover_url)?.meta.cover_url ||
      familiarTracks.find(t => t.cover_url)?.cover_url ||
      finalNewTracks.find(t => t.cover_url)?.cover_url ||
      '';

    if (finalMixItems.length > 0) {
      preparedMixes.push({
        catKey,
        mixNumber,
        mixName,
        mixDesc,
        mixCover,
        seedNames,
        finalMixItems,
        reserveTracks,
        discoveryTracksToRecord
      });
    }
  }

  // Preserve existing Daily Mixes if preparation produced none (e.g. network outage)
  if (preparedMixes.length === 0) {
    const existingFallback: any[] = db.prepare(`
      SELECT p.*,
        (SELECT COUNT(*) FROM playlist_tracks pt WHERE pt.playlist_id = p.id) as track_count
      FROM playlists p
      WHERE p.user_id = ? AND p.is_daily_mix = 1
      ORDER BY p.daily_mix_date DESC, p.daily_mix_number ASC
    `).all(userId);
    return existingFallback.map(enrichDailyMixRow);
  }

  // Atomically replace old Daily Mixes in DB
  const oldMixes: any[] = db.prepare(`
    SELECT id FROM playlists WHERE user_id = ? AND is_daily_mix = 1
  `).all(userId);
  if (oldMixes.length > 0) {
    const oldIds = oldMixes.map(m => m.id);
    cancelPlaylistDownloads(oldIds);
    const placeholders = oldIds.map(() => '?').join(',');
    db.prepare(`DELETE FROM playlists WHERE id IN (${placeholders})`).run(...oldIds);
  }

  const createdMixes: any[] = [];
  const insertPt = db.prepare(`
    INSERT OR IGNORE INTO playlist_tracks (playlist_id, track_id, position)
    VALUES (?, ?, ?)
  `);

  for (const pm of preparedMixes) {
    recordDailyMixHistory(userId, pm.catKey, today, pm.discoveryTracksToRecord);

    const insertRes = db.prepare(`
      INSERT INTO playlists (
        user_id, name, description, cover_url,
        is_daily_mix, daily_mix_category, daily_mix_number,
        daily_mix_date, daily_mix_seed_artists, daily_mix_tracks_json
      )
      VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?)
    `).run(
      userId,
      pm.mixName,
      pm.mixDesc,
      pm.mixCover,
      pm.catKey,
      pm.mixNumber,
      today,
      JSON.stringify(pm.seedNames),
      JSON.stringify([])
    );

    const mixPlaylistId = Number(insertRes.lastInsertRowid);
    const tracksToDownload: SpotifyTrack[] = [];
    const localTracksToInsert: { trackId: number; position: number }[] = [];
    const insertedLocalTrackIds = new Set<number>();

    for (const item of pm.finalMixItems) {
      if (item.type === 'familiar') {
        if (!insertedLocalTrackIds.has(item.track.id)) {
          insertedLocalTrackIds.add(item.track.id);
          localTracksToInsert.push({ trackId: item.track.id, position: item.position });
        } else if (pm.reserveTracks.length > 0) {
          const replacement = pm.reserveTracks.shift()!;
          tracksToDownload.push({ ...replacement, position: item.position } as any);
        }
      } else {
        const local = findLocalTrackByInfo(item.track.title, item.track.artist, item.track.id);
        if (local && local.id) {
          if (!insertedLocalTrackIds.has(local.id)) {
            insertedLocalTrackIds.add(local.id);
            localTracksToInsert.push({ trackId: local.id, position: item.position });
          } else if (pm.reserveTracks.length > 0) {
            const replacement = pm.reserveTracks.shift()!;
            tracksToDownload.push({ ...replacement, position: item.position } as any);
          }
        } else {
          tracksToDownload.push({
            ...item.track,
            position: item.position
          });
        }
      }
    }

    if (localTracksToInsert.length > 0) {
      const insertManyPt = db.transaction((rows: { trackId: number; position: number }[]) => {
        for (const r of rows) {
          insertPt.run(mixPlaylistId, r.trackId, r.position);
        }
      });
      insertManyPt(localTracksToInsert);
    }

    db.prepare('UPDATE playlists SET daily_mix_tracks_json = ?, daily_mix_reserve_json = ? WHERE id = ?')
      .run(JSON.stringify(tracksToDownload), JSON.stringify(pm.reserveTracks), mixPlaylistId);

    if (tracksToDownload.length > 0) {
      const jobId = `dm_${mixPlaylistId}_${Date.now().toString(36)}`;
      db.prepare(`
        INSERT INTO download_jobs (id, user_id, playlist_id, playlist_name, total_tracks, downloaded_tracks, status)
        VALUES (?, ?, ?, ?, ?, ?, 'downloading')
      `).run(
        jobId,
        userId,
        mixPlaylistId,
        pm.mixName,
        localTracksToInsert.length + tracksToDownload.length,
        localTracksToInsert.length
      );

      enqueuePlaylistDownload(jobId, userId, mixPlaylistId, tracksToDownload, undefined, false, pm.reserveTracks);
    }

    const createdRow = db.prepare(`
      SELECT p.*,
        (SELECT COUNT(*) FROM playlist_tracks pt WHERE pt.playlist_id = p.id) as track_count
      FROM playlists p
      WHERE p.id = ?
    `).get(mixPlaylistId);

    if (createdRow) {
      createdMixes.push(enrichDailyMixRow(createdRow));
    }
  }

  if (oldMixes.length > 0) {
    cleanupOrphanDailyMixTracks();
  }

  return createdMixes;
}

/**
 * Clones a Daily Mix into a permanent user playlist.
 */
export function saveDailyMixAsPlaylist(userId: number, mixPlaylistId: number): { id: number; name: string } {
  const mix: any = db.prepare(`
    SELECT * FROM playlists WHERE id = ? AND user_id = ? AND is_daily_mix = 1
  `).get(mixPlaylistId, userId);

  if (!mix) {
    throw new Error('Плейлист дня не найден');
  }

  const dateLabel = new Date().toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' });
  const baseName = (mix.name || 'Микс')
    .replace(/^микс дня\s*/i, 'Сохранённый микс ')
    .replace(/^ежедневный микс\s*/i, 'Сохранённый микс ')
    .replace(/^daily mix\s*/i, 'Saved Mix ')
    .trim();
  const newName = `${baseName} (${dateLabel})`;

  const existing: any = db.prepare('SELECT id, name FROM playlists WHERE user_id = ? AND name = ? AND deleted_at IS NULL').get(userId, newName);
  if (existing) {
    return { id: existing.id, name: existing.name };
  }

  const info = db.prepare(`
    INSERT INTO playlists (user_id, name, description, cover_url, is_daily_mix)
    VALUES (?, ?, ?, ?, 0)
  `).run(userId, newName, mix.description, mix.cover_url || '');

  const newPlaylistId = Number(info.lastInsertRowid);

  const tracks: any[] = db.prepare(`
    SELECT track_id, position FROM playlist_tracks WHERE playlist_id = ? ORDER BY position ASC
  `).all(mixPlaylistId);

  const insertPt = db.prepare(`
    INSERT OR IGNORE INTO playlist_tracks (playlist_id, track_id, position)
    VALUES (?, ?, ?)
  `);
  if (tracks.length > 0) {
    const insertAllPt = db.transaction((items: any[]) => {
      for (const t of items) {
        insertPt.run(newPlaylistId, t.track_id, t.position);
      }
    });
    insertAllPt(tracks);
  }

  if (mix.daily_mix_tracks_json) {
    try {
      const pendingTracks: SpotifyTrack[] = JSON.parse(mix.daily_mix_tracks_json) || [];
      const existingTrackIds = new Set(tracks.map(t => t.track_id));
      const tracksToQueue: SpotifyTrack[] = [];
      let nextPos = tracks.length;

      for (const pt of pendingTracks) {
        const customPos = (pt as any).position;
        const local = findLocalTrackByInfo(pt.title, pt.artist, pt.id);
        if (local && local.id && !existingTrackIds.has(local.id)) {
          insertPt.run(newPlaylistId, local.id, typeof customPos === 'number' ? customPos : nextPos++);
          existingTrackIds.add(local.id);
        } else if (!local || !existingTrackIds.has(local.id)) {
          tracksToQueue.push({
            ...pt,
            position: typeof customPos === 'number' ? customPos : nextPos++
          } as any);
        }
      }

      if (tracksToQueue.length > 0) {
        const jobId = `save_dm_${newPlaylistId}_${Date.now().toString(36)}`;
        db.prepare(`
          INSERT INTO download_jobs (id, user_id, playlist_id, playlist_name, total_tracks, downloaded_tracks, status)
          VALUES (?, ?, ?, ?, ?, ?, 'downloading')
        `).run(jobId, userId, newPlaylistId, newName, tracks.length + tracksToQueue.length, tracks.length);
        enqueuePlaylistDownload(jobId, userId, newPlaylistId, tracksToQueue);
      }
    } catch (_) {}
  }

  return { id: newPlaylistId, name: newName };
}
