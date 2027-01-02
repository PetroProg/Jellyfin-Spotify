import Fastify, { FastifyRequest, FastifyReply } from 'fastify';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import jwt from '@fastify/jwt';
import compress from '@fastify/compress';
import zlib from 'zlib';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
import { Agent, setGlobalDispatcher } from 'undici';
import { db, touchUserActivity, clearUserActivityCache } from './db';
import { checkAndNotifyUserLimit } from './notify';
import { 
  fetchSpotifyPlaylist, 
  getSpotifyCredentials, 
  extractPlaylistId, 
  resolveSpotifyEntityInput,
  searchSpotifyTracks,
  getSpotifyAuthUrl,
  handleSpotifyOAuthCallback,
  disconnectSpotify,
  fetchSpotifyLikedSongs,
  fetchSpotifyUserPlaylists,
  parseTrackListText,
  getUserSpotifyToken,
  resolveDeezerTrackInfo,
  resetSpotifyClientTokenCache,
  clearSpotifyCredentials,
  getSpotifyApiCooldownStatus
} from './spotify';
import { 
  enqueuePlaylistDownload, 
  resumePendingDownloads, 
  resumePlaylistDownload, 
  downloadSingleSpotifyTrackDirect,
  reDownloadAllTracksInHighQuality,
  getUpgradeProgress,
  getQualityAuditStats,
  stopQualityUpgrade,
  queueTrackQualityUpgrade,
  cancelBlacklistedDownloads,
  cancelPlaylistDownloads,
  cancelUserDownloads,
  isTrackBlacklistedForUser,
  filterBlacklistedTracksForUser,
  redownloadTrackStudioMaster,
  invalidateUserBlacklistCache,
  getDownloadSchedulerStats,
  isPathInsideMusicDir,
  matchesArtistPattern,
  repairVariantTracksIfNeeded,
  repairMismatchedLiveTracksIfNeeded,
  getSafeArtistDir,
  sanitizeFilename
} from './downloader';
import { getRecommendations, invalidateUserRecCache } from './recommendations';
import { getArtistProfile, getArtistPopularTracksPage, getArtistAlbumTracks } from './artistService';
import { getJellyfinStatus } from './jellyfin';
import { setupWebSocketSync, broadcastToUser, terminateUserSessions } from './sync';
import {
  getOrGenerateDailyMixes,
  saveDailyMixAsPlaylist,
  getDailyMixPreferences,
  updateDailyMixPreferences,
  MIN_LIBRARY_TRACKS_FOR_DAILY_MIX,
  countUserLibraryTracks
} from './dailyMix';
import {
  getLastFmStatus,
  saveLastFmApiKey,
  deleteLastFmApiKey,
  testLastFmApiKey
} from './lastfm';
import { startNightlyScheduler, getNightlySchedulerStatus, updateNightlySchedule } from './nightlyScheduler';
import { recordListeningEvent, getListeningReportData, resetListeningStatsVisual } from './listeningStats';
import {
  registerTasteRatingHooks,
  recomputeAllUsersTasteRatings,
  scheduleUserRatingRefresh,
  getAdminTasteRatingsSummary
} from './tasteRating';
import { getOrGenerateJwtSecret } from './authSecret';
import { resolveAndSavePlaylistCover, initPlaylistCoversBackfill } from './playlistCover';
import {
  PLAYLIST_TRASH_RETENTION_DAYS,
  computeTrashExpiry,
  permanentlyDeletePlaylist,
  purgeExpiredTrashedPlaylists,
} from './playlistTrash';
import { getCachedMp3Offset, invalidateTrackStreamMeta } from './streamOptimizer';
import {
  parseStreamQuality,
  parseStreamFormat,
  getTranscodeContentType,
  getCachedTranscodePath,
  getInFlightTranscodeJob,
  canStartLiveTranscode,
  ensureTranscodedFile,
  streamAndCacheTranscode,
  enqueuePrepareTracks,
  enqueueWarmupTracks,
  touchCacheFile,
  getTranscodeCacheStats,
  StreamQuality,
  StreamFormat,
} from './transcoder';

dotenv.config();

// Configure high-performance HTTP(S) Keep-Alive connection pooling across all outbound fetch calls
const globalDispatcher = new Agent({
  keepAliveTimeout: 60000,
  keepAliveMaxTimeout: 300000,
  connections: 64,
  connect: {
    timeout: 10000
  }
});
setGlobalDispatcher(globalDispatcher);

const server = Fastify({ 
  logger: false,
  trustProxy: true,
  keepAliveTimeout: 65000,
  bodyLimit: 15 * 1024 * 1024 // 15 MB limit for high-res cover uploads and bulk sync payloads
});

const PORT = Number(process.env.PORT) || 5050;

// Security: Use shared persistent secret
export { getOrGenerateJwtSecret };
const JWT_SECRET = getOrGenerateJwtSecret();
const MUSIC_DIR = process.env.MUSIC_DIR || path.join(process.cwd(), 'music');

// Security: In-memory bounded rate limiter with sliding window to block brute-force and abuse
interface RateLimitEntry {
  count: number;
  firstRequestMs: number;
  blockedUntil: number;
}
const rateLimitStore = new Map<string, RateLimitEntry>();

function sweepRateLimitStore() {
  const now = Date.now();
  for (const [key, entry] of rateLimitStore.entries()) {
    if (entry.blockedUntil <= now && (now - entry.firstRequestMs > 3600000)) {
      rateLimitStore.delete(key);
    }
  }
  // Hard cap to prevent memory exhaustion under DDoS
  if (rateLimitStore.size > 10000) {
    let toRemove = rateLimitStore.size - 5000;
    for (const key of rateLimitStore.keys()) {
      rateLimitStore.delete(key);
      if (--toRemove <= 0) break;
    }
  }
}

// Periodic cleanup every 5 minutes
const cleanupTimer = setInterval(sweepRateLimitStore, 5 * 60 * 1000);
if (cleanupTimer.unref) cleanupTimer.unref();

function isRateLimited(key: string): { blocked: boolean; retryAfterSec?: number } {
  const now = Date.now();
  const entry = rateLimitStore.get(key);
  if (entry && entry.blockedUntil > now) {
    return { blocked: true, retryAfterSec: Math.ceil((entry.blockedUntil - now) / 1000) };
  }
  return { blocked: false };
}

function consumeRateLimit(
  key: string,
  maxRequests: number,
  windowMs: number = 60000,
  blockDurationMs?: number
): { blocked: boolean; retryAfterSec?: number } {
  if (rateLimitStore.size > 5000) sweepRateLimitStore();
  const now = Date.now();
  let entry = rateLimitStore.get(key);

  if (!entry) {
    rateLimitStore.set(key, { count: 1, firstRequestMs: now, blockedUntil: 0 });
    return { blocked: false };
  }

  if (entry.blockedUntil > now) {
    return { blocked: true, retryAfterSec: Math.ceil((entry.blockedUntil - now) / 1000) };
  }

  if (now - entry.firstRequestMs > windowMs) {
    entry.count = 1;
    entry.firstRequestMs = now;
    entry.blockedUntil = 0;
    return { blocked: false };
  }

  entry.count++;
  if (entry.count > maxRequests) {
    const blockTime = blockDurationMs || windowMs;
    entry.blockedUntil = now + blockTime;
    return { blocked: true, retryAfterSec: Math.ceil(blockTime / 1000) };
  }

  return { blocked: false };
}

function recordFailedAttempt(
  key: string,
  maxAttempts: number = 5,
  windowMs: number = 60000,
  blockDurationMs: number = 300000
) {
  if (rateLimitStore.size > 5000) sweepRateLimitStore();
  const now = Date.now();
  let entry = rateLimitStore.get(key);
  if (!entry || (now - entry.firstRequestMs > windowMs && entry.blockedUntil <= now)) {
    entry = { count: 1, firstRequestMs: now, blockedUntil: 0 };
  } else {
    entry.count++;
  }

  if (entry.count >= maxAttempts) {
    entry.blockedUntil = now + blockDurationMs;
  }
  rateLimitStore.set(key, entry);
}

function resetRateLimit(key: string) {
  rateLimitStore.delete(key);
}

// Backward-compatibility aliases
const checkRateLimit = isRateLimited;
const recordFailedAuth = recordFailedAttempt;
const resetAuthLimit = resetRateLimit;

// Register Plugins & Security Headers
server.addHook('onSend', async (_request, reply) => {
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('X-Frame-Options', 'SAMEORIGIN');
  reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
});

server.register(cors, { origin: true });
server.register(jwt, { 
  secret: JWT_SECRET,
  sign: {
    expiresIn: '30d'
  }
});
server.register(compress, {
  global: true,
  threshold: 1024,
  encodings: ['br', 'gzip', 'deflate'],
  brotliOptions: {
    params: {
      [zlib.constants.BROTLI_PARAM_QUALITY]: 4, // Fast dynamic compression (~1-2ms), beats gzip ratio by 15%
    },
  },
  zlibOptions: {
    level: 6,
  },
});

// Handle empty JSON bodies gracefully without throwing 400
server.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
  try {
    const json = (body && typeof body === 'string' && body.trim().length > 0) ? JSON.parse(body) : {};
    done(null, json);
  } catch (err: any) {
    err.statusCode = 400;
    done(err, undefined);
  }
});

// Public frontend static files
const publicDir = path.join(__dirname, '..', 'public');
if (fs.existsSync(publicDir)) {
  server.register(fastifyStatic, {
    root: publicDir,
    prefix: '/',
    setHeaders: (res: any, pathName: string) => {
      // Never cache HTML, Service Worker, or manifest files
      // Ensures clients immediately pick up new updates on restart/launch
      if (
        pathName.endsWith('.html') ||
        pathName.endsWith('sw.js') ||
        pathName.endsWith('registerSW.js') ||
        pathName.endsWith('.webmanifest')
      ) {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
      } else if (pathName.includes('/assets/')) {
        // Vite hashed bundle assets can be safely cached
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
    },
  });
}

// In-memory cache for fast user validity checks without DB round-trips on every request
const userValidityCache = new Map<number, { valid: boolean; exp: number }>();
const MAX_USER_VALIDITY_CACHE_SIZE = 1000;

function pruneUserValidityCache() {
  if (userValidityCache.size > MAX_USER_VALIDITY_CACHE_SIZE) {
    const now = Date.now();
    for (const [k, v] of userValidityCache.entries()) {
      if (now > v.exp) {
        userValidityCache.delete(k);
      }
    }
    if (userValidityCache.size > MAX_USER_VALIDITY_CACHE_SIZE) {
      let toRemove = userValidityCache.size - Math.floor(MAX_USER_VALIDITY_CACHE_SIZE * 0.8);
      for (const k of userValidityCache.keys()) {
        userValidityCache.delete(k);
        if (--toRemove <= 0) break;
      }
    }
  }
}

export function isUserValid(userId: number): boolean {
  const now = Date.now();
  const cached = userValidityCache.get(userId);
  if (cached && cached.exp > now) return cached.valid;
  const row = db.prepare('SELECT id FROM users WHERE id = ?').get(userId);
  const valid = Boolean(row);
  pruneUserValidityCache();
  userValidityCache.set(userId, { valid, exp: now + 30000 }); // 30s cache
  return valid;
}
export function invalidateUserCache(userId: number) {
  userValidityCache.delete(userId);
}

// Authentication Decorator
server.decorate('authenticate', async (request: any, reply: any) => {
  try {
    await request.jwtVerify();
    const userId = request.user?.id;
    if (!userId || !isUserValid(userId)) {
      return reply.status(401).send({ error: 'Пользователь не найден или сессия недействительна' });
    }
    touchUserActivity(userId);
  } catch (err) {
    reply.status(401).send({ error: 'Требуется авторизация' });
  }
});

// Admin check helper
function isAdminUser(user: { id?: number; username?: string } | null | undefined): boolean {
  if (!user || !user.id) return false;
  if (user.id === 1) return true;
  const adminUser = process.env.ADMIN_USER;
  if (adminUser) {
    if (String(user.id) === adminUser || user.username === adminUser) return true;
  }
  return false;
}

function isAdmin(req: any): boolean {
  return isAdminUser(req?.user);
}

// Host header sanitizer to prevent Host injection vulnerabilities
function getSafeHost(req: any): string {
  const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`).split(',')[0].trim();
  if (/^[a-zA-Z0-9.:-]+$/.test(rawHost)) {
    return rawHost;
  }
  return `localhost:${PORT}`;
}

function getSafeProto(req: any): string {
  const rawProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  if (rawProto === 'https' || rawProto === 'http') return rawProto;
  return req.raw?.socket?.encrypted ? 'https' : 'http';
}

// Strip internal server paths before returning track to client
function sanitizeTrackForClient(track: any) {
  if (!track) return track;
  const { file_path, ...safe } = track;
  return safe;
}

// ----------------- AUTH ROUTES -----------------
server.post('/api/auth/register', async (req: any, reply: any) => {
  const clientIp = req.ip || req.raw?.socket?.remoteAddress || 'unknown';
  const limitCheck = consumeRateLimit(`reg:::${clientIp}`, 10, 60000);
  if (limitCheck.blocked) {
    return reply.status(429).send({ error: `Слишком много запросов. Подождите ${limitCheck.retryAfterSec || 60} сек.` });
  }

  const body = req.body || {};
  const { username, password, confirm_password, display_name, email } = body;
  if (!username || !password) {
    return reply.status(400).send({ error: 'Логин и пароль обязательны' });
  }

  if (confirm_password && password !== confirm_password) {
    return reply.status(400).send({ error: 'Пароли не совпадают' });
  }

  const cleanUser = String(username).trim();
  if (cleanUser.length < 2 || cleanUser.length > 64) {
    return reply.status(400).send({ error: 'Логин должен содержать от 2 до 64 символов' });
  }
  if (!/^[a-zA-Z0-9_.@-]+$/.test(cleanUser)) {
    return reply.status(400).send({ error: 'Логин содержит недопустимые символы (разрешены буквы, цифры, _, ., @, -)' });
  }

  const cleanPass = String(password);
  if (cleanPass.length < 4 || cleanPass.length > 128) {
    return reply.status(400).send({ error: 'Пароль должен содержать от 4 до 128 символов' });
  }

  const resolvedEmail = email ? String(email).trim().slice(0, 120) : (cleanUser.includes('@') ? cleanUser.slice(0, 120) : null);
  const cleanDisplayName = display_name ? String(display_name).trim().slice(0, 100) : cleanUser;

  const existing = db.prepare(`
    SELECT id FROM users 
    WHERE username = ? 
       OR (email IS NOT NULL AND email = ?)
       OR (email IS NOT NULL AND email = ?)
  `).get(cleanUser, cleanUser, resolvedEmail || '');

  if (existing) {
    return reply.status(400).send({ error: 'Пользователь с таким логином или email уже существует' });
  }

  // Non-blocking async bcrypt hash (protects Node.js Event Loop from audio stutter)
  const passwordHash = await bcrypt.hash(cleanPass, 10);
  const info = db.prepare(`
    INSERT INTO users (username, password_hash, display_name, email)
    VALUES (?, ?, ?, ?)
  `).run(cleanUser, passwordHash, cleanDisplayName, resolvedEmail);

  const userId = Number(info.lastInsertRowid);
  touchUserActivity(userId, true);
  const countRow: any = db.prepare('SELECT COUNT(*) as cnt FROM users').get();
  const totalUsers = countRow?.cnt || 1;

  // Check and notify if users >= 5
  checkAndNotifyUserLimit(totalUsers).catch(() => {});

  const token = server.jwt.sign({ id: userId, username: cleanUser }, { expiresIn: '30d' });
  return {
    token,
    user: {
      id: userId,
      username: cleanUser,
      display_name: cleanDisplayName,
      email: resolvedEmail,
      is_admin: isAdminUser({ id: userId, username: cleanUser }),
    }
  };
});

server.post('/api/auth/login', async (req: any, reply: any) => {
  const clientIp = req.ip || req.raw?.socket?.remoteAddress || 'unknown';
  const ipCheck = consumeRateLimit(`login_ip:::${clientIp}`, 20, 60000);
  if (ipCheck.blocked) {
    return reply.status(429).send({
      error: `Слишком много попыток входа с вашего IP. Попробуйте снова через ${ipCheck.retryAfterSec || 60} сек.`
    });
  }

  const body = req.body || {};
  const { username, password } = body;
  const cleanIdentifier = String(username || '').trim().slice(0, 120);
  if (!cleanIdentifier || typeof password !== 'string' || password.length > 128) {
    return reply.status(400).send({ error: 'Неверный логин или пароль' });
  }

  const userRateKey = `login_user:::${cleanIdentifier.toLowerCase()}`;
  const userCheck = isRateLimited(userRateKey);
  if (userCheck.blocked) {
    return reply.status(429).send({
      error: `Слишком много неудачных попыток входа для этого аккаунта. Попробуйте снова через ${userCheck.retryAfterSec || 300} сек.`
    });
  }

  const user: any = db.prepare('SELECT * FROM users WHERE username = ? OR email = ?').get(cleanIdentifier, cleanIdentifier);

  const isMatch = user && (await bcrypt.compare(password, user.password_hash));
  if (!isMatch) {
    recordFailedAttempt(userRateKey, 5, 60000, 300000);
    return reply.status(401).send({ error: 'Неверный логин или пароль' });
  }

  resetRateLimit(userRateKey);
  touchUserActivity(user.id, true);

  const token = server.jwt.sign({ id: user.id, username: user.username }, { expiresIn: '30d' });
  const settings = getUserSettings(user.id);
  return {
    token,
    user: {
      id: user.id,
      username: user.username,
      display_name: user.display_name,
      email: user.email,
      is_admin: isAdminUser({ id: user.id, username: user.username }),
      settings,
    }
  };
});

function getUserSettings(userId: number): Record<string, string> {
  try {
    const rows: any[] = db.prepare('SELECT key, value FROM user_settings WHERE user_id = ?').all(userId);
    const settings: Record<string, string> = {};
    for (const r of rows) settings[r.key] = r.value;
    return settings;
  } catch (_) {
    return {};
  }
}

server.get('/api/auth/me', { preHandler: [(server as any).authenticate] }, async (req: any) => {
  const user: any = db.prepare('SELECT id, username, display_name, created_at FROM users WHERE id = ?').get(req.user.id);
  if (!user) return { user: null };
  const settings = getUserSettings(req.user.id);
  return { user: { ...user, is_admin: isAdminUser(user), settings } };
});

// Unified cold-start bootstrap endpoint: replaces 5 sequential/parallel startup RTTs with 1 RTT
server.post('/api/bootstrap', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  const userId = req.user.id;
  const limitCheck = consumeRateLimit('bootstrap:' + userId, 30, 60000);
  if (limitCheck.blocked) {
    return reply.status(429).send({ error: `Слишком много запросов. Подождите ${limitCheck.retryAfterSec || 60} сек.` });
  }

  const body = req.body || {};
  const clientPlaylistsVersion = typeof body.playlistsVersion === 'string' ? body.playlistsVersion : '';
  const clientLikesVersion = typeof body.likesVersion === 'string' ? body.likesVersion : '';
  const clientDailyMixesVersion = typeof body.dailyMixesVersion === 'string' ? body.dailyMixesVersion : '';

  const userRow: any = db.prepare('SELECT id, username, display_name, created_at FROM users WHERE id = ?').get(userId);
  if (!userRow) {
    return reply.status(401).send({ error: 'Пользователь не найден или сессия недействительна' });
  }
  const settings = getUserSettings(userId);
  const user = { ...userRow, is_admin: isAdminUser(userRow), settings };

  // 1. Playlists list + version check
  const blVer = getUserBlacklistVersion(userId);
  const rawPlaylists: any[] = db.prepare(`
    SELECT p.*, COUNT(pt.track_id) as track_count, COALESCE(MAX(pt.position), 0) as max_pos, COALESCE(MAX(pt.added_at), '') as max_added
    FROM playlists p
    LEFT JOIN playlist_tracks pt ON p.id = pt.playlist_id
    WHERE p.user_id = ?
      AND p.deleted_at IS NULL
      AND COALESCE(p.is_daily_mix, 0) = 0
      AND LOWER(p.name) NOT LIKE '%daily mix%'
      AND LOWER(p.name) NOT LIKE '%микс дня%'
      AND LOWER(p.name) NOT LIKE '%ежедневный микс%'
    GROUP BY p.id
    ORDER BY p.created_at DESC
  `).all(userId);

  const mappedPlaylists = rawPlaylists.map((p) => ({
    ...p,
    version: `v_${p.id}_${p.track_count || 0}_${p.max_pos || 0}_${p.max_added || ''}_${p.name}_${p.cover_url || ''}_${blVer}`,
  }));
  const listSeed = `playlists:${userId}:${blVer}:${mappedPlaylists
    .map((p) => `${p.version}|${p.description || ''}|${p.created_at || ''}`)
    .join(';')}`;
  const playlistsVersion = `v_pl_${crypto.createHash('sha256').update(listSeed).digest('hex').slice(0, 20)}`;

  const playlistsPayload =
    clientPlaylistsVersion && clientPlaylistsVersion === playlistsVersion
      ? { upToDate: true, version: playlistsVersion }
      : { upToDate: false, version: playlistsVersion, items: mappedPlaylists };

  // 2. Trash count
  purgeExpiredTrashedPlaylists(userId);
  const trashCountRow: any = db.prepare(`
    SELECT COUNT(*) as cnt
    FROM playlists
    WHERE user_id = ? AND deleted_at IS NOT NULL AND COALESCE(is_daily_mix, 0) = 0
  `).get(userId);
  const trashCount = Number(trashCountRow?.cnt) || 0;

  // 3. Liked songs + version check (skip full tracks scan if up to date)
  const likeStats: any = db.prepare(`
    SELECT COUNT(*) as count,
           COALESCE(MAX(lt.created_at), '') as maxAdded,
           COALESCE(TOTAL(lt.track_id), 0) as idSum,
           COALESCE(SUM(CASE WHEN t.file_path IS NOT NULL AND t.file_path != '' THEN 1 ELSE 0 END), 0) as dlCount
    FROM liked_tracks lt
    JOIN tracks t ON lt.track_id = t.id
    WHERE lt.user_id = ?
  `).get(userId);
  const likesVersion = `v_likes_${userId}_${Number(likeStats?.count) || 0}_${Math.round(Number(likeStats?.idSum) || 0)}_${String(likeStats?.maxAdded || '')}_${blVer}_${Number(likeStats?.dlCount) || 0}`;

  let likesPayload: any;
  if (clientLikesVersion && clientLikesVersion === likesVersion) {
    likesPayload = { upToDate: true, version: likesVersion };
  } else {
    const rawLikes: any[] = db.prepare(`
      SELECT t.id, t.spotify_id, t.title, t.artist, t.album, t.duration_ms, t.cover_url, lt.created_at as added_at,
             CASE WHEN t.file_path IS NOT NULL AND t.file_path != '' THEN 1 ELSE 0 END as is_downloaded
      FROM liked_tracks lt
      JOIN tracks t ON lt.track_id = t.id
      WHERE lt.user_id = ?
      ORDER BY lt.created_at DESC
    `).all(userId) as any[];
    const validLikes = filterBlacklistedTracksForUser(userId, rawLikes);
    likesPayload = { upToDate: false, version: likesVersion, tracks: validLikes };
  }

  // 4. Daily Mixes (best-effort; never fails whole bootstrap if generation throws)
  let dailyMixesPayload: any = { upToDate: true, version: clientDailyMixesVersion || '' };
  try {
    const clientTz = validateClientTimezone(req.headers['x-timezone']);
    if (clientTz) {
      try {
        db.prepare('UPDATE users SET timezone = ? WHERE id = ? AND (timezone IS NULL OR timezone != ?)').run(
          clientTz,
          userId,
          clientTz
        );
      } catch (_) {}
    }
    const mixes = await getOrGenerateDailyMixes(userId, false, clientTz);
    const dmSeed = `daily_mixes:${userId}:${mixes
      .map((m: any) =>
        [
          m.id,
          m.name || '',
          m.cover_url || '',
          m.track_count || 0,
          m.daily_mix_date || '',
          m.activeJob?.id || '',
          m.activeJob?.status || '',
          m.activeJob?.downloaded_tracks || 0,
          m.activeJob?.total_tracks || 0,
          m.activeJob?.current_track || '',
        ].join('|')
      )
      .join(';')}`;
    const dailyMixesVersion = `v_dm_${crypto.createHash('sha256').update(dmSeed).digest('hex').slice(0, 20)}`;
    dailyMixesPayload =
      clientDailyMixesVersion && clientDailyMixesVersion === dailyMixesVersion
        ? { upToDate: true, version: dailyMixesVersion }
        : { upToDate: false, version: dailyMixesVersion, items: mixes };
  } catch (dmErr: any) {
    console.warn('[Bootstrap] Daily mixes skipped:', dmErr?.message || dmErr);
  }

  return {
    user,
    trashCount,
    playlists: playlistsPayload,
    likes: likesPayload,
    dailyMixes: dailyMixesPayload,
  };
});

server.get('/api/user/settings', { preHandler: [(server as any).authenticate] }, async (req: any) => {
  const settings = getUserSettings(req.user.id);
  return { settings };
});

server.put('/api/user/settings', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  const userId = req.user.id;
  const limitCheck = consumeRateLimit('user_settings:' + userId, 30, 60000);
  if (limitCheck.blocked) {
    return reply.status(429).send({ error: `Слишком много запросов на обновление настроек. Подождите ${limitCheck.retryAfterSec || 60} сек.` });
  }

  const body = req.body || {};
  const upsert = db.prepare(`
    INSERT INTO user_settings (user_id, key, value, updated_at)
    VALUES (?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
  `);

  const countRow: any = db.prepare('SELECT COUNT(*) as count FROM user_settings WHERE user_id = ?').get(userId);
  let currentKeyCount = countRow?.count || 0;

  const saveItem = (k: string, v: any) => {
    if (typeof k !== 'string' || !/^[a-zA-Z0-9_.-]{1,64}$/.test(k)) {
      return;
    }
    let valStr: string;
    if (v === undefined || v === null) {
      valStr = '';
    } else if (typeof v === 'string') {
      valStr = v;
    } else {
      try {
        valStr = JSON.stringify(v) ?? '';
      } catch {
        valStr = '';
      }
    }
    if (valStr.length > 4096) {
      valStr = valStr.slice(0, 4096);
    }

    const exists = db.prepare('SELECT 1 FROM user_settings WHERE user_id = ? AND key = ?').get(userId, k);
    if (!exists) {
      if (currentKeyCount >= 200) return;
      currentKeyCount++;
    }
    upsert.run(userId, k, valStr);
  };

  const saveManyTx = db.transaction((entries: [string, any][]) => {
    // Restrict to max 50 keys in a single update
    for (const [k, v] of entries.slice(0, 50)) {
      saveItem(k, v);
    }
  });

  if (body.key !== undefined && body.value !== undefined) {
    saveItem(body.key, body.value);
  } else if (body.settings && typeof body.settings === 'object') {
    saveManyTx(Object.entries(body.settings));
  } else if (typeof body === 'object') {
    saveManyTx(Object.entries(body));
  }

  const settings = getUserSettings(userId);
  try {
    broadcastToUser(userId, { type: 'SETTINGS_UPDATED', settings });
  } catch (_) {}

  return { success: true, settings };
});

const handleProfileUpdate = async (req: any, reply: any) => {
  const limitCheck = consumeRateLimit('profile_upd:' + req.user.id, 10, 60000);
  if (limitCheck.blocked) {
    return reply.status(429).send({ error: `Слишком много запросов на обновление профиля. Подождите ${limitCheck.retryAfterSec || 60} сек.` });
  }

  const body = req.body || {};
  const displayName = body.display_name || body.displayName;
  if (!displayName || typeof displayName !== 'string' || !displayName.trim()) {
    return reply.status(400).send({ error: 'Имя не может быть пустым' });
  }
  const clean = displayName.trim().slice(0, 100);
  db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(clean, req.user.id);
  return { success: true, display_name: clean };
};

server.put('/api/auth/profile', { preHandler: [(server as any).authenticate] }, handleProfileUpdate);
server.put('/api/user/profile', { preHandler: [(server as any).authenticate] }, handleProfileUpdate);

const handlePasswordUpdate = async (req: any, reply: any) => {
  const rateKey = `pwd_action:${req.user.id}`;
  const limitCheck = isRateLimited(rateKey);
  if (limitCheck.blocked) {
    return reply.status(429).send({
      error: `Слишком много неудачных попыток. Попробуйте снова через ${limitCheck.retryAfterSec || 60} сек.`
    });
  }

  const body = req.body || {};
  const currentPassword = body.current_password || body.currentPassword;
  const newPassword = body.new_password || body.newPassword;

  if (typeof currentPassword !== 'string' || currentPassword.length > 128) {
    return reply.status(400).send({ error: 'Текущий пароль указан неверно' });
  }
  if (!newPassword || typeof newPassword !== 'string' || newPassword.length < 4 || newPassword.length > 128) {
    return reply.status(400).send({ error: 'Новый пароль должен содержать от 4 до 128 символов' });
  }

  const user: any = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!user || !(await bcrypt.compare(currentPassword, user.password_hash))) {
    recordFailedAttempt(rateKey, 5);
    return reply.status(400).send({ error: 'Текущий пароль указан неверно' });
  }

  resetRateLimit(rateKey);
  const newHash = await bcrypt.hash(newPassword, 10);
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(newHash, req.user.id);
  return { success: true, message: 'Пароль успешно обновлен' };
};

server.put('/api/auth/password', { preHandler: [(server as any).authenticate] }, handlePasswordUpdate);
server.put('/api/user/password', { preHandler: [(server as any).authenticate] }, handlePasswordUpdate);

const handleAccountDelete = async (req: any, reply: any) => {
  const rateKey = `pwd_action:${req.user.id}`;
  const limitCheck = isRateLimited(rateKey);
  if (limitCheck.blocked) {
    return reply.status(429).send({
      error: `Слишком много неудачных попыток. Попробуйте снова через ${limitCheck.retryAfterSec || 60} сек.`
    });
  }

  const body = req.body || {};
  const password = body.password;
  if (typeof password !== 'string' || password.length > 128) {
    return reply.status(400).send({ error: 'Неверный пароль. Удаление отменено.' });
  }

  const user: any = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    recordFailedAttempt(rateKey, 5);
    return reply.status(400).send({ error: 'Неверный пароль. Удаление отменено.' });
  }

  resetRateLimit(rateKey);
  invalidateUserCache(req.user.id);
  invalidateUserBlacklistCache(req.user.id);
  invalidateUserRecCache(req.user.id);
  terminateUserSessions(req.user.id);

  try {
    cancelUserDownloads(req.user.id);
    const userPlaylists: any[] = db.prepare('SELECT id FROM playlists WHERE user_id = ?').all(req.user.id);
    const playlistIds = userPlaylists.map((pl: any) => pl.id);
    if (playlistIds.length > 0) {
      try { cancelPlaylistDownloads(playlistIds); } catch (_) {}
    }
    for (const pl of userPlaylists) {
      const coverPath = path.join(process.cwd(), 'data', 'covers', `playlist_${pl.id}.jpg`);
      if (fs.existsSync(coverPath)) {
        try { fs.unlinkSync(coverPath); } catch (_) {}
      }
    }
  } catch (_) {}

  clearUserActivityCache(req.user.id);
  db.prepare('DELETE FROM download_jobs WHERE user_id = ?').run(req.user.id);
  db.prepare('DELETE FROM users WHERE id = ?').run(req.user.id);
  return { success: true, message: 'Аккаунт успешно удален' };
};

server.delete('/api/auth/account', { preHandler: [(server as any).authenticate] }, handleAccountDelete);
server.delete('/api/user/account', { preHandler: [(server as any).authenticate] }, handleAccountDelete);

// ----------------- BACKUP & RESTORE -----------------
server.get('/api/user/library/backup', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  const limitCheck = consumeRateLimit('user_backup:' + req.user.id, 5, 60000);
  if (limitCheck.blocked) {
    return reply.status(429).send({ error: `Слишком много запросов на создание резервной копии. Подождите ${limitCheck.retryAfterSec || 60} сек.` });
  }

  const userId = req.user.id;
  const user: any = db.prepare('SELECT username, display_name, timezone FROM users WHERE id = ?').get(userId);

  const likedTracks: any[] = db.prepare(`
    SELECT t.title, t.artist, t.album, t.duration_ms, t.spotify_id, t.cover_url
    FROM liked_tracks lt
    JOIN tracks t ON lt.track_id = t.id
    WHERE lt.user_id = ?
    ORDER BY lt.created_at ASC
  `).all(userId);

  const customPlaylists: any[] = db.prepare(`
    SELECT id, name, description, cover_url, spotify_id, is_daily_mix, daily_mix_date
    FROM playlists
    WHERE user_id = ? AND deleted_at IS NULL
    ORDER BY id ASC
  `).all(userId);

  // Single JOIN query for all user playlist tracks to eliminate N+1 queries
  const allPlaylistTracks: any[] = db.prepare(`
    SELECT pt.playlist_id, t.title, t.artist, t.album, t.duration_ms, t.spotify_id, t.cover_url, pt.position
    FROM playlist_tracks pt
    JOIN tracks t ON pt.track_id = t.id
    JOIN playlists p ON pt.playlist_id = p.id
    WHERE p.user_id = ? AND p.deleted_at IS NULL
    ORDER BY pt.playlist_id, pt.position ASC
  `).all(userId);

  const tracksByPlaylistId = new Map<number, any[]>();
  for (const tr of allPlaylistTracks) {
    let list = tracksByPlaylistId.get(tr.playlist_id);
    if (!list) {
      list = [];
      tracksByPlaylistId.set(tr.playlist_id, list);
    }
    list.push({
      title: tr.title,
      artist: tr.artist,
      album: tr.album,
      duration_ms: tr.duration_ms,
      spotify_id: tr.spotify_id,
      cover_url: tr.cover_url,
      position: tr.position
    });
  }

  const playlistsWithTracks = customPlaylists.map((pl) => ({
    name: pl.name,
    description: pl.description,
    cover_url: pl.cover_url,
    spotify_id: pl.spotify_id,
    is_daily_mix: pl.is_daily_mix,
    daily_mix_date: pl.daily_mix_date,
    tracks: tracksByPlaylistId.get(pl.id) || [],
  }));

  const blacklist: any[] = db.prepare(`
    SELECT title, artist, spotify_id FROM blacklist WHERE user_id = ?
  `).all(userId);

  return {
    version: '1.0',
    exportedAt: new Date().toISOString(),
    user: {
      username: user?.username,
      display_name: user?.display_name,
      timezone: user?.timezone,
    },
    likedTracks,
    playlists: playlistsWithTracks,
    blacklist,
  };
});

server.post('/api/user/library/restore', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  const limitCheck = consumeRateLimit('lib_restore:' + req.user.id, 3, 60000);
  if (limitCheck.blocked) {
    return reply.status(429).send({ error: `Слишком много запросов на восстановление библиотеки. Подождите ${limitCheck.retryAfterSec || 60} сек.` });
  }

  const userId = req.user.id;
  const payload = req.body;
  if (!payload || typeof payload !== 'object' || (!Array.isArray(payload.playlists) && !Array.isArray(payload.likedTracks) && !Array.isArray(payload.blacklist))) {
    return reply.status(400).send({ error: 'Неверный формат файла резервной копии' });
  }

  let restoredLikes = 0;
  let restoredPlaylists = 0;
  let restoredTracks = 0;
  let restoredBlacklist = 0;

  // Prepare reusable statements outside loops
  const findTrackStmt = db.prepare(`
    SELECT id FROM tracks 
    WHERE (spotify_id IS NOT NULL AND spotify_id = ?) 
       OR (LOWER(title) = LOWER(?) AND LOWER(artist) = LOWER(?))
    LIMIT 1
  `);
  const insertLikeStmt = db.prepare('INSERT OR IGNORE INTO liked_tracks (user_id, track_id) VALUES (?, ?)');
  const insertPlStmt = db.prepare(`
    INSERT INTO playlists (user_id, name, description, cover_url, spotify_id, is_daily_mix, daily_mix_date)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const insertPlTrackStmt = db.prepare('INSERT OR IGNORE INTO playlist_tracks (playlist_id, track_id, position) VALUES (?, ?, ?)');
  const insertBlStmt = db.prepare('INSERT OR IGNORE INTO blacklist (user_id, title, artist, spotify_id) VALUES (?, ?, ?, ?)');

  // Execute all restores inside an atomic transaction
  const restoreTx = db.transaction(() => {
    // 1. Restore Liked Tracks (cap at 2000)
    if (Array.isArray(payload.likedTracks)) {
      for (const t of payload.likedTracks.slice(0, 2000)) {
        if (!t || !t.title || !t.artist) continue;
        const spId = t.spotify_id ? String(t.spotify_id).slice(0, 64) : '';
        const title = String(t.title).slice(0, 200);
        const artist = String(t.artist).slice(0, 200);
        const trackRow: any = findTrackStmt.get(spId, title, artist);
        if (trackRow) {
          insertLikeStmt.run(userId, trackRow.id);
          restoredLikes++;
        }
      }
    }

    // 2. Restore Playlists (cap at 50 playlists, 1000 tracks per playlist)
    if (Array.isArray(payload.playlists)) {
      for (const pl of payload.playlists.slice(0, 50)) {
        if (!pl || !pl.name) continue;
        const name = String(pl.name).trim().slice(0, 100);
        if (!name) continue;
        const lName = name.toLowerCase();
        if (
          lName === 'любимые треки' || 
          lName === 'liked songs' || 
          lName.includes('daily mix') || 
          lName.includes('микс дня') || 
          lName.includes('ежедневный микс')
        ) continue;
        const description = pl.description ? String(pl.description).trim().slice(0, 500) : '';

        let safeCoverUrl: string | null = null;
        if (typeof pl.cover_url === 'string') {
          const c = pl.cover_url.trim();
          if (c.startsWith('https://') || c.startsWith('http://') || c.startsWith('/api/')) {
            safeCoverUrl = c.slice(0, 2048);
          }
        }

        const spotifyId = pl.spotify_id ? String(pl.spotify_id).slice(0, 64) : null;
        const info = insertPlStmt.run(
          userId,
          name,
          description,
          safeCoverUrl,
          spotifyId,
          0,
          null
        );
        const newPlaylistId = Number(info.lastInsertRowid);
        restoredPlaylists++;

        if (Array.isArray(pl.tracks)) {
          let pos = 0;
          for (const t of pl.tracks.slice(0, 1000)) {
            if (!t || !t.title || !t.artist) continue;
            const spId = t.spotify_id ? String(t.spotify_id).slice(0, 64) : '';
            const title = String(t.title).slice(0, 200);
            const artist = String(t.artist).slice(0, 200);
            const trackRow: any = findTrackStmt.get(spId, title, artist);
            if (trackRow) {
              insertPlTrackStmt.run(newPlaylistId, trackRow.id, pos++);
              restoredTracks++;
            }
          }
        }
      }
    }

    // 3. Restore Blacklist (cap at 500)
    if (Array.isArray(payload.blacklist)) {
      for (const b of payload.blacklist.slice(0, 500)) {
        if (b && b.title && b.artist) {
          const title = String(b.title).trim().slice(0, 200);
          const artist = String(b.artist).trim().slice(0, 200);
          const spId = b.spotify_id ? String(b.spotify_id).trim().slice(0, 64) : null;
          insertBlStmt.run(userId, title, artist, spId);
          restoredBlacklist++;
        }
      }
    }
  });

  restoreTx();

  invalidateUserBlacklistCache(userId);
  invalidateUserRecCache(userId);
  broadcastToUser(userId, { type: 'LIKES_UPDATED' });
  broadcastToUser(userId, { type: 'PLAYLISTS_UPDATED' });

  return {
    success: true,
    message: `Успешно восстановлено: ${restoredLikes} лайков, ${restoredPlaylists} плейлистов (${restoredTracks} треков)`,
    stats: { restoredLikes, restoredPlaylists, restoredTracks, restoredBlacklist }
  };
});

// ----------------- AUDIO STREAMING (High-Performance WAN Stream & Caching) -----------------
const STREAM_HIGH_WATER_MARK = 64 * 1024;
const STREAM_EXPOSE_HEADERS =
  'Content-Range, Content-Length, Accept-Ranges, ETag, Cache-Control, X-Stream-Partial, X-Stream-Quality, X-Transcode-Cache, X-ID3-Stripped, X-Audio-Duration';

function inferAudioContentType(filePath: string): string {
  const cleanExtPath = filePath.endsWith('.part') ? filePath.slice(0, -5) : filePath;
  const ext = path.extname(cleanExtPath).toLowerCase();
  if (ext === '.m4a' || ext === '.aac') return 'audio/mp4';
  if (ext === '.ogg' || ext === '.opus') return 'audio/ogg';
  if (ext === '.webm') return 'audio/webm';
  if (ext === '.flac') return 'audio/flac';
  return 'audio/mpeg';
}

function serveAudioFileWithRanges(
  req: any,
  reply: any,
  opts: {
    filePath: string;
    stat: fs.Stats;
    contentType: string;
    etag: string;
    cleanEtag: string;
    audioOffset: number;
    isPartialStream: boolean;
    extraHeaders?: Record<string, string>;
  }
) {
  const { filePath, stat, contentType, etag, cleanEtag, audioOffset, isPartialStream, extraHeaders } = opts;
  const virtualTotal = Math.max(0, stat.size - audioOffset);
  if (virtualTotal <= 0) {
    return reply.status(404).send({ error: 'Аудиофайл не найден' });
  }

  const clientEtag = (req.headers['if-none-match'] || '').replace(/^W\//, '').replace(/^"|"$/g, '').trim();
  if (!isPartialStream && clientEtag && (clientEtag === cleanEtag || clientEtag === '*')) {
    return reply.status(304).send();
  }

  const baseHeaders: Record<string, any> = {
    'Content-Type': contentType,
    'Accept-Ranges': 'bytes',
    'Cache-Control': isPartialStream ? 'no-store' : 'public, max-age=86400, stale-while-revalidate=604800',
    'ETag': etag,
    'Last-Modified': stat.mtime.toUTCString(),
    'Connection': 'keep-alive',
    'Timing-Allow-Origin': '*',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Range, Content-Range, Accept-Ranges, Cache-Control',
    'Access-Control-Expose-Headers': STREAM_EXPOSE_HEADERS,
    ...(extraHeaders || {}),
  };
  if (isPartialStream) {
    baseHeaders['X-Stream-Partial'] = '1';
  }

  const range = req.headers.range;
  if (range) {
    const parts = String(range).replace(/bytes=/, '').split('-');
    const partialstart = parts[0];
    const partialend = parts[1];

    let start: number;
    let end: number;
    if (partialstart === '' && partialend) {
      const suffixLen = parseInt(partialend, 10);
      start = isNaN(suffixLen) || suffixLen <= 0 ? 0 : Math.max(0, virtualTotal - suffixLen);
      end = virtualTotal - 1;
    } else {
      start = parseInt(partialstart, 10);
      if (isNaN(start) || start < 0) start = 0;
      end = partialend ? parseInt(partialend, 10) : virtualTotal - 1;
      if (isNaN(end) || end >= virtualTotal) end = virtualTotal - 1;
    }

    if (start > end || start >= virtualTotal) {
      reply.status(416);
      reply.headers({ 'Content-Range': `bytes */${virtualTotal}` });
      return reply.send();
    }

    const chunksize = (end - start) + 1;
    const fileStream = fs.createReadStream(filePath, {
      start: audioOffset + start,
      end: audioOffset + end,
      highWaterMark: STREAM_HIGH_WATER_MARK,
    });

    req.raw.on('close', () => {
      fileStream.destroy();
    });

    reply.status(206);
    reply.headers({
      ...baseHeaders,
      'Content-Range': `bytes ${start}-${end}/${virtualTotal}`,
      'Content-Length': chunksize,
    });
    return reply.send(fileStream);
  }

  const streamOpts: any = { highWaterMark: STREAM_HIGH_WATER_MARK };
  if (audioOffset > 0) {
    streamOpts.start = audioOffset;
  }
  const fileStream = fs.createReadStream(filePath, streamOpts);

  req.raw.on('close', () => {
    fileStream.destroy();
  });

  reply.status(200);
  reply.headers({
    ...baseHeaders,
    'Content-Length': virtualTotal,
  });
  return reply.send(fileStream);
}

// Dedicated lightweight HEAD route: instant 0ms validation for PWA ETag / Content-Length
server.head('/api/stream/:trackId', { config: { compress: false } }, async (req: any, reply: any) => {
  const trackId = Number(req.params.trackId);
  if (!trackId || !Number.isInteger(trackId) || trackId <= 0) {
    return reply.status(400).send({ error: 'Некорректный ID трека' });
  }
  const track: any = db.prepare('SELECT file_path FROM tracks WHERE id = ?').get(trackId);
  if (!track || !track.file_path) {
    return reply.status(404).send();
  }

  const filePath = track.file_path;
  const resolvedPath = path.resolve(filePath);
  const resolvedMusicDir = path.resolve(MUSIC_DIR);
  if (!resolvedPath.startsWith(resolvedMusicDir + path.sep) && resolvedPath !== resolvedMusicDir) {
    return reply.status(403).send();
  }

  try {
    const stat = await fs.promises.stat(filePath);
    const quality: StreamQuality = parseStreamQuality(req.query?.q);
    const format: StreamFormat = parseStreamFormat(req.query?.fmt);
    const stripId3 = req.query?.stripId3 === '1';

    if (quality !== 'original') {
      const cached = await getCachedTranscodePath(trackId, stat.mtimeMs, quality, format);
      const contentType = getTranscodeContentType(format);
      if (cached) {
        const cleanEtag = `track-${trackId}-${quality}-${format}-${Math.floor(stat.mtimeMs)}-${cached.stat.size}`;
        const etag = `W/"${cleanEtag}"`;
        const clientEtag = (req.headers['if-none-match'] || '').replace(/^W\//, '').replace(/^"|"$/g, '').trim();
        if (clientEtag && (clientEtag === cleanEtag || clientEtag === '*')) {
          return reply.status(304).send();
        }
        reply.status(200).headers({
          'Content-Type': contentType,
          'Accept-Ranges': 'bytes',
          'Content-Length': cached.stat.size,
          'ETag': etag,
          'Last-Modified': cached.stat.mtime.toUTCString(),
          'Cache-Control': 'public, max-age=86400, stale-while-revalidate=604800',
          'Connection': 'keep-alive',
          'Timing-Allow-Origin': '*',
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': 'Range, Content-Range, Accept-Ranges, Cache-Control',
          'Access-Control-Expose-Headers': STREAM_EXPOSE_HEADERS,
          'X-Stream-Quality': quality,
          'X-Transcode-Cache': 'hit',
        });
        return reply.send();
      }

      reply.status(200).headers({
        'Content-Type': contentType,
        'Cache-Control': 'no-store',
        'Connection': 'keep-alive',
        'Timing-Allow-Origin': '*',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Range, Content-Range, Accept-Ranges, Cache-Control',
        'Access-Control-Expose-Headers': STREAM_EXPOSE_HEADERS,
        'X-Stream-Quality': quality,
        'X-Transcode-Cache': 'miss',
      });
      return reply.send();
    }

    const total = stat.size;
    const audioOffset = stripId3 ? await getCachedMp3Offset(trackId, filePath, stat) : 0;
    const virtualTotal = Math.max(0, total - audioOffset);
    const contentType = inferAudioContentType(filePath);

    const cleanEtag = audioOffset > 0
      ? `track-${trackId}-s-${stat.mtimeMs}-${virtualTotal}`
      : `track-${trackId}-${stat.mtimeMs}-${total}`;
    const etag = `W/"${cleanEtag}"`;
    const lastModified = stat.mtime.toUTCString();

    const clientEtag = (req.headers['if-none-match'] || '').replace(/^W\//, '').replace(/^"|"$/g, '').trim();
    if (clientEtag && (clientEtag === cleanEtag || clientEtag === '*')) {
      return reply.status(304).send();
    }

    const headers: Record<string, any> = {
      'Content-Type': contentType,
      'Accept-Ranges': 'bytes',
      'Content-Length': virtualTotal,
      'ETag': etag,
      'Last-Modified': lastModified,
      'Cache-Control': 'public, max-age=86400, stale-while-revalidate=604800',
      'Connection': 'keep-alive',
      'Timing-Allow-Origin': '*',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Range, Content-Range, Accept-Ranges, Cache-Control',
      'Access-Control-Expose-Headers': STREAM_EXPOSE_HEADERS,
      'X-Stream-Quality': 'original',
    };
    if (audioOffset > 0) {
      headers['X-ID3-Stripped'] = String(audioOffset);
    }

    reply.status(200).headers(headers);
    return reply.send();
  } catch (_) {
    return reply.status(404).send();
  }
});

server.get('/api/stream/:trackId', { config: { compress: false } }, async (req: any, reply: any) => {
  // Optimize TCP socket for real-time low-latency audio transmission over WAN
  if (req.raw.socket) {
    try {
      req.raw.socket.setNoDelay(true); // Disable Nagle's algorithm for instant chunk transmission
      req.raw.socket.setKeepAlive(true, 30000);
    } catch (_) {}
  }

  const trackId = Number(req.params.trackId);
  if (!trackId || !Number.isInteger(trackId) || trackId <= 0) {
    return reply.status(400).send({ error: 'Некорректный ID трека' });
  }
  const track: any = db.prepare('SELECT id, title, artist, file_path, duration_ms FROM tracks WHERE id = ?').get(trackId);
  if (!track) {
    return reply.status(404).send({ error: 'Трек не найден' });
  }

  let filePath: string | null = track.file_path || null;
  let isPartialStream = false;

  // If the full track hasn't finished downloading yet, look for a playable partial file on disk or stream Deezer preview
  if (!filePath || !fs.existsSync(filePath)) {
    const targetDir = getSafeArtistDir(track.artist || 'Unknown Artist');
    const safeTitle = sanitizeFilename(track.title || 'track');
    const candidateNames = [
      `${safeTitle}.mp3`,
      `${safeTitle}.m4a`,
      `${safeTitle}.webm`,
      `${safeTitle}.opus`,
      `${safeTitle}.mp3.part`,
      `${safeTitle}.m4a.part`,
      `${safeTitle}.webm.part`,
      `${safeTitle}.opus.part`,
    ];

    filePath = null;
    for (const cname of candidateNames) {
      const cpath = path.join(targetDir, cname);
      if (!isPathInsideMusicDir(cpath)) continue;
      try {
        if (fs.existsSync(cpath)) {
          const st = fs.statSync(cpath);
          if (st.size >= 32 * 1024) {
            filePath = cpath;
            isPartialStream = true;
            break;
          }
        }
      } catch (_) {}
    }

    if (!filePath) {
      // Fallback: stream instant Deezer 30s preview while yt-dlp downloads the full track in background
      try {
        const dz = await resolveDeezerTrackInfo(track.artist, track.title);
        if (dz?.preview && typeof dz.preview === 'string' && dz.preview.startsWith('http')) {
          const upstream = await fetch(dz.preview, { signal: AbortSignal.timeout(8000) });
          if (upstream.ok && upstream.body) {
            reply.status(200).headers({
              'Content-Type': 'audio/mpeg',
              'Cache-Control': 'no-store',
              'X-Stream-Partial': '1',
              'Access-Control-Allow-Origin': '*',
              'Access-Control-Expose-Headers': 'X-Stream-Partial',
            });
            return reply.send(upstream.body);
          }
        }
      } catch (_) {}

      return reply.status(404).send({ error: 'Аудиофайл ещё скачивается' });
    }
  }

  const resolvedPath = path.resolve(filePath);
  const resolvedMusicDir = path.resolve(MUSIC_DIR);
  if (!resolvedPath.startsWith(resolvedMusicDir + path.sep) && resolvedPath !== resolvedMusicDir) {
    return reply.status(403).send({ error: 'Доступ запрещен: путь к файлу недопустим' });
  }

  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(filePath);
  } catch (_) {
    return reply.status(404).send({ error: 'Аудиофайл не найден' });
  }

  const quality: StreamQuality = parseStreamQuality(req.query?.q);
  const format: StreamFormat = parseStreamFormat(req.query?.fmt);
  const stripId3 = req.query?.stripId3 === '1';
  const durationSec = Math.max(0, Math.round((Number(track.duration_ms) || 0) / 1000));

  const rawRangeHeader = req.headers.range ? String(req.headers.range).trim() : '';
  const initialRangeMatch = rawRangeHeader.match(/bytes=(\d+)-/);
  const initialRangeStart = initialRangeMatch ? parseInt(initialRangeMatch[1], 10) : 0;
  const initialProbeMatch = rawRangeHeader.match(/^bytes=0-(\d+)$/);
  const isInitialSmallProbe = Boolean(initialProbeMatch && parseInt(initialProbeMatch[1], 10) < 65536);

  if (!isPartialStream && initialRangeStart === 0 && !isInitialSmallProbe) {
    const streamUserId = extractOptionalUserId(req);
    if (quality === 'original') {
      if (streamUserId) {
        updateUserPlaybackContext(streamUserId, {
          lastRemoteQuality: undefined,
          lastRemoteFormat: undefined,
        });
      }
    } else {
      if (streamUserId) {
        updateUserPlaybackContext(streamUserId, {
          lastRemoteQuality: quality,
          lastRemoteFormat: format,
        });
      }
      scheduleStreamLookaheadWarmup(trackId, quality, format, streamUserId);
    }
  }

  // Adaptive transcoded stream for remote connections (excludes partial downloads)
  if (!isPartialStream && quality !== 'original') {
    const contentType = getTranscodeContentType(format);
    const cached = await getCachedTranscodePath(trackId, stat.mtimeMs, quality, format);
    if (cached) {
      touchCacheFile(cached.path);
      const cleanEtag = `track-${trackId}-${quality}-${format}-${Math.floor(stat.mtimeMs)}-${cached.stat.size}`;
      return serveAudioFileWithRanges(req, reply, {
        filePath: cached.path,
        stat: cached.stat,
        contentType,
        etag: `W/"${cleanEtag}"`,
        cleanEtag,
        audioOffset: 0,
        isPartialStream: false,
        extraHeaders: {
          'X-Stream-Quality': quality,
          'X-Transcode-Cache': 'hit',
          ...(durationSec > 0 ? { 'X-Audio-Duration': String(durationSec) } : {}),
        },
      });
    }

    const range = req.headers.range ? String(req.headers.range).trim() : '';
    const midTrackMatch = range.match(/bytes=(\d+)-/);
    const rangeStart = midTrackMatch ? parseInt(midTrackMatch[1], 10) : 0;
    const finiteProbeMatch = range.match(/^bytes=0-(\d+)$/);
    const isSmallProbeRange = Boolean(finiteProbeMatch && parseInt(finiteProbeMatch[1], 10) < 65536);

    if (rangeStart > 0 || isSmallProbeRange) {
      const inFlight = getInFlightTranscodeJob(trackId, stat.mtimeMs, quality, format);
      let waitTimer: NodeJS.Timeout | null = null;
      const completedPath = await Promise.race([
        inFlight
          ? inFlight.promise
          : ensureTranscodedFile(trackId, filePath, stat.mtimeMs, quality, format, 'live'),
        new Promise<null>((resolve) => {
          waitTimer = setTimeout(() => resolve(null), 5000);
        }),
      ]);
      if (waitTimer) clearTimeout(waitTimer);
      if (completedPath) {
        try {
          const cStat = await fs.promises.stat(completedPath);
          touchCacheFile(completedPath);
          const cleanEtag = `track-${trackId}-${quality}-${format}-${Math.floor(stat.mtimeMs)}-${cStat.size}`;
          return serveAudioFileWithRanges(req, reply, {
            filePath: completedPath,
            stat: cStat,
            contentType,
            etag: `W/"${cleanEtag}"`,
            cleanEtag,
            audioOffset: 0,
            isPartialStream: false,
            extraHeaders: {
              'X-Stream-Quality': quality,
              'X-Transcode-Cache': 'hit',
              ...(durationSec > 0 ? { 'X-Audio-Duration': String(durationSec) } : {}),
            },
          });
        } catch (_) {}
      }
    } else if (canStartLiveTranscode()) {
      try {
        const { stream, cleanup } = streamAndCacheTranscode(
          trackId,
          filePath,
          stat.mtimeMs,
          quality,
          format
        );
        const onClientDisconnect = () => {
          if (!reply.raw.writableEnded) {
            cleanup();
          }
        };
        req.raw.on('close', onClientDisconnect);
        reply.raw.on('close', onClientDisconnect);

        reply.status(200);
        reply.headers({
          'Content-Type': contentType,
          'Cache-Control': 'no-store',
          'Connection': 'keep-alive',
          'X-Accel-Buffering': 'no',
          'Timing-Allow-Origin': '*',
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': 'Range, Content-Range, Accept-Ranges, Cache-Control',
          'Access-Control-Expose-Headers': STREAM_EXPOSE_HEADERS,
          'X-Stream-Quality': quality,
          'X-Transcode-Cache': 'live',
          ...(durationSec > 0 ? { 'X-Audio-Duration': String(durationSec) } : {}),
        });
        return reply.send(stream);
      } catch (_) {
        // Fall back to direct original stream if live transcoder cannot start
      }
    }
  }

  // Original / fallback stream (zero-copy ID3v2 skip ONLY when ?stripId3=1 or fallback from remote quality)
  const shouldStripId3 = stripId3 || quality !== 'original';
  const audioOffset = (!isPartialStream && shouldStripId3)
    ? await getCachedMp3Offset(trackId, filePath, stat)
    : 0;
  const virtualTotal = Math.max(0, stat.size - audioOffset);
  const cleanEtag = audioOffset > 0
    ? `track-${trackId}-s-${stat.mtimeMs}-${virtualTotal}`
    : `track-${trackId}-${stat.mtimeMs}-${stat.size}`;

  const extraHeaders: Record<string, string> = {
    'X-Stream-Quality': 'original',
    ...(durationSec > 0 ? { 'X-Audio-Duration': String(durationSec) } : {}),
  };
  if (audioOffset > 0) {
    extraHeaders['X-ID3-Stripped'] = String(audioOffset);
  }

  return serveAudioFileWithRanges(req, reply, {
    filePath,
    stat,
    contentType: inferAudioContentType(filePath),
    etag: `W/"${cleanEtag}"`,
    cleanEtag,
    audioOffset,
    isPartialStream,
    extraHeaders,
  });
});

server.post('/api/stream/prepare', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  const limitCheck = consumeRateLimit('stream_prepare:' + req.user.id, 60, 60000);
  if (limitCheck.blocked) {
    return reply.status(429).send({ error: `Слишком много запросов. Подождите ${limitCheck.retryAfterSec || 60} сек.` });
  }

  const body = req.body || {};
  const rawIds = Array.isArray(body.trackIds) ? body.trackIds : [];
  const quality = parseStreamQuality(body.quality);
  const format = parseStreamFormat(body.format);

  if (quality === 'original' || rawIds.length === 0) {
    return { cached: [], queued: [] };
  }

  const ids: number[] = [];
  for (const val of rawIds) {
    const id = Number(val);
    if (Number.isInteger(id) && id > 0 && !ids.includes(id)) {
      ids.push(id);
      if (ids.length >= 6) break;
    }
  }
  if (ids.length === 0) {
    return { cached: [], queued: [] };
  }

  const placeholders = ids.map(() => '?').join(',');
  const rows = db.prepare(`SELECT id, file_path FROM tracks WHERE id IN (${placeholders})`).all(...ids) as any[];
  const byId = new Map<number, string>();
  for (const r of rows) {
    if (r?.id && r?.file_path) {
      byId.set(Number(r.id), String(r.file_path));
    }
  }

  const entries: Array<{
    trackId: number;
    sourcePath: string;
    sourceMtimeMs: number;
    quality: StreamQuality;
    format: StreamFormat;
  }> = [];

  for (const id of ids) {
    const fp = byId.get(id);
    if (!fp || !isPathInsideMusicDir(fp)) continue;
    try {
      const st = await fs.promises.stat(fp);
      if (st.isFile() && st.size > 1024) {
        entries.push({
          trackId: id,
          sourcePath: fp,
          sourceMtimeMs: st.mtimeMs,
          quality,
          format,
        });
      }
    } catch (_) {}
  }

  return await enqueuePrepareTracks(entries);
});

server.get('/api/stream/cache-stats', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  if (!isAdmin(req)) {
    return reply.status(403).send({ error: 'Доступ разрешен только администратору' });
  }
  return await getTranscodeCacheStats();
});

// ----------------- DAILY MIXES -----------------
function validateClientTimezone(rawTz: any): string | undefined {
  if (typeof rawTz !== 'string') return undefined;
  const trimmed = rawTz.trim();
  if (!trimmed || trimmed.length > 50) return undefined;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed });
    return trimmed;
  } catch (_) {
    return undefined;
  }
}

server.get('/api/daily-mixes', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  const limitCheck = consumeRateLimit('daily_mixes_get:' + req.user.id, 20, 60000);
  if (limitCheck.blocked) {
    return reply.status(429).send({ error: `Слишком много запросов к плейлистам дня. Подождите ${limitCheck.retryAfterSec || 60} сек.` });
  }

  try {
    const clientTz = validateClientTimezone(req.headers['x-timezone']);
    if (clientTz) {
      try {
        db.prepare('UPDATE users SET timezone = ? WHERE id = ? AND (timezone IS NULL OR timezone != ?)').run(clientTz, req.user.id, clientTz);
      } catch (_) {}
    }
    const mixes = await getOrGenerateDailyMixes(req.user.id, false, clientTz);
    const etagSeed = `daily_mixes:${req.user.id}:${mixes
      .map((m: any) =>
        [
          m.id,
          m.name || '',
          m.cover_url || '',
          m.track_count || 0,
          m.daily_mix_date || '',
          m.activeJob?.id || '',
          m.activeJob?.status || '',
          m.activeJob?.downloaded_tracks || 0,
          m.activeJob?.total_tracks || 0,
          m.activeJob?.current_track || '',
        ].join('|')
      )
      .join(';')}`;
    if (applyJsonEtagAndCheck304(req, reply, etagSeed)) {
      return reply;
    }
    return { mixes };
  } catch (err: any) {
    console.error('[Daily Mixes Error]:', err);
    return reply.status(500).send({ error: err.message || 'Ошибка генерации Плейлистов дня' });
  }
});

server.get('/api/daily-mixes/schedule', { preHandler: [(server as any).authenticate] }, async (req: any) => {
  return getNightlySchedulerStatus(req.user.id);
});

server.put('/api/daily-mixes/schedule', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  const limitCheck = consumeRateLimit('dm_sched:' + req.user.id, 10, 60000);
  if (limitCheck.blocked) {
    return reply.status(429).send({ error: `Слишком много запросов на изменение расписания. Подождите ${limitCheck.retryAfterSec || 60} сек.` });
  }
  const body = req.body || {};
  return updateNightlySchedule(req.user.id, body);
});

server.get('/api/daily-mixes/preferences', { preHandler: [(server as any).authenticate] }, async (req: any) => {
  const userId = req.user.id;
  const preferences = getDailyMixPreferences(userId);
  const playlists = db.prepare(`
    SELECT p.id, p.name, p.cover_url,
      (SELECT COUNT(*) FROM playlist_tracks pt WHERE pt.playlist_id = p.id) as track_count
    FROM playlists p
    WHERE p.user_id = ? AND COALESCE(p.is_daily_mix, 0) = 0 AND p.deleted_at IS NULL
    ORDER BY track_count DESC, p.created_at DESC
  `).all(userId);

  const lfmStatus = getLastFmStatus();
  const userIsAdmin = isAdmin(req);

  return {
    preferences,
    playlists,
    lastfm: userIsAdmin
      ? lfmStatus
      : { configured: lfmStatus.configured, source: null, maskedKey: '' }
  };
});

server.put('/api/daily-mixes/preferences', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  const limitCheck = consumeRateLimit('dm_prefs:' + req.user.id, 20, 60000);
  if (limitCheck.blocked) {
    return reply.status(429).send({ error: `Слишком много запросов на изменение настроек. Подождите ${limitCheck.retryAfterSec || 60} сек.` });
  }
  const body = req.body || {};
  const patch: any = {};

  if (body.noveltyMode !== undefined) {
    if (!['familiar', 'balanced', 'discovery'].includes(body.noveltyMode)) {
      return reply.status(400).send({ error: 'Некорректный режим новизны' });
    }
    patch.noveltyMode = body.noveltyMode;
  }
  if (body.familiarCount !== undefined) {
    const num = Number(body.familiarCount);
    if (!Number.isFinite(num) || num < 2 || num > 12) {
      return reply.status(400).send({ error: 'Количество знакомых треков должно быть от 2 до 12' });
    }
    patch.familiarCount = Math.round(num);
  }
  if (body.sourcePlaylistIds !== undefined) {
    if (!Array.isArray(body.sourcePlaylistIds) || body.sourcePlaylistIds.length > 100) {
      return reply.status(400).send({ error: 'Некорректный список плейлистов-источников' });
    }
    patch.sourcePlaylistIds = body.sourcePlaylistIds
      .map((id: any) => Number(id))
      .filter((id: number) => Number.isInteger(id) && id > 0);
  }
  if (body.includeLiked !== undefined) {
    patch.includeLiked = Boolean(body.includeLiked);
  }

  const preferences = updateDailyMixPreferences(req.user.id, patch);
  return { preferences };
});

server.post('/api/daily-mixes/lastfm-key', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  if (!isAdmin(req)) {
    return reply.status(403).send({ error: 'Только администратор может настраивать Last.fm API ключ' });
  }
  const limitCheck = consumeRateLimit('dm_lastfm_key:' + req.user.id, 10, 60000);
  if (limitCheck.blocked) {
    return reply.status(429).send({ error: `Слишком много попыток. Подождите ${limitCheck.retryAfterSec || 60} сек.` });
  }
  const apiKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey.trim() : '';
  if (!apiKey) {
    return reply.status(400).send({ error: 'Введите Last.fm API Key' });
  }

  const test = await testLastFmApiKey(apiKey);
  if (!test.ok) {
    return reply.status(400).send({ error: test.error || 'Неверный Last.fm API Key' });
  }

  saveLastFmApiKey(apiKey);
  return { success: true, lastfm: getLastFmStatus() };
});

server.delete('/api/daily-mixes/lastfm-key', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  if (!isAdmin(req)) {
    return reply.status(403).send({ error: 'Только администратор может удалять Last.fm API ключ' });
  }
  deleteLastFmApiKey();
  return { success: true, lastfm: getLastFmStatus() };
});

server.post('/api/daily-mixes/refresh', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  const limitCheck = consumeRateLimit('dm_refresh:' + req.user.id, 3, 60000);
  if (limitCheck.blocked) {
    return reply.status(429).send({ error: `Слишком много запросов на обновление миксов. Подождите ${limitCheck.retryAfterSec || 60} сек.` });
  }
  const libraryTrackCount = countUserLibraryTracks(req.user.id);
  if (libraryTrackCount < MIN_LIBRARY_TRACKS_FOR_DAILY_MIX) {
    return reply.status(400).send({
      error: `Для создания миксов дня нужно минимум ${MIN_LIBRARY_TRACKS_FOR_DAILY_MIX} треков в плейлистах или любимых треках (сейчас ${libraryTrackCount}).`
    });
  }
  try {
    const clientTz = validateClientTimezone(req.headers['x-timezone']);
    const mixes = await getOrGenerateDailyMixes(req.user.id, true, clientTz);
    return { mixes };
  } catch (err: any) {
    console.error('[Daily Mixes Refresh Error]:', err);
    return reply.status(500).send({ error: err.message || 'Ошибка обновления Плейлистов дня' });
  }
});

server.post('/api/daily-mixes/:id/save', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  const limitCheck = consumeRateLimit('save_dm:' + req.user.id, 5, 60000);
  if (limitCheck.blocked) {
    return reply.status(429).send({ error: `Слишком много запросов на сохранение микса. Подождите ${limitCheck.retryAfterSec || 60} сек.` });
  }

  const mixId = Number(req.params.id);
  if (!mixId || !Number.isInteger(mixId) || mixId <= 0) {
    return reply.status(400).send({ error: 'Некорректный ID микса' });
  }
  try {
    const result = saveDailyMixAsPlaylist(req.user.id, mixId);
    scheduleUserRatingRefresh(req.user.id);
    return result;
  } catch (err: any) {
    return reply.status(400).send({ error: err.message || 'Ошибка сохранения плейлиста' });
  }
});

function getUserBlacklistVersion(userId: number): string {
  try {
    const row: any = db.prepare('SELECT COUNT(*) as c, MAX(created_at) as m FROM blacklist WHERE user_id = ?').get(userId);
    return `${row?.c || 0}_${row?.m || ''}`;
  } catch (_) {
    return '0_';
  }
}

function computeWeakEtag(seed: string): string {
  const hash = crypto.createHash('sha256').update(seed).digest('hex').slice(0, 24);
  return `W/"${hash}"`;
}

function isIfNoneMatchHit(req: FastifyRequest, etag: string): boolean {
  const raw = req.headers['if-none-match'];
  if (!raw || typeof raw !== 'string') return false;
  const normalize = (tag: string) => tag.trim().replace(/^W\//i, '').replace(/^"|"$/g, '');
  const target = normalize(etag);
  return raw.split(',').some((part) => {
    const trimmed = part.trim();
    return trimmed === '*' || normalize(trimmed) === target;
  });
}

function applyJsonEtagAndCheck304(req: FastifyRequest, reply: FastifyReply, seed: string): boolean {
  const etag = computeWeakEtag(seed);
  reply.header('ETag', etag);
  reply.header('Cache-Control', 'private, no-cache');
  reply.header('Vary', 'Authorization, Accept-Encoding');
  if (isIfNoneMatchHit(req, etag)) {
    reply.status(304).send();
    return true;
  }
  return false;
}

interface UserPlaybackContext {
  lastPlaylistId?: number;
  lastLiked?: boolean;
  lastRemoteQuality?: Exclude<StreamQuality, 'original'>;
  lastRemoteFormat?: StreamFormat;
  updatedAt: number;
}
const MAX_USER_CONTEXT_ENTRIES = 200;
const recentUserContext = new Map<number, UserPlaybackContext>();

function updateUserPlaybackContext(userId: number, patch: Partial<UserPlaybackContext>): UserPlaybackContext {
  const prev = recentUserContext.get(userId) || { updatedAt: Date.now() };
  const next: UserPlaybackContext = { ...prev, ...patch, updatedAt: Date.now() };
  recentUserContext.delete(userId);
  recentUserContext.set(userId, next);
  if (recentUserContext.size > MAX_USER_CONTEXT_ENTRIES) {
    const oldestKey = recentUserContext.keys().next().value;
    if (oldestKey !== undefined) recentUserContext.delete(oldestKey);
  }
  return next;
}

function extractOptionalUserId(req: any): number | null {
  try {
    const auth = req.headers?.authorization;
    if (!auth || typeof auth !== 'string' || !auth.startsWith('Bearer ')) return null;
    const token = auth.slice(7).trim();
    if (!token) return null;
    const decoded: any = (server as any).jwt.verify(token);
    const uid = Number(decoded?.id);
    return Number.isInteger(uid) && uid > 0 ? uid : null;
  } catch (_) {
    return null;
  }
}

async function warmupTracksByIds(
  trackIds: number[],
  quality: Exclude<StreamQuality, 'original'>,
  format: StreamFormat,
  prepend = true
): Promise<void> {
  if (!trackIds.length) return;
  const uniqueIds = Array.from(new Set(trackIds.filter((id) => Number.isInteger(id) && id > 0))).slice(0, 6);
  if (uniqueIds.length === 0) return;

  const placeholders = uniqueIds.map(() => '?').join(',');
  const rows = db.prepare(`SELECT id, file_path FROM tracks WHERE id IN (${placeholders})`).all(...uniqueIds) as any[];
  const byId = new Map<number, string>();
  for (const r of rows) {
    if (r?.id && r?.file_path) byId.set(Number(r.id), String(r.file_path));
  }

  const entries: Array<{
    trackId: number;
    sourcePath: string;
    sourceMtimeMs: number;
    quality: Exclude<StreamQuality, 'original'>;
    format: StreamFormat;
  }> = [];

  for (const id of uniqueIds) {
    const fp = byId.get(id);
    if (!fp || !isPathInsideMusicDir(fp)) continue;
    try {
      const st = await fs.promises.stat(fp);
      if (st.isFile() && st.size > 1024) {
        entries.push({
          trackId: id,
          sourcePath: fp,
          sourceMtimeMs: st.mtimeMs,
          quality,
          format,
        });
      }
    } catch (_) {}
  }

  if (entries.length > 0) {
    await enqueueWarmupTracks(entries, { prepend });
  }
}

function schedulePlaylistHeadWarmup(
  playlistId: number,
  quality: Exclude<StreamQuality, 'original'>,
  format: StreamFormat,
  limit = 2
): void {
  setImmediate(() => {
    try {
      const rows: any[] = db.prepare(`
        SELECT pt.track_id as id
        FROM playlist_tracks pt
        JOIN tracks t ON t.id = pt.track_id
        WHERE pt.playlist_id = ?
          AND t.file_path IS NOT NULL AND t.file_path != ''
        ORDER BY pt.position ASC
        LIMIT ?
      `).all(playlistId, limit) as any[];
      const ids = rows.map((r) => Number(r.id)).filter((id) => id > 0);
      if (ids.length > 0) {
        warmupTracksByIds(ids, quality, format, true).catch(() => {});
      }
    } catch (_) {}
  });
}

function scheduleLikesHeadWarmup(
  userId: number,
  quality: Exclude<StreamQuality, 'original'>,
  format: StreamFormat,
  limit = 2
): void {
  setImmediate(() => {
    try {
      const rows: any[] = db.prepare(`
        SELECT lt.track_id as id
        FROM liked_tracks lt
        JOIN tracks t ON t.id = lt.track_id
        WHERE lt.user_id = ?
          AND t.file_path IS NOT NULL AND t.file_path != ''
        ORDER BY lt.created_at DESC
        LIMIT ?
      `).all(userId, limit) as any[];
      const ids = rows.map((r) => Number(r.id)).filter((id) => id > 0);
      if (ids.length > 0) {
        warmupTracksByIds(ids, quality, format, true).catch(() => {});
      }
    } catch (_) {}
  });
}

function scheduleStreamLookaheadWarmup(
  trackId: number,
  quality: StreamQuality,
  format: StreamFormat,
  userId: number | null
): void {
  if (quality === 'original') return;
  setImmediate(() => {
    try {
      let nextIds: number[] = [];
      const ctx = userId ? recentUserContext.get(userId) : undefined;

      if (ctx?.lastLiked && userId) {
        const curRow: any = db.prepare(
          'SELECT created_at FROM liked_tracks WHERE user_id = ? AND track_id = ?'
        ).get(userId, trackId);
        if (curRow?.created_at) {
          const rows: any[] = db.prepare(`
            SELECT lt.track_id as id
            FROM liked_tracks lt
            JOIN tracks t ON t.id = lt.track_id
            WHERE lt.user_id = ?
              AND lt.track_id != ?
              AND lt.created_at <= ?
              AND t.file_path IS NOT NULL AND t.file_path != ''
            ORDER BY lt.created_at DESC, lt.track_id DESC
            LIMIT 2
          `).all(userId, trackId, curRow.created_at) as any[];
          nextIds = rows.map((r) => Number(r.id)).filter((id) => id > 0);
        }
      }

      if (nextIds.length === 0 && ctx?.lastPlaylistId) {
        const posRow: any = db.prepare(
          'SELECT position FROM playlist_tracks WHERE playlist_id = ? AND track_id = ?'
        ).get(ctx.lastPlaylistId, trackId);
        if (posRow !== undefined && posRow !== null) {
          const rows: any[] = db.prepare(`
            SELECT pt.track_id as id
            FROM playlist_tracks pt
            JOIN tracks t ON t.id = pt.track_id
            WHERE pt.playlist_id = ?
              AND pt.position > ?
              AND t.file_path IS NOT NULL AND t.file_path != ''
            ORDER BY pt.position ASC
            LIMIT 2
          `).all(ctx.lastPlaylistId, Number(posRow.position)) as any[];
          nextIds = rows.map((r) => Number(r.id)).filter((id) => id > 0);
        }
      }

      if (nextIds.length === 0) {
        const membership: any = userId
          ? db.prepare(`
              SELECT pt.playlist_id, pt.position
              FROM playlist_tracks pt
              JOIN playlists p ON p.id = pt.playlist_id
              WHERE pt.track_id = ? AND p.user_id = ? AND p.deleted_at IS NULL
              ORDER BY p.is_daily_mix DESC, pt.added_at DESC
              LIMIT 1
            `).get(trackId, userId)
          : db.prepare(`
              SELECT pt.playlist_id, pt.position
              FROM playlist_tracks pt
              JOIN playlists p ON p.id = pt.playlist_id
              WHERE pt.track_id = ? AND p.deleted_at IS NULL
              ORDER BY pt.added_at DESC
              LIMIT 1
            `).get(trackId);

        if (membership?.playlist_id) {
          const rows: any[] = db.prepare(`
            SELECT pt.track_id as id
            FROM playlist_tracks pt
            JOIN tracks t ON t.id = pt.track_id
            WHERE pt.playlist_id = ?
              AND pt.position > ?
              AND t.file_path IS NOT NULL AND t.file_path != ''
            ORDER BY pt.position ASC
            LIMIT 2
          `).all(Number(membership.playlist_id), Number(membership.position)) as any[];
          nextIds = rows.map((r) => Number(r.id)).filter((id) => id > 0);
        }
      }

      if (nextIds.length > 0) {
        warmupTracksByIds(nextIds, quality, format, true).catch(() => {});
      }
    } catch (_) {}
  });
}

// ----------------- PLAYLISTS -----------------
server.get('/api/playlists', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  const blVer = getUserBlacklistVersion(req.user.id);
  const rawPlaylists: any[] = db.prepare(`
    SELECT p.*, COUNT(pt.track_id) as track_count, COALESCE(MAX(pt.position), 0) as max_pos, COALESCE(MAX(pt.added_at), '') as max_added
    FROM playlists p
    LEFT JOIN playlist_tracks pt ON p.id = pt.playlist_id
    WHERE p.user_id = ? 
      AND p.deleted_at IS NULL
      AND COALESCE(p.is_daily_mix, 0) = 0
      AND LOWER(p.name) NOT LIKE '%daily mix%'
      AND LOWER(p.name) NOT LIKE '%микс дня%'
      AND LOWER(p.name) NOT LIKE '%ежедневный микс%'
    GROUP BY p.id
    ORDER BY p.created_at DESC
  `).all(req.user.id);

  const playlists = rawPlaylists.map(p => ({
    ...p,
    version: `v_${p.id}_${p.track_count || 0}_${p.max_pos || 0}_${p.max_added || ''}_${p.name}_${p.cover_url || ''}_${blVer}`
  }));

  const listSeed = `playlists:${req.user.id}:${blVer}:${playlists
    .map((p) => `${p.version}|${p.description || ''}|${p.created_at || ''}`)
    .join(';')}`;
  const listVersion = `v_pl_${crypto.createHash('sha256').update(listSeed).digest('hex').slice(0, 20)}`;

  if (req.query?.version && req.query.version === listVersion) {
    return { upToDate: true, version: listVersion };
  }

  if (!req.query?.version && applyJsonEtagAndCheck304(req, reply, listSeed)) {
    return reply;
  }

  return { version: listVersion, playlists };
});

server.post('/api/playlists', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  const body = req.body || {};
  const { name, description } = body;
  if (!name || typeof name !== 'string' || !name.trim()) return reply.status(400).send({ error: 'Название обязательно' });

  const cleanName = name.trim().slice(0, 100);
  const lName = cleanName.toLowerCase();
  if (lName === 'любимые треки' || lName === 'liked songs') {
    return reply.status(400).send({ error: 'Имя «Любимые треки» зарезервировано для системного раздела' });
  }
  if (lName.includes('daily mix') || lName.includes('микс дня') || lName.includes('ежедневный микс')) {
    return reply.status(400).send({ error: 'Имя содержит зарезервированное обозначение Daily Mix' });
  }

  const cleanDesc = description ? String(description).trim().slice(0, 500) : '';
  const existing = db.prepare('SELECT id FROM playlists WHERE user_id = ? AND deleted_at IS NULL AND COALESCE(is_daily_mix, 0) = 0 AND LOWER(name) = LOWER(?)').get(req.user.id, cleanName);
  if (existing) {
    return reply.status(400).send({ error: 'Плейлист с таким названием уже существует' });
  }

  const info = db.prepare(`
    INSERT INTO playlists (user_id, name, description, is_daily_mix)
    VALUES (?, ?, ?, 0)
  `).run(req.user.id, cleanName, cleanDesc);

  const playlistId = Number(info.lastInsertRowid);
  let coverUrl = '';
  try {
    coverUrl = await resolveAndSavePlaylistCover(playlistId, cleanName, cleanDesc);
    if (coverUrl) {
      db.prepare('UPDATE playlists SET cover_url = ? WHERE id = ?').run(coverUrl, playlistId);
    }
  } catch (err: any) {
    console.warn('[Playlist] Auto cover resolution failed:', err.message);
  }

  return { id: playlistId, name: cleanName, description: cleanDesc, cover_url: coverUrl };
});

// ----------------- PLAYLIST TRASH (7-DAY RETENTION) -----------------
server.get('/api/playlists/trash', { preHandler: [(server as any).authenticate] }, async (req: any) => {
  purgeExpiredTrashedPlaylists(req.user.id);

  const rawTrashed: any[] = db.prepare(`
    SELECT p.id, p.name, p.description, p.cover_url, p.created_at, p.deleted_at,
           COUNT(pt.track_id) as track_count
    FROM playlists p
    LEFT JOIN playlist_tracks pt ON p.id = pt.playlist_id
    WHERE p.user_id = ?
      AND p.deleted_at IS NOT NULL
      AND COALESCE(p.is_daily_mix, 0) = 0
    GROUP BY p.id
    ORDER BY p.deleted_at DESC
  `).all(req.user.id);

  const playlists = rawTrashed.map((p) => {
    const expiry = computeTrashExpiry(p.deleted_at);
    return {
      ...p,
      ...expiry,
    };
  });

  return { playlists, retentionDays: PLAYLIST_TRASH_RETENTION_DAYS };
});

server.post('/api/playlists/:id/restore', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  const limitCheck = consumeRateLimit('pl_restore:' + req.user.id, 20, 60000);
  if (limitCheck.blocked) {
    return reply.status(429).send({ error: `Слишком много запросов. Подождите ${limitCheck.retryAfterSec || 60} сек.` });
  }

  const playlistId = Number(req.params.id);
  if (!playlistId || !Number.isInteger(playlistId) || playlistId <= 0) {
    return reply.status(400).send({ error: 'Некорректный ID плейлиста' });
  }

  purgeExpiredTrashedPlaylists(req.user.id);

  const playlist: any = db.prepare(
    'SELECT * FROM playlists WHERE id = ? AND user_id = ? AND deleted_at IS NOT NULL'
  ).get(playlistId, req.user.id);
  if (!playlist) {
    return reply.status(404).send({ error: 'Плейлист не найден в корзине или срок хранения истёк' });
  }

  // Resolve any name collision with an existing active playlist
  let restoredName = String(playlist.name || 'Playlist').trim().slice(0, 100);
  const hasConflict = (candidate: string) =>
    Boolean(
      db.prepare(
        'SELECT id FROM playlists WHERE user_id = ? AND id != ? AND deleted_at IS NULL AND LOWER(name) = LOWER(?)'
      ).get(req.user.id, playlistId, candidate)
    );

  if (hasConflict(restoredName)) {
    let suffix = 2;
    const base = restoredName.slice(0, 82);
    let candidate = `${base} (restored)`;
    while (hasConflict(candidate) && suffix < 100) {
      candidate = `${base} (restored ${suffix})`;
      suffix++;
    }
    restoredName = candidate.slice(0, 100);
  }

  db.prepare('UPDATE playlists SET deleted_at = NULL, name = ? WHERE id = ? AND user_id = ?').run(
    restoredName,
    playlistId,
    req.user.id
  );
  invalidateUserRecCache(req.user.id);
  scheduleUserRatingRefresh(req.user.id);
  broadcastToUser(req.user.id, { type: 'PLAYLISTS_UPDATED' });

  const restored = db.prepare('SELECT * FROM playlists WHERE id = ?').get(playlistId);
  return { success: true, playlist: restored };
});

server.delete('/api/playlists/:id/permanent', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  const limitCheck = consumeRateLimit('pl_perm_del:' + req.user.id, 30, 60000);
  if (limitCheck.blocked) {
    return reply.status(429).send({ error: `Слишком много запросов. Подождите ${limitCheck.retryAfterSec || 60} сек.` });
  }

  const playlistId = Number(req.params.id);
  if (!playlistId || !Number.isInteger(playlistId) || playlistId <= 0) {
    return reply.status(400).send({ error: 'Некорректный ID плейлиста' });
  }

  const playlist: any = db.prepare(
    'SELECT id FROM playlists WHERE id = ? AND user_id = ? AND deleted_at IS NOT NULL'
  ).get(playlistId, req.user.id);
  if (!playlist) {
    return reply.status(404).send({ error: 'Плейлист не найден в корзине' });
  }

  permanentlyDeletePlaylist(playlistId, req.user.id);
  invalidateUserRecCache(req.user.id);
  broadcastToUser(req.user.id, { type: 'PLAYLISTS_UPDATED' });
  return { success: true };
});

server.delete('/api/playlists/trash', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  const limitCheck = consumeRateLimit('pl_empty_trash:' + req.user.id, 10, 60000);
  if (limitCheck.blocked) {
    return reply.status(429).send({ error: `Слишком много запросов. Подождите ${limitCheck.retryAfterSec || 60} сек.` });
  }

  const trashed: any[] = db.prepare(
    'SELECT id FROM playlists WHERE user_id = ? AND deleted_at IS NOT NULL'
  ).all(req.user.id);

  let deletedCount = 0;
  for (const row of trashed) {
    if (permanentlyDeletePlaylist(row.id, req.user.id)) {
      deletedCount++;
    }
  }

  invalidateUserRecCache(req.user.id);
  broadcastToUser(req.user.id, { type: 'PLAYLISTS_UPDATED' });
  return { success: true, deletedCount };
});

server.get('/api/playlists/:id', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  const playlistId = Number(req.params.id);
  if (!playlistId || !Number.isInteger(playlistId) || playlistId <= 0) {
    return reply.status(400).send({ error: 'Некорректный ID плейлиста' });
  }
  const playlist: any = db.prepare('SELECT * FROM playlists WHERE id = ? AND user_id = ? AND deleted_at IS NULL').get(playlistId, req.user.id);
  if (!playlist) return reply.status(404).send({ error: 'Плейлист не найден' });

  const stats: any = db.prepare(`
    SELECT COUNT(*) as count,
           COALESCE(MAX(pt.position), 0) as maxPos,
           COALESCE(MAX(pt.added_at), '') as maxAdded,
           COALESCE(SUM(CASE WHEN t.file_path IS NOT NULL AND t.file_path != '' THEN 1 ELSE 0 END), 0) as dlCount
    FROM playlist_tracks pt
    JOIN tracks t ON pt.track_id = t.id
    WHERE pt.playlist_id = ?
  `).get(playlistId);

  const currentCount = Number(stats?.count) || 0;
  const currentMaxPos = Number(stats?.maxPos) || 0;
  const currentMaxAdded = String(stats?.maxAdded || '');
  const dlCount = Number(stats?.dlCount) || 0;
  const blVer = getUserBlacklistVersion(req.user.id);
  const currentVersion = `v_${playlistId}_${currentCount}_${currentMaxPos}_${currentMaxAdded}_${playlist.name}_${playlist.cover_url || ''}_${blVer}_${dlCount}`;

  const clientVersion = req.query.version;
  const knownCount = req.query.knownCount !== undefined ? Number(req.query.knownCount) : -1;
  const knownMaxPos = req.query.knownMaxPos !== undefined ? Number(req.query.knownMaxPos) : -1;
  const hasPagination = req.query.limit !== undefined || req.query.offset !== undefined;
  const pageOffset = hasPagination ? Math.max(0, Math.floor(Number(req.query.offset) || 0)) : 0;
  const pageLimit =
    req.query.limit !== undefined
      ? Math.max(1, Math.min(2000, Math.floor(Number(req.query.limit) || 80)))
      : 5000;

  const activeJob: any = db.prepare(`
    SELECT * FROM download_jobs
    WHERE playlist_id = ?
    ORDER BY created_at DESC LIMIT 1
  `).get(playlistId);

  const userCtx = updateUserPlaybackContext(req.user.id, {
    lastPlaylistId: playlistId,
    lastLiked: false,
  });
  if (userCtx.lastRemoteQuality && userCtx.lastRemoteFormat) {
    schedulePlaylistHeadWarmup(playlistId, userCtx.lastRemoteQuality, userCtx.lastRemoteFormat, 2);
  }

  // If client already has latest version: 0ms instant response without querying tracks table
  if (!hasPagination && clientVersion && clientVersion === currentVersion) {
    return { upToDate: true, version: currentVersion, playlist, activeJob: activeJob || null };
  }

  // For full requests without ?version= or pagination (e.g. Quick Play, background sync, cold HTTP cache),
  // emit ETag and return 304 Not Modified before scanning the tracks table
  if (!clientVersion && !hasPagination) {
    const jobSig = activeJob
      ? `${activeJob.id}|${activeJob.status || ''}|${activeJob.downloaded_tracks || 0}|${activeJob.total_tracks || 0}|${activeJob.current_track || ''}|${activeJob.error || ''}`
      : 'nojob';
    const plSeed = `pl:${req.user.id}:${currentVersion}:${playlist.description || ''}:${jobSig}`;
    if (applyJsonEtagAndCheck304(req, reply, plSeed)) {
      return reply;
    }
  }

  // Delta download-status check: only is_downloaded flags changed while track list is identical
  if (!hasPagination && clientVersion && knownCount === currentCount && currentCount > 0) {
    const clientBase = String(clientVersion).slice(0, String(clientVersion).lastIndexOf('_'));
    const currentBase = currentVersion.slice(0, currentVersion.lastIndexOf('_'));
    if (clientBase && clientBase === currentBase) {
      const dlRows: any[] = db.prepare(`
        SELECT pt.track_id as id
        FROM playlist_tracks pt
        JOIN tracks t ON pt.track_id = t.id
        WHERE pt.playlist_id = ? AND t.file_path IS NOT NULL AND t.file_path != ''
      `).all(playlistId) as any[];
      return {
        deltaDownloadedOnly: true,
        version: currentVersion,
        playlist,
        downloadedIds: dlRows.map((r) => Number(r.id)),
        activeJob: activeJob || null,
      };
    }
  }

  // Delta append check: if tracks were strictly appended after knownMaxPos
  if (!hasPagination && knownCount > 0 && knownMaxPos >= 0 && currentCount > knownCount && currentMaxPos > knownMaxPos) {
    const minPosRow: any = db.prepare(`
      SELECT MIN(position) as minPos, COUNT(*) as appendedCount
      FROM playlist_tracks WHERE playlist_id = ? AND position > ?
    `).get(playlistId, knownMaxPos);

    if (minPosRow && minPosRow.appendedCount === (currentCount - knownCount)) {
      const rawAdded: any[] = db.prepare(`
        SELECT t.id, t.spotify_id, t.title, t.artist, t.album, t.duration_ms, t.cover_url, pt.added_at, pt.position,
               CASE WHEN t.file_path IS NOT NULL AND t.file_path != '' THEN 1 ELSE 0 END as is_downloaded
        FROM playlist_tracks pt
        JOIN tracks t ON pt.track_id = t.id
        WHERE pt.playlist_id = ? AND pt.position > ?
        ORDER BY pt.position ASC
      `).all(playlistId, knownMaxPos) as any[];

      const validAddedTracks = filterBlacklistedTracksForUser(req.user.id, rawAdded);
      return {
        delta: true,
        version: currentVersion,
        playlist,
        addedTracks: validAddedTracks,
        activeJob: activeJob || null
      };
    }
  }

  // Paginated fetch (fast first-page load for cold large playlists)
  if (hasPagination) {
    const rawPage: any[] = db.prepare(`
      SELECT t.id, t.spotify_id, t.title, t.artist, t.album, t.duration_ms, t.cover_url, pt.added_at, pt.position,
             CASE WHEN t.file_path IS NOT NULL AND t.file_path != '' THEN 1 ELSE 0 END as is_downloaded
      FROM playlist_tracks pt
      JOIN tracks t ON pt.track_id = t.id
      WHERE pt.playlist_id = ?
      ORDER BY pt.position ASC
      LIMIT ? OFFSET ?
    `).all(playlistId, pageLimit, pageOffset) as any[];

    const validPage = filterBlacklistedTracksForUser(req.user.id, rawPage);
    const nextOffset = pageOffset + rawPage.length;
    const hasMore = nextOffset < currentCount;

    return {
      version: currentVersion,
      playlist,
      tracks: validPage,
      activeJob: activeJob || null,
      partial: pageOffset > 0 || hasMore,
      offset: pageOffset,
      totalCount: currentCount,
      hasMore,
      nextOffset,
    };
  }

  // Full fetch: single batch query for tracks + 1 query for blacklist filtering
  const rawTracks: any[] = db.prepare(`
    SELECT t.id, t.spotify_id, t.title, t.artist, t.album, t.duration_ms, t.cover_url, pt.added_at, pt.position,
           CASE WHEN t.file_path IS NOT NULL AND t.file_path != '' THEN 1 ELSE 0 END as is_downloaded
    FROM playlist_tracks pt
    JOIN tracks t ON pt.track_id = t.id
    WHERE pt.playlist_id = ?
    ORDER BY pt.position ASC
  `).all(playlistId) as any[];

  const validTracks = filterBlacklistedTracksForUser(req.user.id, rawTracks);

  return {
    version: currentVersion,
    playlist,
    tracks: validTracks,
    activeJob: activeJob || null
  };
});

server.put('/api/playlists/:id', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  const limitCheck = consumeRateLimit('pl_rename:' + req.user.id, 20, 60000);
  if (limitCheck.blocked) {
    return reply.status(429).send({ error: `Слишком много запросов на обновление плейлиста. Подождите ${limitCheck.retryAfterSec || 60} сек.` });
  }

  const playlistId = Number(req.params.id);
  if (!playlistId || !Number.isInteger(playlistId) || playlistId <= 0) {
    return reply.status(400).send({ error: 'Некорректный ID плейлиста' });
  }
  const playlist: any = db.prepare('SELECT id, name, description, is_daily_mix FROM playlists WHERE id = ? AND user_id = ? AND deleted_at IS NULL').get(playlistId, req.user.id);
  if (!playlist) return reply.status(404).send({ error: 'Плейлист не найден' });
  if (playlist.is_daily_mix) {
    return reply.status(400).send({ error: 'Нельзя переименовывать ежедневный микс' });
  }

  const body = req.body || {};
  const name = body.name ? String(body.name).trim().slice(0, 100) : null;
  const description = body.description !== undefined ? String(body.description).trim().slice(0, 500) : undefined;

  if (!name) {
    return reply.status(400).send({ error: 'Название плейлиста не может быть пустым' });
  }

  const lowerName = name.toLowerCase();
  if (
    lowerName === 'любимые треки' || 
    lowerName === 'liked songs' || 
    lowerName.includes('daily mix') || 
    lowerName.includes('микс дня') || 
    lowerName.includes('ежедневный микс')
  ) {
    return reply.status(400).send({ error: 'Это название зарезервировано для системных плейлистов' });
  }

  const duplicate = db.prepare('SELECT id FROM playlists WHERE user_id = ? AND id != ? AND deleted_at IS NULL AND LOWER(name) = LOWER(?)').get(req.user.id, playlistId, name);
  if (duplicate) {
    return reply.status(400).send({ error: 'Плейлист с таким названием уже существует' });
  }

  if (description !== undefined) {
    db.prepare('UPDATE playlists SET name = ?, description = ? WHERE id = ?').run(name, description, playlistId);
  } else {
    db.prepare('UPDATE playlists SET name = ? WHERE id = ?').run(name, playlistId);
  }

  // If the playlist has no cover art yet, auto-assign one based on the new name
  const currentPl = db.prepare('SELECT cover_url FROM playlists WHERE id = ?').get(playlistId) as any;
  if (!currentPl?.cover_url || currentPl.cover_url === '-' || currentPl.cover_url === '') {
    try {
      const coverUrl = await resolveAndSavePlaylistCover(playlistId, name, description);
      if (coverUrl) {
        db.prepare('UPDATE playlists SET cover_url = ? WHERE id = ?').run(coverUrl, playlistId);
      }
    } catch (_) {}
  }

  db.prepare('UPDATE download_jobs SET playlist_name = ? WHERE playlist_id = ?').run(name, playlistId);

  invalidateUserRecCache(req.user.id);
  const updated: any = db.prepare('SELECT * FROM playlists WHERE id = ?').get(playlistId);
  return { success: true, playlist: updated };
});

server.put('/api/playlists/:id/cover', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  const limitCheck = consumeRateLimit('pl_cover:' + req.user.id, 15, 60000);
  if (limitCheck.blocked) {
    return reply.status(429).send({ error: `Слишком много запросов на смену обложки. Подождите ${limitCheck.retryAfterSec || 60} сек.` });
  }

  const playlistId = Number(req.params.id);
  if (!playlistId || !Number.isInteger(playlistId) || playlistId <= 0) {
    return reply.status(400).send({ error: 'Некорректный ID плейлиста' });
  }
  const playlist = db.prepare('SELECT id FROM playlists WHERE id = ? AND user_id = ? AND deleted_at IS NULL').get(playlistId, req.user.id);
  if (!playlist) return reply.status(404).send({ error: 'Плейлист не найден' });

  const body = req.body || {};
  const { image_base64, cover_url } = body;
  let finalUrl = '';

  if (image_base64) {
    if (typeof image_base64 !== 'string') {
      return reply.status(400).send({ error: 'Неверный формат изображения' });
    }
    const base64Data = image_base64.replace(/^data:image\/\w+;base64,/, '');
    const buffer = Buffer.from(base64Data, 'base64');

    // Security: Max 5 MB limit
    if (buffer.length > 5 * 1024 * 1024) {
      return reply.status(400).send({ error: 'Размер изображения превышает 5 МБ' });
    }

    // Security: Magic bytes verification (JPEG, PNG, WebP, GIF)
    const isJpeg = buffer.length > 3 && buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF;
    const isPng = buffer.length > 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4E && buffer[3] === 0x47;
    const isWebp = buffer.length > 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP';
    const isGif = buffer.length > 3 && buffer.subarray(0, 3).toString('ascii') === 'GIF';

    if (!isJpeg && !isPng && !isWebp && !isGif) {
      return reply.status(400).send({ error: 'Недопустимый формат файла. Допускаются только JPEG, PNG или WebP' });
    }

    const coversDir = path.join(process.cwd(), 'data', 'covers');
    if (!fs.existsSync(coversDir)) fs.mkdirSync(coversDir, { recursive: true });

    const filePath = path.join(coversDir, `playlist_${playlistId}.jpg`);
    await fs.promises.writeFile(filePath, buffer);
    finalUrl = `/api/playlists/${playlistId}/cover?t=${Date.now()}`;
  } else if (cover_url) {
    if (typeof cover_url !== 'string' || (!cover_url.startsWith('https://') && !cover_url.startsWith('http://') && !cover_url.startsWith('/api/'))) {
      return reply.status(400).send({ error: 'Недопустимый URL обложки. Разрешены только HTTP(S) ссылки или внутренние пути' });
    }
    finalUrl = cover_url.slice(0, 2048);
    const localCoverPath = path.join(process.cwd(), 'data', 'covers', `playlist_${playlistId}.jpg`);
    if (fs.existsSync(localCoverPath)) {
      try { await fs.promises.unlink(localCoverPath); } catch (_) {}
    }
  }

  if (!finalUrl) {
    return reply.status(400).send({ error: 'Изображение не предоставлено' });
  }

  db.prepare('UPDATE playlists SET cover_url = ? WHERE id = ?').run(finalUrl, playlistId);
  return { success: true, cover_url: finalUrl };
});

server.get('/api/playlists/:id/cover', { config: { compress: false } }, async (req: any, reply: any) => {
  const playlistId = Number(req.params.id);
  if (!playlistId || !Number.isInteger(playlistId) || playlistId <= 0) {
    return reply.status(400).send('Invalid playlist ID');
  }
  const coversDir = path.join(process.cwd(), 'data', 'covers');
  let filePath = path.join(coversDir, `playlist_${playlistId}.jpg`);
  let mimeType = 'image/jpeg';
  if (!fs.existsSync(filePath)) {
    const svgPath = path.join(coversDir, `playlist_${playlistId}.svg`);
    if (fs.existsSync(svgPath)) {
      filePath = svgPath;
      mimeType = 'image/svg+xml';
    } else {
      const pngPath = path.join(coversDir, `playlist_${playlistId}.png`);
      if (fs.existsSync(pngPath)) {
        filePath = pngPath;
        mimeType = 'image/png';
      }
    }
  }

  try {
    const stat = await fs.promises.stat(filePath);
    const etag = `W/"cover-${playlistId}-${stat.mtimeMs}"`;
    const clientEtag = (req.headers['if-none-match'] || '').replace(/^W\//, '').replace(/^"|"$/g, '').trim();
    const cleanEtag = `cover-${playlistId}-${stat.mtimeMs}`;
    if (clientEtag && (clientEtag === cleanEtag || clientEtag === '*')) {
      return reply.status(304).send();
    }
    reply.type(mimeType).headers({
      'Cache-Control': 'public, max-age=86400',
      'ETag': etag,
      'Last-Modified': stat.mtime.toUTCString(),
      'Content-Length': stat.size
    });
    const stream = fs.createReadStream(filePath);
    req.raw.on('close', () => {
      stream.destroy();
    });
    return reply.send(stream);
  } catch (_) {
    reply.status(404).send('Cover not found');
  }
});

server.delete('/api/playlists/:id', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  const playlistId = Number(req.params.id);
  if (!playlistId || !Number.isInteger(playlistId) || playlistId <= 0) {
    return reply.status(400).send({ error: 'Некорректный ID плейлиста' });
  }
  const playlist: any = db.prepare(
    'SELECT id, name, cover_url, is_daily_mix FROM playlists WHERE id = ? AND user_id = ? AND deleted_at IS NULL'
  ).get(playlistId, req.user.id);
  if (!playlist) {
    return reply.status(404).send({ error: 'Плейлист не найден или нет доступа' });
  }

  if (playlist.is_daily_mix) {
    permanentlyDeletePlaylist(playlistId, req.user.id);
    invalidateUserRecCache(req.user.id);
    return { success: true, trashed: false };
  }

  // Verify playlist name confirmation to prevent accidental deletion
  const body = (req.body && typeof req.body === 'object') ? req.body : {};
  const confirmName = typeof body.confirmName === 'string' ? body.confirmName.trim() : '';
  const expectedName = String(playlist.name || '').trim();
  if (!confirmName || confirmName.toLowerCase() !== expectedName.toLowerCase()) {
    return reply.status(400).send({ error: 'Название плейлиста для подтверждения не совпадает' });
  }

  cancelPlaylistDownloads([playlistId]);

  const deletedAt = new Date().toISOString();
  db.transaction(() => {
    db.prepare(
      `UPDATE download_jobs SET status = 'failed', error = 'Плейлист перемещён в корзину' WHERE playlist_id = ? AND status IN ('pending', 'downloading')`
    ).run(playlistId);
    db.prepare('UPDATE playlists SET deleted_at = ? WHERE id = ? AND user_id = ?').run(
      deletedAt,
      playlistId,
      req.user.id
    );
  })();

  invalidateUserRecCache(req.user.id);
  scheduleUserRatingRefresh(req.user.id);
  broadcastToUser(req.user.id, { type: 'PLAYLISTS_UPDATED' });
  const expiry = computeTrashExpiry(deletedAt);
  return {
    success: true,
    trashed: true,
    deleted_at: deletedAt,
    ...expiry,
    retentionDays: PLAYLIST_TRASH_RETENTION_DAYS,
  };
});

server.delete('/api/playlists/:id/tracks/:trackId', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  const playlistId = Number(req.params.id);
  const trackId = Number(req.params.trackId);
  if (!playlistId || !Number.isInteger(playlistId) || playlistId <= 0 || !trackId || !Number.isInteger(trackId) || trackId <= 0) {
    return reply.status(400).send({ error: 'Некорректные идентификаторы плейлиста или трека' });
  }

  const playlist: any = db.prepare('SELECT id, daily_mix_tracks_json FROM playlists WHERE id = ? AND user_id = ? AND deleted_at IS NULL').get(playlistId, req.user.id);
  if (!playlist) {
    return reply.status(404).send({ error: 'Плейлист не найден или нет доступа' });
  }

  db.prepare('DELETE FROM playlist_tracks WHERE playlist_id = ? AND track_id = ?').run(playlistId, trackId);

  // If this playlist is a Daily Mix, also remove the track from daily_mix_tracks_json
  if (playlist.daily_mix_tracks_json) {
    try {
      const trackRow: any = db.prepare('SELECT title, artist, spotify_id FROM tracks WHERE id = ?').get(trackId);
      if (trackRow) {
        const dmTracks: any[] = JSON.parse(playlist.daily_mix_tracks_json);
        const lTitle = (trackRow.title || '').toLowerCase().trim();
        const lArtist = (trackRow.artist || '').toLowerCase().trim();
        const filtered = dmTracks.filter((t: any) => {
          if (trackRow.spotify_id && t.id === trackRow.spotify_id) return false;
          return !(t.title?.toLowerCase().trim() === lTitle && t.artist?.toLowerCase().trim() === lArtist);
        });
        if (filtered.length !== dmTracks.length) {
          db.prepare('UPDATE playlists SET daily_mix_tracks_json = ? WHERE id = ?').run(
            JSON.stringify(filtered),
            playlist.id
          );
        }
      }
    } catch (_) {}
  }

  invalidateUserRecCache(req.user.id);
  scheduleUserRatingRefresh(req.user.id);
  return { success: true };
});

server.post('/api/playlists/:id/tracks', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  const playlistId = Number(req.params.id);
  if (!playlistId || !Number.isInteger(playlistId) || playlistId <= 0) {
    return reply.status(400).send({ error: 'Некорректный ID плейлиста' });
  }
  const body = req.body || {};
  const trackId = Number(body.trackId);
  if (!trackId || !Number.isInteger(trackId) || trackId <= 0) return reply.status(400).send({ error: 'trackId обязателен и должен быть целым числом' });

  const playlist: any = db.prepare('SELECT id, is_daily_mix, name FROM playlists WHERE id = ? AND user_id = ? AND deleted_at IS NULL').get(playlistId, req.user.id);
  if (!playlist) return reply.status(404).send({ error: 'Плейлист не найден' });
  if (playlist.is_daily_mix || playlist.name?.toLowerCase().startsWith('daily mix')) {
    return reply.status(400).send({ error: 'Нельзя добавлять треки в ежедневный микс' });
  }

  const track: any = db.prepare('SELECT id, spotify_id, title, artist FROM tracks WHERE id = ?').get(trackId);
  if (!track) {
    return reply.status(404).send({ error: 'Трек не найден' });
  }

  if (isTrackBlacklistedForUser(req.user.id, track.title, track.artist, track.spotify_id)) {
    return reply.status(400).send({ error: 'Трек находится в черном списке' });
  }

  const maxPosRow: any = db.prepare('SELECT MAX(position) as maxPos FROM playlist_tracks WHERE playlist_id = ?').get(playlistId);
  const nextPos = (maxPosRow?.maxPos !== null && maxPosRow?.maxPos !== undefined) ? maxPosRow.maxPos + 1 : 0;

  db.prepare(`
    INSERT OR IGNORE INTO playlist_tracks (playlist_id, track_id, position)
    VALUES (?, ?, ?)
  `).run(playlistId, trackId, nextPos);

  invalidateUserRecCache(req.user.id);
  scheduleUserRatingRefresh(req.user.id);
  return { success: true };
});

server.get('/api/tracks/:id', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  const trackId = Number(req.params.id);
  if (!trackId || !Number.isInteger(trackId) || trackId <= 0) {
    return reply.status(400).send({ error: 'Некорректный ID трека' });
  }
  const track: any = db.prepare(`
    SELECT id, title, artist, album, duration_ms, cover_url, spotify_id,
           CASE WHEN file_path IS NOT NULL AND file_path != '' THEN 1 ELSE 0 END as is_downloaded
    FROM tracks WHERE id = ?
  `).get(trackId);
  if (!track) return reply.status(404).send({ error: 'Трек не найден' });
  return { track };
});

server.get('/api/tracks/:id/playlists', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  const trackId = Number(req.params.id);
  if (!trackId || !Number.isInteger(trackId) || trackId <= 0) {
    return reply.status(400).send({ error: 'Некорректный ID трека' });
  }
  const playlists = db.prepare(`
    SELECT p.id, p.name, p.cover_url, COUNT(pt_all.track_id) as track_count,
           CASE WHEN EXISTS (SELECT 1 FROM playlist_tracks pt WHERE pt.playlist_id = p.id AND pt.track_id = ?) THEN 1 ELSE 0 END as has_track
    FROM playlists p
    LEFT JOIN playlist_tracks pt_all ON p.id = pt_all.playlist_id
    WHERE p.user_id = ?
      AND p.deleted_at IS NULL
      AND COALESCE(p.is_daily_mix, 0) = 0
      AND LOWER(p.name) NOT LIKE '%daily mix%'
      AND LOWER(p.name) NOT LIKE '%микс дня%'
      AND LOWER(p.name) NOT LIKE '%ежедневный микс%'
    GROUP BY p.id
    ORDER BY p.created_at DESC
  `).all(trackId, req.user.id);

  return { playlists };
});

server.post('/api/tracks/:id/redownload', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  const trackId = Number(req.params.id);
  if (!trackId || !Number.isInteger(trackId) || trackId <= 0) {
    return reply.status(400).send({ error: 'Некорректный ID трека' });
  }
  const limitCheck = consumeRateLimit('redownload:' + req.user.id, 5, 60000);
  if (limitCheck.blocked) {
    return reply.status(429).send({ error: `Слишком много запросов на повторное скачивание. Подождите ${limitCheck.retryAfterSec || 60} сек.` });
  }
  const result = await redownloadTrackStudioMaster(trackId);
  if (!result.success) {
    return reply.status(500).send(result);
  }
  return result;
});

// ----------------- SPOTIFY IMPORT -----------------
server.post('/api/spotify/import', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  const limitCheck = consumeRateLimit('sp_import:' + req.user.id, 6, 60000);
  if (limitCheck.blocked) {
    return reply.status(429).send({ error: `Слишком много запросов на импорт. Подождите ${limitCheck.retryAfterSec || 60} сек.` });
  }

  const body = req.body || {};
  const { url } = body;
  if (!url || typeof url !== 'string') return reply.status(400).send({ error: 'Укажите ссылку на плейлист, альбом или трек Spotify' });
  const safeUrl = url.trim().slice(0, 2048);

  try {
    const playlistData = await fetchSpotifyPlaylist(safeUrl, req.user.id);
    if (!playlistData.tracks || playlistData.tracks.length === 0) {
      return reply.status(400).send({ error: 'Не удалось извлечь треки по указанной ссылке Spotify' });
    }

    let safeName = String(playlistData.name || 'Spotify Playlist').trim().slice(0, 100);
    const lowerSafeName = safeName.toLowerCase();
    if (
      lowerSafeName === 'любимые треки' || 
      lowerSafeName === 'liked songs' || 
      lowerSafeName.includes('daily mix') || 
      lowerSafeName.includes('микс дня') || 
      lowerSafeName.includes('ежедневный микс')
    ) {
      safeName = `${safeName} (Spotify)`.slice(0, 100);
    }
    const safeDesc = String(playlistData.description || 'Импортировано из Spotify').trim().slice(0, 500);
    const safeCoverUrl = playlistData.cover_url ? String(playlistData.cover_url).slice(0, 2048) : '';

    const resolvedEntity = await resolveSpotifyEntityInput(safeUrl);
    const cleanSpotifyId = resolvedEntity?.id || extractPlaylistId(safeUrl);

    // Check if user already has this playlist imported (by Spotify ID or matching title)
    let existingPlaylist: any = null;
    if (cleanSpotifyId) {
      existingPlaylist = db.prepare(`
        SELECT * FROM playlists 
        WHERE user_id = ? AND spotify_id LIKE ? AND deleted_at IS NULL AND COALESCE(is_daily_mix, 0) = 0
        ORDER BY id ASC LIMIT 1
      `).get(req.user.id, `%${cleanSpotifyId}%`);
    }

    if (!existingPlaylist && safeName) {
      existingPlaylist = db.prepare(`
        SELECT * FROM playlists 
        WHERE user_id = ? AND LOWER(name) = LOWER(?) AND deleted_at IS NULL AND COALESCE(is_daily_mix, 0) = 0
        ORDER BY id ASC LIMIT 1
      `).get(req.user.id, safeName);
    }

    if (existingPlaylist) {
      const playlistId = existingPlaylist.id;
      if (safeCoverUrl && (!existingPlaylist.cover_url || existingPlaylist.cover_url.includes('mosaic.scdn.co'))) {
        db.prepare('UPDATE playlists SET cover_url = ? WHERE id = ?').run(safeCoverUrl, playlistId);
      }

      // Existing tracks linked to this playlist
      const existingRows: any[] = db.prepare(`
        SELECT t.id, t.spotify_id, LOWER(t.title) as title, LOWER(t.artist) as artist
        FROM playlist_tracks pt
        JOIN tracks t ON pt.track_id = t.id
        WHERE pt.playlist_id = ?
      `).all(playlistId);

      // Determine which tracks from Spotify are not yet added to this playlist
      const missingTracks = playlistData.tracks.filter((st) => {
        return !existingRows.some((er) => {
          if (st.id && er.spotify_id && er.spotify_id === st.id) return true;
          return er.title === st.title.toLowerCase().trim() && er.artist === st.artist.toLowerCase().trim();
        });
      });

      if (missingTracks.length === 0) {
        return {
          success: true,
          playlistId,
          playlistName: existingPlaylist.name,
          alreadyUpToDate: true,
          totalTracks: existingRows.length,
          newTracks: 0,
          message: 'Все треки из этого плейлиста уже загружены!'
        };
      }

      // Enqueue only the missing tracks
      const jobId = Math.random().toString(36).substring(2, 10);
      const totalCount = existingRows.length + missingTracks.length;

      db.prepare(`
        INSERT INTO download_jobs (id, user_id, playlist_id, playlist_name, total_tracks, downloaded_tracks, status)
        VALUES (?, ?, ?, ?, ?, ?, 'downloading')
      `).run(jobId, req.user.id, playlistId, existingPlaylist.name, totalCount, existingRows.length);

      enqueuePlaylistDownload(jobId, req.user.id, playlistId, missingTracks);

      return {
        success: true,
        jobId,
        playlistId,
        playlistName: existingPlaylist.name,
        isUpdate: true,
        newTracks: missingTracks.length,
        totalTracks: totalCount,
        message: `Найдено новых треков: ${missingTracks.length}. Загрузка начата.`
      };
    }

    // Create new playlist in DB
    const pInfo = db.prepare(`
      INSERT INTO playlists (user_id, name, description, cover_url, spotify_id, is_daily_mix)
      VALUES (?, ?, ?, ?, ?, 0)
    `).run(
      req.user.id,
      safeName,
      safeDesc,
      safeCoverUrl,
      safeUrl
    );

    const playlistId = Number(pInfo.lastInsertRowid);
    const jobId = Math.random().toString(36).substring(2, 10);

    // Create download job
    db.prepare(`
      INSERT INTO download_jobs (id, user_id, playlist_id, playlist_name, total_tracks, downloaded_tracks, status)
      VALUES (?, ?, ?, ?, ?, 0, 'downloading')
    `).run(jobId, req.user.id, playlistId, safeName, playlistData.tracks.length);

    // Enqueue background throttled download
    enqueuePlaylistDownload(jobId, req.user.id, playlistId, playlistData.tracks);

    return {
      success: true,
      jobId,
      playlistId,
      playlistName: safeName,
      totalTracks: playlistData.tracks.length
    };
  } catch (err: any) {
    return reply.status(500).send({ error: err.message || 'Ошибка парсинга Spotify' });
  }
});

server.get('/api/spotify/jobs', { preHandler: [(server as any).authenticate] }, async (req: any) => {
  const jobs = db.prepare(`
    SELECT * FROM download_jobs
    WHERE user_id = ?
    ORDER BY created_at DESC
    LIMIT 10
  `).all(req.user.id);
  return { jobs };
});

server.delete('/api/spotify/jobs/:id', { preHandler: [(server as any).authenticate] }, async (req: any) => {
  db.prepare('DELETE FROM download_jobs WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
  return { success: true };
});

server.delete('/api/spotify/jobs', { preHandler: [(server as any).authenticate] }, async (req: any) => {
  db.prepare("DELETE FROM download_jobs WHERE user_id = ? AND status IN ('completed', 'failed')").run(req.user.id);
  return { success: true };
});

server.post('/api/playlists/:id/resume', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  const playlistId = Number(req.params.id);
  if (!playlistId || !Number.isInteger(playlistId) || playlistId <= 0) {
    return reply.status(400).send({ error: 'Некорректный ID плейлиста' });
  }
  const limitCheck = consumeRateLimit('pl_resume:' + req.user.id, 5, 60000);
  if (limitCheck.blocked) {
    return reply.status(429).send({ error: `Слишком много запросов на возобновление скачивания. Подождите ${limitCheck.retryAfterSec || 60} сек.` });
  }

  const playlist = db.prepare('SELECT id FROM playlists WHERE id = ? AND user_id = ? AND deleted_at IS NULL').get(playlistId, req.user.id);
  if (!playlist) {
    return reply.status(404).send({ error: 'Плейлист не найден или нет доступа' });
  }
  const result = await resumePlaylistDownload(playlistId);
  return result;
});

// ----------------- SPOTIFY OAUTH & ADVANCED IMPORT -----------------
server.get('/api/spotify/status', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  if (!isAdmin(req)) {
    return reply.status(403).send({ error: 'Доступ разрешен только администратору' });
  }
  const creds = getSpotifyCredentials();
  const userRow: any = db.prepare('SELECT spotify_access_token, spotify_display_name, spotify_user_id FROM users WHERE id = ?').get(req.user.id);
  const host = getSafeHost(req);
  const proto = getSafeProto(req);
  const redirectUri = `${proto}://${host}/api/spotify/callback`;

  const hasCredentials = Boolean(creds.clientId && creds.clientSecret);
  const isConnected = Boolean(userRow?.spotify_access_token);
  const userIsAdmin = isAdmin(req);

  return {
    hasCredentials,
    hasDbCredentials: creds.hasDbCredentials,
    hasEnvCredentials: creds.hasEnvCredentials,
    isConnected,
    apiCooldown: getSpotifyApiCooldownStatus(),
    clientId: userIsAdmin ? (creds.clientId || '') : (creds.clientId ? `${creds.clientId.slice(0, 6)}...` : ''),
    redirectUri,
    spotifyDisplayName: userRow?.spotify_display_name || userRow?.spotify_user_id || null,
    updatedAt: new Date().toISOString()
  };
});

server.post('/api/spotify/credentials', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  if (!isAdmin(req)) {
    return reply.status(403).send({ error: 'Доступ разрешен только администратору' });
  }

  const body = req.body || {};
  const rawClientId = body.clientId ?? body.spotify_client_id ?? '';
  const rawClientSecret = body.clientSecret ?? body.spotify_client_secret ?? '';

  if (typeof rawClientId !== 'string' || typeof rawClientSecret !== 'string') {
    return reply.status(400).send({ error: 'Client ID и Client Secret должны быть строками' });
  }

  const clientId = rawClientId.trim();
  const clientSecret = rawClientSecret.trim();

  if (!clientId || !clientSecret) {
    return reply.status(400).send({ error: 'Client ID и Client Secret обязательны' });
  }
  if (clientId.length > 128 || clientSecret.length > 128) {
    return reply.status(400).send({ error: 'Длина ключей не может превышать 128 символов' });
  }

  db.prepare(`INSERT INTO app_settings (key, value) VALUES ('spotify_client_id', ?) ON CONFLICT(key) DO UPDATE SET value = ?`).run(clientId, clientId);
  db.prepare(`INSERT INTO app_settings (key, value) VALUES ('spotify_client_secret', ?) ON CONFLICT(key) DO UPDATE SET value = ?`).run(clientSecret, clientSecret);
  resetSpotifyClientTokenCache();

  return { success: true, message: 'Ключи Spotify успешно сохранены' };
});

server.delete('/api/spotify/credentials', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  if (!isAdmin(req)) {
    return reply.status(403).send({ error: 'Доступ разрешен только администратору' });
  }

  const limitCheck = consumeRateLimit('sp_creds_del:' + req.user.id, 10, 60000);
  if (limitCheck.blocked) {
    return reply.status(429).send({ error: `Слишком много запросов. Подождите ${limitCheck.retryAfterSec || 60} сек.` });
  }

  clearSpotifyCredentials();
  return {
    success: true,
    message: 'Ключи Spotify удалены. Поиск, публичные ссылки и перенос списком продолжают работать без ключей.'
  };
});

server.get('/api/spotify/auth-url', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  if (!isAdmin(req)) {
    return reply.status(403).send({ error: 'Доступ разрешен только администратору' });
  }
  const limitCheck = consumeRateLimit('sp_auth_url:' + req.user.id, 10, 60000);
  if (limitCheck.blocked) {
    return reply.status(429).send({ error: `Слишком много запросов. Подождите ${limitCheck.retryAfterSec || 60} сек.` });
  }

  try {
    const userRow: any = db.prepare('SELECT spotify_access_token, spotify_display_name, spotify_user_id FROM users WHERE id = ?').get(req.user.id);
    const host = getSafeHost(req);
    const proto = getSafeProto(req);
    const redirectUri = `${proto}://${host}/api/spotify/callback`;
    const origin = `${proto}://${host}`;

    const creds = getSpotifyCredentials();
    if (!creds.clientId || !creds.clientSecret) {
      return {
        configured: false,
        isConnected: false,
        error: 'Spotify Client ID / Secret не настроены в Настройках'
      };
    }

    const authUrl = getSpotifyAuthUrl(req.user.id, redirectUri, origin);
    return {
      configured: true,
      authUrl,
      url: authUrl,
      redirectUri,
      isConnected: Boolean(userRow?.spotify_access_token),
      spotifyDisplayName: userRow?.spotify_display_name || userRow?.spotify_user_id || ''
    };
  } catch (err: any) {
    return reply.status(500).send({ error: err.message });
  }
});

server.get('/api/spotify/callback', async (req: any, reply: any) => {
  const clientIp = req.ip || req.raw?.socket?.remoteAddress || 'unknown';
  const limitCheck = consumeRateLimit('sp_cb:' + clientIp, 20, 60000);
  if (limitCheck.blocked) {
    return reply.status(429).send({ error: `Слишком много запросов callback. Подождите ${limitCheck.retryAfterSec || 60} сек.` });
  }

  const code = req.query.code;
  const state = req.query.state;
  const error = req.query.error;
  const acceptsJson = Boolean(req.headers.accept?.includes('application/json'));

  console.log('[Spotify Callback]', {
    url: req.raw.url,
    hasCode: Boolean(code),
    hasState: Boolean(state),
    error: error || null,
    acceptsJson
  });

  if (error || !code || !state) {
    console.warn('[Spotify Callback Missing Code/State]', { error, hasCode: Boolean(code), hasState: Boolean(state) });
    if (acceptsJson) {
      return reply.status(400).send({ error: error || 'Отсутствует код авторизации' });
    }
    return reply.redirect('/?spotify_error=' + encodeURIComponent(error || 'Отсутствует код авторизации'));
  }

  try {
    const result = await handleSpotifyOAuthCallback(code, state);
    console.log('[Spotify Callback Success]', { userId: (result as any)?.userId });
    if (acceptsJson) {
      return { success: true };
    }
    return reply.redirect('/?spotify_connected=1');
  } catch (err: any) {
    console.error('[Spotify OAuth Callback Error]', err.message);
    if (acceptsJson) {
      return reply.status(500).send({ error: err.message });
    }
    return reply.redirect('/?spotify_error=' + encodeURIComponent(err.message));
  }
});

server.post('/api/spotify/disconnect', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  if (!isAdmin(req)) {
    return reply.status(403).send({ error: 'Доступ разрешен только администратору' });
  }
  disconnectSpotify(req.user.id);
  return { success: true };
});

server.post('/api/spotify/import-liked', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  if (!isAdmin(req)) {
    return reply.status(403).send({ error: 'Доступ разрешен только администратору' });
  }
  const limitCheck = consumeRateLimit('sp_import_liked:' + req.user.id, 3, 60000);
  if (limitCheck.blocked) {
    return reply.status(429).send({ error: `Слишком много запросов на импорт любимых треков. Подождите ${limitCheck.retryAfterSec || 60} сек.` });
  }

  try {
    const playlistData = await fetchSpotifyLikedSongs(req.user.id);
    if (!playlistData.tracks || playlistData.tracks.length === 0) {
      return reply.status(400).send({ error: 'В вашем разделе «Любимые треки» Spotify нет песен' });
    }

    // Helper for robust title matching (removes remaster/feat noise)
    const cleanTitle = (str: string) => {
      return (str || '')
        .toLowerCase()
        .replace(/\s*\(feat\..*?\)/gi, '')
        .replace(/\s*\[feat\..*?\]/gi, '')
        .replace(/\s*\(remaster.*?\)/gi, '')
        .replace(/\s*\[remaster.*?\]/gi, '')
        .replace(/\s*-\s*remaster.*?$/gi, '')
        .trim();
    };

    // 1. Get tracks already in user's liked_tracks on this site
    // (Existing liked tracks on the site are NEVER deleted or modified)
    const existingLiked: any[] = db.prepare(`
      SELECT t.id, t.spotify_id, LOWER(t.title) as title, LOWER(t.artist) as artist
      FROM liked_tracks lt
      JOIN tracks t ON lt.track_id = t.id
      WHERE lt.user_id = ?
    `).all(req.user.id);

    // 2. Identify missing tracks that need to be added to liked_tracks
    const missingFromLiked = playlistData.tracks.filter((st) => {
      const stCleanT = cleanTitle(st.title);
      const stCleanA = (st.artist || '').toLowerCase().trim();
      return !existingLiked.some((er) => {
        if (st.id && er.spotify_id && er.spotify_id === st.id) return true;
        const erCleanT = cleanTitle(er.title);
        const erCleanA = (er.artist || '').toLowerCase().trim();
        return (
          er.title === st.title.toLowerCase().trim() &&
          er.artist === st.artist.toLowerCase().trim()
        ) || (
          erCleanT === stCleanT &&
          erCleanA === stCleanA
        );
      });
    });

    // 3. For any missing tracks that already exist in tracks table (on disk), link them immediately
    let immediatelyLinked = 0;
    const needDownload: typeof playlistData.tracks = [];

    const findOnDiskStmt = db.prepare(`
      SELECT id, spotify_id, file_path FROM tracks 
      WHERE (spotify_id IS NOT NULL AND spotify_id = ?) 
         OR (LOWER(title) = ? AND LOWER(artist) = ?)
      LIMIT 1
    `);

    const tracksToLink: { id: number; spotifyId?: string; hasSpotifyId: boolean }[] = [];

    for (const st of missingFromLiked) {
      const onDisk: any = findOnDiskStmt.get(st.id, st.title.toLowerCase().trim(), st.artist.toLowerCase().trim());
      if (onDisk && onDisk.file_path && isPathInsideMusicDir(onDisk.file_path) && fs.existsSync(onDisk.file_path)) {
        tracksToLink.push({ id: onDisk.id, spotifyId: st.id, hasSpotifyId: Boolean(onDisk.spotify_id) });
        immediatelyLinked++;
      } else {
        needDownload.push(st);
      }
    }

    if (tracksToLink.length > 0) {
      const insertLikeStmt = db.prepare('INSERT OR IGNORE INTO liked_tracks (user_id, track_id) VALUES (?, ?)');
      const updateSpotifyIdStmt = db.prepare('UPDATE tracks SET spotify_id = ? WHERE id = ?');
      const linkBatchTx = db.transaction((items: typeof tracksToLink) => {
        for (const item of items) {
          insertLikeStmt.run(req.user.id, item.id);
          if (item.spotifyId && !item.hasSpotifyId) {
            try {
              updateSpotifyIdStmt.run(item.spotifyId, item.id);
            } catch (_) {}
          }
        }
      });
      linkBatchTx(tracksToLink);
    }

    const totalCountRow: any = db.prepare('SELECT COUNT(*) as cnt FROM liked_tracks WHERE user_id = ?').get(req.user.id);

    if (immediatelyLinked > 0) {
      broadcastToUser(req.user.id, { type: 'LIKES_UPDATED' });
    }

    if (needDownload.length === 0) {
      return {
        success: true,
        alreadyUpToDate: true,
        totalTracks: totalCountRow?.cnt || 0,
        newTracks: immediatelyLinked,
        message: immediatelyLinked > 0
          ? `Догружено новых треков: ${immediatelyLinked}. Все треки с сайта сохранены!`
          : 'Все треки из Spotify уже есть в вашем разделе «Любимые треки». Никакие треки с сайта не удалялись.'
      };
    }

    const jobId = Math.random().toString(36).substring(2, 10);
    const totalCount = (totalCountRow?.cnt || 0) + needDownload.length;

    db.prepare(`
      INSERT INTO download_jobs (id, user_id, playlist_id, playlist_name, total_tracks, downloaded_tracks, status)
      VALUES (?, ?, NULL, 'Любимые треки', ?, ?, 'downloading')
    `).run(jobId, req.user.id, totalCount, totalCountRow?.cnt || 0);

    enqueuePlaylistDownload(jobId, req.user.id, null, needDownload, 0, true);

    return {
      success: true,
      jobId,
      newTracks: needDownload.length,
      totalTracks: totalCount,
      message: `Найдено новых треков для догрузки: ${needDownload.length}. Треки с сайта не удаляются и остаются в сохранности.`
    };
  } catch (err: any) {
    const msg = String(err?.message || 'Ошибка импорта любимых треков');
    const code = msg.includes('(403)') ? 403 : msg.includes('Требуется подключить аккаунт Spotify') ? 400 : 500;
    return reply.status(code).send({ error: msg });
  }
});

const activeUserPlaylistsImports = new Set<number>();

server.post('/api/spotify/import-user-playlists', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  if (!isAdmin(req)) {
    return reply.status(403).send({ error: 'Доступ разрешен только администратору' });
  }
  const limitCheck = consumeRateLimit('sp_import_user_pl:' + req.user.id, 3, 60000);
  if (limitCheck.blocked) {
    return reply.status(429).send({ error: `Слишком много запросов на импорт плейлистов. Подождите ${limitCheck.retryAfterSec || 60} сек.` });
  }

  if (activeUserPlaylistsImports.has(req.user.id)) {
    return reply.status(409).send({ error: 'Синхронизация плейлистов уже выполняется. Дождитесь завершения.' });
  }
  activeUserPlaylistsImports.add(req.user.id);

  try {
    const spotifyPlaylists = await fetchSpotifyUserPlaylists(req.user.id);
    if (!spotifyPlaylists || spotifyPlaylists.length === 0) {
      activeUserPlaylistsImports.delete(req.user.id);
      return { success: true, message: 'В вашем аккаунте Spotify не найдено плейлистов', totalPlaylists: 0, queuedPlaylists: 0 };
    }

    const playlistsToQueue: { id: number; name: string }[] = [];
    const findPlStmt = db.prepare('SELECT id FROM playlists WHERE user_id = ? AND spotify_id = ? AND deleted_at IS NULL');
    const insertPlStmt = db.prepare(`
      INSERT INTO playlists (user_id, name, description, cover_url, spotify_id)
      VALUES (?, ?, ?, ?, ?)
    `);

    for (const sp of spotifyPlaylists) {
      if (!sp || !sp.id) continue;
      const cleanSpId = String(sp.id).trim().slice(0, 100);
      let safeName = String(sp.name || 'Spotify Playlist').trim().slice(0, 100);
      const lowerName = safeName.toLowerCase();
      if (
        lowerName === 'любимые треки' || 
        lowerName === 'liked songs' || 
        lowerName.includes('daily mix') || 
        lowerName.includes('микс дня') || 
        lowerName.includes('ежедневный микс')
      ) {
        safeName = `${safeName} (Spotify)`.slice(0, 100);
      }
      const safeDesc = sp.description ? String(sp.description).trim().slice(0, 500) : 'Импортировано из Spotify';
      const safeCover = sp.cover_url ? String(sp.cover_url).trim().slice(0, 2048) : null;

      let existing: any = findPlStmt.get(req.user.id, cleanSpId);
      let playlistId: number;

      if (!existing) {
        const info = insertPlStmt.run(req.user.id, safeName, safeDesc, safeCover, cleanSpId);
        playlistId = Number(info.lastInsertRowid);
      } else {
        playlistId = existing.id;
      }
      playlistsToQueue.push({ id: playlistId, name: safeName });
    }

    // Queue sequentially in background with polite delay to avoid Spotify API 429 rate limit
    (async () => {
      try {
        for (const item of playlistsToQueue) {
          try {
            await resumePlaylistDownload(item.id);
            // Wait 600ms between playlist expansions to respect Spotify API rate limit
            await new Promise((r) => setTimeout(r, 600));
          } catch (err: any) {
            console.warn(`[Sync Playlist Background] Failed to queue ${item.name}:`, err.message);
          }
        }
      } finally {
        activeUserPlaylistsImports.delete(req.user.id);
      }
    })().catch((err) => console.error('[Sync Playlists Fatal]', err));

    return {
      success: true,
      message: `Начата синхронизация ${playlistsToQueue.length} плейлистов из Spotify`,
      totalPlaylists: spotifyPlaylists.length,
      queuedPlaylists: playlistsToQueue.length
    };
  } catch (err: any) {
    activeUserPlaylistsImports.delete(req.user.id);
    const msg = String(err?.message || 'Ошибка импорта плейлистов');
    const code = msg.includes('(403)') ? 403 : msg.includes('Требуется подключить аккаунт Spotify') ? 400 : 500;
    return reply.status(code).send({ error: msg });
  }
});

server.post('/api/spotify/import-list', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  const limitCheck = consumeRateLimit('sp_import_list:' + req.user.id, 5, 60000);
  if (limitCheck.blocked) {
    return reply.status(429).send({ error: `Слишком много запросов на импорт списка. Подождите ${limitCheck.retryAfterSec || 60} сек.` });
  }

  const body = req.body || {};
  const { text, playlistName, playlistId: requestedPlaylistId } = body;
  if (!text || typeof text !== 'string' || !text.trim()) {
    return reply.status(400).send({ error: 'Вставьте список треков или ссылок' });
  }

  if (text.length > 200 * 1024) {
    return reply.status(400).send({ error: 'Текст списка слишком большой (максимум 200 КБ)' });
  }

  const lines = text.split(/\r?\n/).filter(l => l.trim().length > 0);
  if (lines.length > 500) {
    return reply.status(400).send({ error: 'Превышен лимит строк для разового импорта (максимум 500 треков)' });
  }
  if (lines.some(l => l.length > 1000)) {
    return reply.status(400).send({ error: 'Длина одной строки не может превышать 1000 символов' });
  }

  try {
    const tracks = await parseTrackListText(text, req.user.id);
    if (!tracks || tracks.length === 0) {
      return reply.status(400).send({ error: 'Не удалось распознать ни одного трека из текста' });
    }

    let targetPlaylistId = requestedPlaylistId ? Number(requestedPlaylistId) : null;
    const sharedAlbumName =
      tracks.length >= 2 &&
      tracks[0]?.album &&
      tracks.every((t) => t.album === tracks[0].album)
        ? tracks[0].album
        : '';
    const safePlaylistName = typeof playlistName === 'string' ? playlistName.trim().slice(0, 100) : '';
    let finalPlaylistName = safePlaylistName || (sharedAlbumName ? sharedAlbumName.trim().slice(0, 100) : 'Импортированный список');

    const lFinal = finalPlaylistName.toLowerCase();
    if (lFinal === 'любимые треки' || lFinal === 'liked songs') {
      return reply.status(400).send({ error: 'Имя «Любимые треки» зарезервировано для системного раздела' });
    }
    if (lFinal.includes('daily mix') || lFinal.includes('микс дня') || lFinal.includes('ежедневный микс')) {
      return reply.status(400).send({ error: 'Имя содержит зарезервированное обозначение Daily Mix' });
    }

    if (targetPlaylistId) {
      const pl: any = db.prepare('SELECT id, name, cover_url, is_daily_mix FROM playlists WHERE id = ? AND user_id = ? AND deleted_at IS NULL').get(targetPlaylistId, req.user.id);
      if (pl) {
        if (pl.is_daily_mix) {
          return reply.status(400).send({ error: 'Нельзя добавлять треки в ежедневный микс' });
        }
        finalPlaylistName = pl.name;
        if (!pl.cover_url && tracks[0]?.cover_url) {
          db.prepare('UPDATE playlists SET cover_url = ? WHERE id = ?').run(String(tracks[0].cover_url).slice(0, 2048), targetPlaylistId);
        }
      } else {
        targetPlaylistId = null;
      }
    }

    if (!targetPlaylistId) {
      const existing: any = db.prepare('SELECT id, cover_url FROM playlists WHERE user_id = ? AND deleted_at IS NULL AND COALESCE(is_daily_mix, 0) = 0 AND LOWER(name) = LOWER(?)').get(req.user.id, finalPlaylistName);
      if (existing) {
        targetPlaylistId = existing.id;
        if (!existing.cover_url && tracks[0]?.cover_url) {
          db.prepare('UPDATE playlists SET cover_url = ? WHERE id = ?').run(String(tracks[0].cover_url).slice(0, 2048), targetPlaylistId);
        }
      } else {
        const safeCover = tracks[0]?.cover_url ? String(tracks[0].cover_url).slice(0, 2048) : '';
        const pInfo = db.prepare(`
          INSERT INTO playlists (user_id, name, description, cover_url, is_daily_mix)
          VALUES (?, ?, 'Импортировано из списка треков', ?, 0)
        `).run(req.user.id, finalPlaylistName, safeCover);
        targetPlaylistId = Number(pInfo.lastInsertRowid);
      }
    }

    const existingRows: any[] = db.prepare(`
      SELECT t.id, t.spotify_id, LOWER(t.title) as title, LOWER(t.artist) as artist
      FROM playlist_tracks pt
      JOIN tracks t ON pt.track_id = t.id
      WHERE pt.playlist_id = ?
    `).all(targetPlaylistId);

    const missingTracks = tracks.filter((st) => {
      return !existingRows.some((er) => {
        if (st.id && er.spotify_id && er.spotify_id === st.id) return true;
        return er.title === st.title.toLowerCase().trim() && er.artist === st.artist.toLowerCase().trim();
      });
    });

    if (missingTracks.length === 0) {
      return {
        success: true,
        playlistId: targetPlaylistId,
        playlistName: finalPlaylistName,
        alreadyUpToDate: true,
        totalTracks: existingRows.length,
        newTracks: 0,
        message: 'Все треки из списка уже загружены в этот плейлист!'
      };
    }

    const jobId = Math.random().toString(36).substring(2, 10);
    const totalCount = existingRows.length + missingTracks.length;

    db.prepare(`
      INSERT INTO download_jobs (id, user_id, playlist_id, playlist_name, total_tracks, downloaded_tracks, status)
      VALUES (?, ?, ?, ?, ?, ?, 'downloading')
    `).run(jobId, req.user.id, targetPlaylistId, finalPlaylistName, totalCount, existingRows.length);

    enqueuePlaylistDownload(jobId, req.user.id, targetPlaylistId, missingTracks);

    return {
      success: true,
      jobId,
      playlistId: targetPlaylistId,
      playlistName: finalPlaylistName,
      newTracks: missingTracks.length,
      totalTracks: totalCount,
      message: `Распознано треков: ${missingTracks.length}. Загрузка начата.`
    };
  } catch (err: any) {
    return reply.status(500).send({ error: err.message || 'Ошибка импорта списка треков' });
  }
});

// ----------------- SEARCH (LOCAL MEDIATHEQUE & SPOTIFY) -----------------
function batchMatchLocalTracks(tracks: any[]): Map<string, any> {
  const result = new Map<string, any>();
  if (!tracks || tracks.length === 0) return result;

  const validIds = tracks.map((t) => t.id).filter(Boolean);
  if (validIds.length > 0) {
    const placeholders = validIds.map(() => '?').join(',');
    const matched: any[] = db.prepare(`SELECT * FROM tracks WHERE spotify_id IN (${placeholders})`).all(...validIds);
    for (const m of matched) {
      if (m.spotify_id && m.file_path && isPathInsideMusicDir(m.file_path) && fs.existsSync(m.file_path)) {
        result.set(`id:${m.spotify_id}`, m);
      }
    }
  }

  const findByTitleArtistStmt = db.prepare(`
    SELECT * FROM tracks 
    WHERE LOWER(title) = LOWER(?) AND LOWER(artist) = LOWER(?) 
    LIMIT 1
  `);

  for (const t of tracks) {
    if (t.id && result.has(`id:${t.id}`)) continue;
    const match: any = findByTitleArtistStmt.get(t.title, t.artist);
    if (match && match.file_path && isPathInsideMusicDir(match.file_path) && fs.existsSync(match.file_path)) {
      const key = t.id ? `id:${t.id}` : `ta:${(t.artist || '').toLowerCase().trim()}:::${(t.title || '').toLowerCase().trim()}`;
      result.set(key, match);
    }
  }

  return result;
}

server.get('/api/search', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  const limitCheck = consumeRateLimit('search:' + req.user.id, 30, 60000);
  if (limitCheck.blocked) {
    return reply.status(429).send({ error: `Слишком много поисковых запросов. Подождите ${limitCheck.retryAfterSec || 60} сек.` });
  }

  const query = (req.query.q || '').trim().slice(0, 200);
  if (!query) {
    return { localTracks: [], spotifyTracks: [] };
  }

  // Check if the search query is a direct Spotify URL/URI (track, album, playlist, artist, or short link)
  const parsedEntity = await resolveSpotifyEntityInput(query);
  if (parsedEntity) {
    let spotifyRaw: any[] = [];
    try {
      const collection = await fetchSpotifyPlaylist(query, req.user?.id);
      spotifyRaw = (collection.tracks || []).slice(0, 50);
    } catch (err: any) {
      console.warn('[Search Spotify URL Error]', err.message);
    }

    const localMatchMap = batchMatchLocalTracks(spotifyRaw);
    const localTracks: any[] = [];
    const spotifyTracks = spotifyRaw.map((st) => {
      const key = (st.id && localMatchMap.has(`id:${st.id}`))
        ? `id:${st.id}`
        : `ta:${(st.artist || '').toLowerCase().trim()}:::${(st.title || '').toLowerCase().trim()}`;
      const matchedLocal: any = localMatchMap.get(key) || null;

      if (matchedLocal && !localTracks.some((lt) => lt.id === matchedLocal.id)) {
        localTracks.push(sanitizeTrackForClient(matchedLocal));
      }

      return {
        ...st,
        is_downloaded: !!matchedLocal,
        local_track_id: matchedLocal?.id || null,
        local_track: sanitizeTrackForClient(matchedLocal) || null
      };
    });

    return { localTracks, spotifyTracks };
  }

  // 1. Search Local Database (up to 5 tracks, deduplicated by title & artist)
  const escapedQuery = query.replace(/[%_\\]/g, '\\$&');
  const localTracks = db.prepare(`
    SELECT id, title, artist, album, duration_ms, cover_url, spotify_id,
           CASE WHEN file_path IS NOT NULL AND file_path != '' THEN 1 ELSE 0 END as is_downloaded
    FROM tracks
    WHERE LOWER(title) LIKE LOWER(?) ESCAPE '\\' 
       OR LOWER(artist) LIKE LOWER(?) ESCAPE '\\' 
       OR LOWER(album) LIKE LOWER(?) ESCAPE '\\'
    GROUP BY LOWER(title), LOWER(artist)
    ORDER BY
      CASE WHEN LOWER(title) = LOWER(?) THEN 1
           WHEN LOWER(title) LIKE LOWER(?) ESCAPE '\\' THEN 2
           ELSE 3 END
    LIMIT 5
  `).all(`%${escapedQuery}%`, `%${escapedQuery}%`, `%${escapedQuery}%`, query, `${escapedQuery}%`);

  // 2. Search External Music APIs (Spotify OAuth / Deezer + iTunes in parallel, up to 12 tracks)
  let spotifyRaw: any[] = [];
  try {
    spotifyRaw = await searchSpotifyTracks(query, 12, req.user?.id);
  } catch (err: any) {
    console.warn('[Search External Error]', err.message);
  }

  // Batch match external tracks against local DB
  const localMatchMap = batchMatchLocalTracks(spotifyRaw);
  const spotifyTracks = spotifyRaw.map((st) => {
    const key = (st.id && localMatchMap.has(`id:${st.id}`))
      ? `id:${st.id}`
      : `ta:${(st.artist || '').toLowerCase().trim()}:::${(st.title || '').toLowerCase().trim()}`;
    const matchedLocal: any = localMatchMap.get(key) || null;

    return {
      ...st,
      is_downloaded: !!matchedLocal,
      local_track_id: matchedLocal?.id || null,
      local_track: sanitizeTrackForClient(matchedLocal) || null
    };
  });

  return { localTracks, spotifyTracks };
});

server.post('/api/tracks/download-single', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  const limitCheck = consumeRateLimit('dl_single:' + req.user.id, 10, 60000);
  if (limitCheck.blocked) {
    return reply.status(429).send({ error: `Слишком много запросов на скачивание трека. Подождите ${limitCheck.retryAfterSec || 60} сек.` });
  }

  const body = req.body || {};
  const { track, playlistId, isLikedOnly } = body;
  if (!track || !track.title || !track.artist) {
    return reply.status(400).send({ error: 'Трек не указан или отсутствуют данные' });
  }

  let validPlaylistId: number | undefined = undefined;
  if (playlistId !== undefined && playlistId !== null) {
    const pId = Number(playlistId);
    if (!Number.isInteger(pId) || pId <= 0) {
      return reply.status(400).send({ error: 'Некорректный ID плейлиста' });
    }
    validPlaylistId = pId;
  }

  // Sanitize and cap length to prevent DoS
  track.title = String(track.title).slice(0, 250);
  track.artist = String(track.artist).slice(0, 250);
  if (track.album) track.album = String(track.album).slice(0, 250);

  const result = await downloadSingleSpotifyTrackDirect(
    track,
    req.user.id,
    validPlaylistId,
    Boolean(isLikedOnly)
  );
  if (!result.success) {
    return reply.status(500).send({ error: result.error || 'Ошибка скачивания трека' });
  }
  const { downloadPromise: _dp, ...publicResult } = result;
  return {
    ...publicResult,
    track: publicResult.track ? sanitizeTrackForClient(publicResult.track) : undefined
  };
});

server.post('/api/tracks/play-instant', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  const limitCheck = consumeRateLimit('play_instant:' + req.user.id, 25, 60000);
  if (limitCheck.blocked) {
    return reply.status(429).send({ error: `Слишком много запросов на мгновенное воспроизведение. Подождите ${limitCheck.retryAfterSec || 60} сек.` });
  }

  const body = req.body || {};
  const { track } = body;
  if (!track || !track.title || !track.artist) {
    return reply.status(400).send({ error: 'Трек не указан или отсутствуют данные' });
  }

  // Sanitize and cap length to prevent DoS
  track.title = String(track.title).slice(0, 250);
  track.artist = String(track.artist).slice(0, 250);
  if (track.album) track.album = String(track.album).slice(0, 250);

  if (isTrackBlacklistedForUser(req.user.id, track.title, track.artist, track.id)) {
    return reply.status(400).send({ error: 'Трек находится в черном списке' });
  }

  // 1. Check if track already exists locally in DB
  const existing: any = db.prepare(`
    SELECT * FROM tracks 
    WHERE (spotify_id IS NOT NULL AND spotify_id = ?) 
       OR (LOWER(title) = LOWER(?) AND LOWER(artist) = LOWER(?))
    LIMIT 1
  `).get(track.id || null, track.title, track.artist);

  if (existing && existing.file_path && isPathInsideMusicDir(existing.file_path) && fs.existsSync(existing.file_path)) {
    // Opportunistically queue quality upgrade in background if legacy .m4a or low bitrate
    queueTrackQualityUpgrade(existing);
    return {
      isExisting: true,
      isPreview: false,
      track: sanitizeTrackForClient(existing),
      streamUrl: `/api/stream/${existing.id}`
    };
  }

  // 2. Start background download asynchronously with deduplication
  // Resolves only when actual yt-dlp download completes (not when pending DB row is created)
  const bgPromise = downloadSingleSpotifyTrackDirect(track, req.user.id).then(async (res) => {
    if (res.downloading && res.downloadPromise) {
      return await res.downloadPromise;
    }
    return res;
  });
  bgPromise.then((res) => {
    if (res.success && res.track && !res.downloading) {
      broadcastToUser(req.user.id, {
        type: 'INSTANT_TRACK_DOWNLOADED',
        spotifyId: track.id || res.track.spotify_id || '',
        track: sanitizeTrackForClient(res.track)
      });
    }
  }).catch((err) => {
    console.warn('[Play Instant Background Download Error]', err.message);
  });

  // 3. Concurrently get Deezer 30s preview URL (typically resolves in 400-800ms)
  let previewUrl: string | null = null;
  let coverUrl = track.cover_url;
  let albumName = track.album;
  let durationMs = track.duration_ms;

  try {
    const dz = await resolveDeezerTrackInfo(track.artist, track.title);
    if (dz.preview) {
      previewUrl = dz.preview;
    }
    if (dz.cover_url && (!coverUrl || coverUrl.includes('mosaic.scdn.co'))) {
      coverUrl = dz.cover_url;
    }
    if (dz.album && !albumName) {
      albumName = dz.album;
    }
    if (dz.duration && (!durationMs || durationMs <= 0)) {
      durationMs = dz.duration * 1000;
    }
  } catch (_) {}

  // 4. If Deezer preview is available, return immediately (<300ms)!
  if (previewUrl) {
    return {
      isExisting: false,
      isPreview: true,
      streamUrl: previewUrl,
      track: {
        id: -Date.now(),
        title: track.title,
        artist: track.artist,
        album: albumName || '',
        duration_ms: durationMs || 180000,
        cover_url: coverUrl || '',
        spotify_id: track.id,
        isPreview: true
      }
    };
  }

  // 5. Fallback if no Deezer preview: check if background download completes within 1.5s
  const quickResult = await Promise.race([
    bgPromise,
    new Promise<{ timeout: true }>((resolve) => setTimeout(() => resolve({ timeout: true }), 1500))
  ]);

  if ('success' in quickResult && quickResult.success && quickResult.track && !quickResult.downloading) {
    return {
      isExisting: true,
      isPreview: false,
      track: sanitizeTrackForClient(quickResult.track),
      streamUrl: `/api/stream/${quickResult.track.id}`
    };
  }

  // 6. Otherwise NEVER block the HTTP connection! Return pending download status immediately
  return {
    isExisting: false,
    isPreview: false,
    isPendingDownload: true,
    track: {
      id: -Date.now(),
      title: track.title,
      artist: track.artist,
      album: albumName || '',
      duration_ms: durationMs || 180000,
      cover_url: coverUrl || '',
      spotify_id: track.id,
      isPreview: false
    }
  };
});

server.get('/api/tracks/quality-stats', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  if (!isAdmin(req)) {
    return reply.status(403).send({ error: 'Доступ разрешен только администратору' });
  }
  return getQualityAuditStats();
});

server.post('/api/tracks/upgrade-quality', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  if (!isAdmin(req)) {
    return reply.status(403).send({ error: 'Доступ разрешен только администратору' });
  }
  return await reDownloadAllTracksInHighQuality();
});

server.get('/api/tracks/upgrade-quality/status', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  if (!isAdmin(req)) {
    return reply.status(403).send({ error: 'Доступ разрешен только администратору' });
  }
  return getUpgradeProgress();
});

server.post('/api/tracks/upgrade-quality/stop', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  if (!isAdmin(req)) {
    return reply.status(403).send({ error: 'Доступ разрешен только администратору' });
  }
  return { stopped: stopQualityUpgrade() };
});

server.get('/api/downloads/scheduler/status', { preHandler: [(server as any).authenticate] }, async () => {
  return getDownloadSchedulerStats();
});

// ----------------- LIKES -----------------
server.get('/api/likes', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  const blVer = getUserBlacklistVersion(req.user.id);
  const stats: any = db.prepare(`
    SELECT COUNT(*) as count,
           COALESCE(MAX(lt.created_at), '') as maxAdded,
           COALESCE(TOTAL(lt.track_id), 0) as idSum,
           COALESCE(SUM(CASE WHEN t.file_path IS NOT NULL AND t.file_path != '' THEN 1 ELSE 0 END), 0) as dlCount
    FROM liked_tracks lt
    JOIN tracks t ON lt.track_id = t.id
    WHERE lt.user_id = ?
  `).get(req.user.id);

  const currentCount = Number(stats?.count) || 0;
  const currentMaxAdded = String(stats?.maxAdded || '');
  const idSum = Math.round(Number(stats?.idSum) || 0);
  const dlCount = Number(stats?.dlCount) || 0;
  const currentVersion = `v_likes_${req.user.id}_${currentCount}_${idSum}_${currentMaxAdded}_${blVer}_${dlCount}`;

  // Only switch playback context to Liked Songs when explicitly opened with ?version= (LikedSongs view)
  // or when no playlist was opened in the last 10 seconds (avoids background App.tsx loadLikes() clobbering active playlist)
  const prevCtx = recentUserContext.get(req.user.id);
  const playlistOpenedRecently =
    Boolean(prevCtx?.lastPlaylistId) && !prevCtx?.lastLiked && Date.now() - (prevCtx?.updatedAt || 0) < 10_000;
  const userCtx = !playlistOpenedRecently || Boolean(req.query?.version)
    ? updateUserPlaybackContext(req.user.id, { lastLiked: true })
    : prevCtx;
  if (userCtx?.lastRemoteQuality && userCtx?.lastRemoteFormat) {
    scheduleLikesHeadWarmup(req.user.id, userCtx.lastRemoteQuality, userCtx.lastRemoteFormat, 2);
  }

  if (req.query.version && req.query.version === currentVersion) {
    return { upToDate: true, version: currentVersion };
  }

  if (!req.query.version && applyJsonEtagAndCheck304(req, reply, currentVersion)) {
    return reply;
  }

  const rawTracks: any[] = db.prepare(`
    SELECT t.id, t.spotify_id, t.title, t.artist, t.album, t.duration_ms, t.cover_url, lt.created_at as added_at,
           CASE WHEN t.file_path IS NOT NULL AND t.file_path != '' THEN 1 ELSE 0 END as is_downloaded
    FROM liked_tracks lt
    JOIN tracks t ON lt.track_id = t.id
    WHERE lt.user_id = ?
    ORDER BY lt.created_at DESC
  `).all(req.user.id) as any[];

  const validTracks = filterBlacklistedTracksForUser(req.user.id, rawTracks);
  return { version: currentVersion, tracks: validTracks };
});

server.post('/api/likes/:trackId', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  const trackId = Number(req.params.trackId);
  if (!trackId || !Number.isInteger(trackId) || trackId <= 0) {
    return reply.status(400).send({ error: 'Некорректный ID трека' });
  }
  const body = req.body || {};
  const explicitLiked = typeof body.liked === 'boolean' ? body.liked : null;
  const exists = !!db.prepare('SELECT 1 FROM liked_tracks WHERE user_id = ? AND track_id = ?').get(req.user.id, trackId);

  let newLikedState: boolean;
  if (explicitLiked !== null) {
    newLikedState = explicitLiked;
  } else {
    newLikedState = !exists;
  }

  let trackRow: any = null;
  if (newLikedState) {
    trackRow = db.prepare(`
      SELECT id, spotify_id, title, artist, album, duration_ms, cover_url,
             CASE WHEN file_path IS NOT NULL AND file_path != '' THEN 1 ELSE 0 END as is_downloaded
      FROM tracks WHERE id = ?
    `).get(trackId);
    if (!trackRow) {
      return reply.status(404).send({ error: 'Трек не найден' });
    }
    if (isTrackBlacklistedForUser(req.user.id, trackRow.title, trackRow.artist, trackRow.spotify_id)) {
      return reply.status(400).send({ error: 'Трек находится в черном списке' });
    }
    db.prepare('INSERT OR IGNORE INTO liked_tracks (user_id, track_id) VALUES (?, ?)').run(req.user.id, trackId);
  } else {
    db.prepare('DELETE FROM liked_tracks WHERE user_id = ? AND track_id = ?').run(req.user.id, trackId);
  }

  broadcastToUser(req.user.id, {
    type: 'LIKES_UPDATED',
    trackId,
    liked: newLikedState,
    track: trackRow || null,
  });

  scheduleUserRatingRefresh(req.user.id);
  return { liked: newLikedState };
});

// ----------------- BLACKLIST (SETTINGS) -----------------
server.get('/api/blacklist', { preHandler: [(server as any).authenticate] }, async (req: any) => {
  const list = db.prepare(`
    SELECT * FROM blacklist WHERE user_id = ? ORDER BY created_at DESC
  `).all(req.user.id);
  return { blacklist: list };
});

server.post('/api/blacklist', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  const limitCheck = consumeRateLimit('blacklist_add:' + req.user.id, 30, 60000);
  if (limitCheck.blocked) {
    return reply.status(429).send({ error: `Слишком много запросов к черному списку. Подождите ${limitCheck.retryAfterSec || 60} сек.` });
  }

  const countRow: any = db.prepare('SELECT COUNT(*) as count FROM blacklist WHERE user_id = ?').get(req.user.id);
  if ((countRow?.count || 0) >= 1000) {
    return reply.status(400).send({ error: 'Превышен лимит записей в черном списке (максимум 1000)' });
  }

  const body = req.body || {};
  let { title, artist, spotify_id, track_id } = body;
  if (!title || !artist) return reply.status(400).send({ error: 'Название и артист обязательны' });
  title = String(title).trim().slice(0, 200);
  artist = String(artist).trim().slice(0, 200);
  spotify_id = spotify_id ? String(spotify_id).trim().slice(0, 64) : '';

  // 1. Add to blacklist if not already added
  const existing = db.prepare(
    'SELECT id FROM blacklist WHERE user_id = ? AND LOWER(title) = LOWER(?) AND LOWER(artist) = LOWER(?)'
  ).get(req.user.id, title, artist);
  if (!existing) {
    db.prepare(`
      INSERT INTO blacklist (user_id, title, artist, spotify_id)
      VALUES (?, ?, ?, ?)
    `).run(req.user.id, title, artist, spotify_id || '');
    invalidateUserBlacklistCache(req.user.id);
  }

  // 2. Immediately cancel in-flight / queued downloads for this track/artist in downloader
  cancelBlacklistedDownloads(req.user.id, title, artist, spotify_id);

  // 3. Remove banned track (or all tracks by artist ONLY if title === '*') from playlists & likes owned by this user
  const targetTrackIds: number[] = [];
  if (track_id !== undefined && track_id !== null) {
    const parsedTrackId = Number(track_id);
    if (Number.isInteger(parsedTrackId) && parsedTrackId > 0) {
      targetTrackIds.push(parsedTrackId);
    }
  }

  let matchingTracks: any[] = [];
  if (title === '*') {
    // Explicit artist-wide ban: find all tracks matching this artist pattern
    const escapedArtist = artist.toLowerCase().replace(/([%_\\])/g, '\\$1');
    const candidates: any[] = db.prepare(`
      SELECT id, artist FROM tracks
      WHERE LOWER(artist) LIKE ? ESCAPE '\\'
    `).all(`%${escapedArtist}%`);
    matchingTracks = candidates.filter((c) => matchesArtistPattern(c.artist || '', artist));
  } else {
    // Single-track ban: remove ONLY this specific track, never other tracks by the same artist
    matchingTracks = db.prepare(`
      SELECT id FROM tracks 
      WHERE (LOWER(title) = LOWER(?) AND LOWER(artist) = LOWER(?))
         OR (? != '' AND spotify_id = ?)
    `).all(title, artist, spotify_id || '', spotify_id || '');
  }

  for (const mt of matchingTracks) {
    if (!targetTrackIds.includes(mt.id)) {
      targetTrackIds.push(mt.id);
    }
  }

  if (targetTrackIds.length > 0) {
    const placeholders = targetTrackIds.map(() => '?').join(',');
    db.prepare(`
      DELETE FROM playlist_tracks 
      WHERE track_id IN (${placeholders}) 
        AND playlist_id IN (SELECT id FROM playlists WHERE user_id = ?)
    `).run(...targetTrackIds, req.user.id);

    db.prepare(`
      DELETE FROM liked_tracks 
      WHERE user_id = ? AND track_id IN (${placeholders})
    `).run(req.user.id, ...targetTrackIds);
  }

  // 4. Clean up daily_mix_tracks_json for all Daily Mixes of this user
  const userDailyMixes: any[] = db.prepare(`
    SELECT id, daily_mix_tracks_json FROM playlists 
    WHERE user_id = ? AND (is_daily_mix = 1 OR name LIKE 'Daily Mix%' OR name LIKE 'Микс дня%')
  `).all(req.user.id);

  const lTitle = title.toLowerCase().trim();
  const lArtist = artist.toLowerCase().trim();
  const primaryArtist = lArtist.split(/[,&/]| feat\.? | ft\.? /i)[0].trim();

  for (const dm of userDailyMixes) {
    if (!dm.daily_mix_tracks_json) continue;
    try {
      const dmTracks: any[] = JSON.parse(dm.daily_mix_tracks_json);
      const filtered = dmTracks.filter((t: any) => {
        if (spotify_id && t.id === spotify_id) return false;
        const tTitle = (t.title || '').toLowerCase().trim();
        const tArtist = (t.artist || '').toLowerCase().trim();
        const matchArtist = matchesArtistPattern(tArtist, lArtist);
        const matchTitle = tTitle === lTitle || lTitle === '*';
        return !(matchArtist && matchTitle);
      });
      if (filtered.length !== dmTracks.length) {
        db.prepare('UPDATE playlists SET daily_mix_tracks_json = ? WHERE id = ?').run(
          JSON.stringify(filtered),
          dm.id
        );
      }
    } catch (_) {}
  }

  invalidateUserBlacklistCache(req.user.id);
  invalidateUserRecCache(req.user.id);
  scheduleUserRatingRefresh(req.user.id);
  return { success: true, removedCount: targetTrackIds.length };
});

server.delete('/api/blacklist/:id', { preHandler: [(server as any).authenticate] }, async (req: any) => {
  db.prepare('DELETE FROM blacklist WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
  invalidateUserBlacklistCache(req.user.id);
  invalidateUserRecCache(req.user.id);
  scheduleUserRatingRefresh(req.user.id);
  return { success: true };
});

// ----------------- RECOMMENDATIONS & SMART SHUFFLE -----------------
server.get('/api/recommendations', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  const limitCheck = consumeRateLimit('recs:' + req.user.id, 20, 60000);
  if (limitCheck.blocked) {
    return reply.status(429).send({ error: `Слишком много запросов рекомендаций. Подождите ${limitCheck.retryAfterSec || 60} сек.` });
  }

  const rawPlaylistId = req.query.playlistId !== undefined ? Number(req.query.playlistId) : null;
  const playlistId =
    rawPlaylistId !== null && Number.isInteger(rawPlaylistId) && rawPlaylistId > 0
      ? rawPlaylistId
      : null;

  const rawArtists = req.query.artists ? String(req.query.artists).slice(0, 2500) : '';
  const artistSeparator = rawArtists.includes('|') ? '|' : ',';
  const artistsQuery = rawArtists
    ? rawArtists
        .split(artistSeparator)
        .slice(0, 25)
        .map((a) => a.trim().slice(0, 100))
        .filter(Boolean)
    : [];

  const rawExcludeIds = req.query.excludeIds ? String(req.query.excludeIds).slice(0, 4000) : '';
  const excludeTrackIds = rawExcludeIds
    ? rawExcludeIds
        .split(',')
        .slice(0, 300)
        .map((id) => Number(id.trim()))
        .filter((n) => Number.isInteger(n) && n > 0)
    : [];

  const rawLimit = req.query.limit !== undefined ? Number(req.query.limit) : 12;
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(25, Math.floor(rawLimit))) : 12;

  const recs = await getRecommendations(req.user.id, {
    playlistId,
    seedArtists: artistsQuery,
    excludeTrackIds,
    limit
  });
  return { recommendations: recs };
});

// ----------------- ARTIST PROFILE & DISCOGRAPHY -----------------
async function handleArtistProfileRequest(req: any, reply: any, rawName: string) {
  const limitCheck = consumeRateLimit('artist:' + req.user.id, 40, 60000);
  if (limitCheck.blocked) {
    return reply.status(429).send({ error: `Слишком много запросов исполнителя. Подождите ${limitCheck.retryAfterSec || 60} сек.` });
  }

  const name = String(rawName || '').trim().slice(0, 150);
  if (!name) {
    return reply.status(400).send({ error: 'Имя исполнителя не указано' });
  }

  try {
    return await getArtistProfile(name, req.user.id);
  } catch (err: any) {
    console.warn('[Artist Profile Error]', err.message);
    return reply.status(500).send({ error: 'Не удалось загрузить профиль исполнителя' });
  }
}

server.get('/api/artists/profile', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  return handleArtistProfileRequest(req, reply, req.query?.name || '');
});

server.get('/api/artists/tracks', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  const limitCheck = consumeRateLimit('artist_tracks:' + req.user.id, 40, 60000);
  if (limitCheck.blocked) {
    return reply.status(429).send({ error: `Слишком много запросов треков исполнителя. Подождите ${limitCheck.retryAfterSec || 60} сек.` });
  }

  const name = String(req.query?.name || '').trim().slice(0, 150);
  if (!name) {
    return reply.status(400).send({ error: 'Имя исполнителя не указано' });
  }

  const offset = Number(req.query?.offset ?? 0);
  const limit = Number(req.query?.limit ?? 50);
  const rawDeezerId = req.query?.deezerId !== undefined ? Number(req.query.deezerId) : null;
  const deezerId = rawDeezerId && Number.isInteger(rawDeezerId) && rawDeezerId > 0 ? rawDeezerId : null;

  try {
    return await getArtistPopularTracksPage(
      name,
      req.user.id,
      Number.isFinite(offset) ? offset : 0,
      Number.isFinite(limit) ? limit : 50,
      deezerId
    );
  } catch (err: any) {
    console.warn('[Artist Tracks Page Error]', err.message);
    return reply.status(500).send({ error: 'Не удалось загрузить дополнительные треки исполнителя' });
  }
});

server.get('/api/artists/albums/:source/:albumId/tracks', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  const limitCheck = consumeRateLimit('artist_album:' + req.user.id, 40, 60000);
  if (limitCheck.blocked) {
    return reply.status(429).send({ error: `Слишком много запросов альбома. Подождите ${limitCheck.retryAfterSec || 60} сек.` });
  }

  const source = String(req.params?.source || '').toLowerCase().trim();
  const albumId = String(req.params?.albumId || '').trim();

  if (source !== 'deezer' && source !== 'spotify' && source !== 'itunes') {
    return reply.status(400).send({ error: 'Некорректный источник альбома' });
  }
  if (!albumId || !/^[a-zA-Z0-9]{1,32}$/.test(albumId)) {
    return reply.status(400).send({ error: 'Некорректный идентификатор альбома' });
  }

  try {
    return await getArtistAlbumTracks(source, albumId, req.user.id);
  } catch (err: any) {
    console.warn('[Artist Album Tracks Error]', err.message);
    return reply.status(404).send({ error: err.message || 'Не удалось загрузить треки альбома' });
  }
});

server.get('/api/artists/:name', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  return handleArtistProfileRequest(req, reply, req.params?.name || '');
});

// ----------------- SETTINGS & SYSTEM STATUS -----------------
server.get('/api/settings', { preHandler: [(server as any).authenticate] }, async () => {
  const creds = getSpotifyCredentials();
  const jfStatus = await getJellyfinStatus();
  const countRow: any = db.prepare('SELECT COUNT(*) as cnt FROM users').get();
  const tracksRow: any = db.prepare('SELECT COUNT(*) as cnt FROM tracks').get();

  return {
    hasSpotifyCredentials: Boolean(creds.clientId && creds.clientSecret),
    spotifyClientId: creds.clientId ? `${creds.clientId.slice(0, 6)}...` : '',
    jellyfin: jfStatus,
    stats: {
      users: countRow?.cnt || 0,
      tracks: tracksRow?.cnt || 0
    }
  };
});

server.post('/api/settings', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  if (!isAdmin(req)) {
    return reply.status(403).send({ error: 'Доступ разрешен только администратору' });
  }

  const body = req.body || {};
  const { clientId, clientSecret } = body;
  if (clientId !== undefined) {
    if (typeof clientId !== 'string' || clientId.length > 128) {
      return reply.status(400).send({ error: 'Некорректный clientId' });
    }
    const cleanId = clientId.trim();
    db.prepare(`INSERT INTO app_settings (key, value) VALUES ('spotify_client_id', ?) ON CONFLICT(key) DO UPDATE SET value = ?`).run(cleanId, cleanId);
    resetSpotifyClientTokenCache();
  }
  if (clientSecret !== undefined) {
    if (typeof clientSecret !== 'string' || clientSecret.length > 128) {
      return reply.status(400).send({ error: 'Некорректный clientSecret' });
    }
    const cleanSecret = clientSecret.trim();
    db.prepare(`INSERT INTO app_settings (key, value) VALUES ('spotify_client_secret', ?) ON CONFLICT(key) DO UPDATE SET value = ?`).run(cleanSecret, cleanSecret);
    resetSpotifyClientTokenCache();
  }
  return { success: true };
});

// ----------------- LISTENING LOGS & ANALYTICS -----------------
server.post('/api/listening/log', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  const limitCheck = consumeRateLimit('listening_log:' + req.user.id, 60, 60000);
  if (limitCheck.blocked) {
    return reply.status(429).send({
      error: `Слишком много запросов логирования. Подождите ${limitCheck.retryAfterSec || 60} сек.`
    });
  }

  const body = req.body || {};
  const result = recordListeningEvent(req.user.id, {
    clientEventId: body.clientEventId,
    trackId: body.trackId,
    title: body.title,
    artist: body.artist,
    durationSec: body.durationSec,
    listenedSec: body.listenedSec,
    playedAt: body.playedAt,
  });

  if (!result.ok) {
    return reply.status(400).send({ error: result.error || 'Некорректные данные прослушивания' });
  }

  return { success: true, listenedSec: result.listenedSec ?? 0 };
});

server.get('/api/admin/listening-stats', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  if (!isAdmin(req)) {
    return reply.status(403).send({ error: 'Доступ разрешен только администратору' });
  }

  const report = getListeningReportData(7);
  return { report };
});

server.post('/api/admin/listening-stats/clear', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  if (!isAdmin(req)) {
    return reply.status(403).send({ error: 'Доступ разрешен только администратору' });
  }

  resetListeningStatsVisual();
  const report = getListeningReportData(7);
  return { success: true, report };
});

server.get('/api/admin/taste-ratings', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  if (!isAdmin(req)) {
    return reply.status(403).send({ error: 'Доступ разрешен только администратору' });
  }
  const limitCheck = consumeRateLimit('admin_taste_ratings:' + req.user.id, 30, 60000);
  if (limitCheck.blocked) {
    return reply.status(429).send({ error: `Слишком много запросов. Подождите ${limitCheck.retryAfterSec || 60} сек.` });
  }

  const users = getAdminTasteRatingsSummary();
  return { users };
});

// === Android APK Self-Hosted In-App Updates ===
const ANDROID_RELEASES_DIR = path.resolve(
  path.dirname(process.env.DB_PATH || path.join(process.cwd(), 'data', 'app.db')),
  'android'
);
const ANDROID_APK_FILENAME = 'jellyfy-latest.apk';
const ANDROID_META_FILENAME = 'latest.json';
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const SAFE_VERSION_NAME_RE = /^[0-9A-Za-z._-]{1,32}$/;

interface AndroidReleaseInfo {
  versionCode: number;
  versionName: string;
  sha256: string;
  sizeBytes: number;
  publishedAt: string | null;
  releaseNotes: string;
  apkPath: string;
}

function readAndroidReleaseInfo(): AndroidReleaseInfo | null {
  try {
    const metaPath = path.resolve(ANDROID_RELEASES_DIR, ANDROID_META_FILENAME);
    const apkPath = path.resolve(ANDROID_RELEASES_DIR, ANDROID_APK_FILENAME);
    if (
      !metaPath.startsWith(ANDROID_RELEASES_DIR + path.sep) ||
      !apkPath.startsWith(ANDROID_RELEASES_DIR + path.sep)
    ) {
      return null;
    }
    if (!fs.existsSync(metaPath) || !fs.existsSync(apkPath)) {
      return null;
    }
    const apkStat = fs.statSync(apkPath);
    if (!apkStat.isFile() || apkStat.size <= 0) {
      return null;
    }
    const raw = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    const versionCode = Number(raw?.versionCode);
    const versionName = String(raw?.versionName || '').trim();
    const sha256 = String(raw?.sha256 || '').trim().toLowerCase();
    const metaSize = Number(raw?.sizeBytes);

    if (
      !Number.isInteger(versionCode) ||
      versionCode <= 0 ||
      !SAFE_VERSION_NAME_RE.test(versionName) ||
      !SHA256_HEX_RE.test(sha256)
    ) {
      return null;
    }
    if (Number.isFinite(metaSize) && metaSize > 0 && metaSize !== apkStat.size) {
      return null;
    }

    const publishedAt = typeof raw?.publishedAt === 'string' ? raw.publishedAt.slice(0, 64) : null;
    const releaseNotes = typeof raw?.releaseNotes === 'string' ? raw.releaseNotes.trim().slice(0, 1000) : '';

    return {
      versionCode,
      versionName,
      sha256,
      sizeBytes: apkStat.size,
      publishedAt,
      releaseNotes,
      apkPath,
    };
  } catch {
    return null;
  }
}

server.get('/api/android/latest', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  const limitCheck = consumeRateLimit('android_latest:' + req.user.id, 60, 60000);
  if (limitCheck.blocked) {
    return reply.status(429).send({ error: `Слишком много запросов. Подождите ${limitCheck.retryAfterSec || 60} сек.` });
  }

  reply.header('Cache-Control', 'no-store');
  const info = readAndroidReleaseInfo();
  if (!info) {
    return { available: false };
  }

  return {
    available: true,
    versionCode: info.versionCode,
    versionName: info.versionName,
    sha256: info.sha256,
    sizeBytes: info.sizeBytes,
    publishedAt: info.publishedAt,
    releaseNotes: info.releaseNotes,
    downloadUrl: '/api/android/download',
  };
});

server.get('/api/android/download', { preHandler: [(server as any).authenticate] }, async (req: any, reply: any) => {
  const limitCheck = consumeRateLimit('android_download:' + req.user.id, 15, 60000);
  if (limitCheck.blocked) {
    return reply.status(429).send({ error: `Слишком много запросов. Подождите ${limitCheck.retryAfterSec || 60} сек.` });
  }

  const info = readAndroidReleaseInfo();
  if (!info) {
    return reply.status(404).send({ error: 'APK-обновление не опубликовано на сервере' });
  }

  const safeFilename = `jellyfy-v${info.versionName}.apk`;
  reply
    .header('Content-Type', 'application/vnd.android.package-archive')
    .header('Content-Disposition', `attachment; filename="${safeFilename}"`)
    .header('Content-Length', String(info.sizeBytes))
    .header('Cache-Control', 'no-store')
    .header('X-APK-SHA256', info.sha256);

  return reply.send(fs.createReadStream(info.apkPath));
});

// SPA Fallback for React PWA routing with in-memory RAM caching
let cachedIndexHtml: Buffer | null = null;
let cachedIndexMtime = 0;

server.setNotFoundHandler(async (req, reply) => {
  if (req.raw.url && req.raw.url.startsWith('/api')) {
    return reply.status(404).send({ error: 'Endpoint not found' });
  }
  const indexPath = path.join(publicDir, 'index.html');
  try {
    const stat = await fs.promises.stat(indexPath);
    if (!cachedIndexHtml || cachedIndexMtime !== stat.mtimeMs) {
      cachedIndexHtml = await fs.promises.readFile(indexPath);
      cachedIndexMtime = stat.mtimeMs;
    }
    reply
      .header('Cache-Control', 'no-cache, no-store, must-revalidate')
      .header('Pragma', 'no-cache')
      .header('Expires', '0')
      .type('text/html')
      .send(cachedIndexHtml);
  } catch (_) {
    reply.status(404).send('Not Found');
  }
});

// Initialize Real-time Multi-device WebSocket Synchronization
setupWebSocketSync(server);

// Start Server
server.listen({ port: PORT, host: '0.0.0.0' }, async (err, address) => {
  if (err) {
    console.error(err);
    process.exit(1);
  }
  console.log(`[Jellyfin-Spotify] Server running at ${address}`);
  // Connect listeningStats events to tasteRating engine & warm initial genre/artist ratings
  try {
    registerTasteRatingHooks();
    recomputeAllUsersTasteRatings();
  } catch (err: any) {
    console.warn('[TasteRating Startup Warning]:', err?.message || err);
  }
  // Purge any trashed playlists older than 7 days
  try { purgeExpiredTrashedPlaylists(); } catch (_) {}
  // Automatically resume any downloads that were interrupted
  await resumePendingDownloads();
  // Start automated nightly mix background generator & pre-downloader
  startNightlyScheduler();
  // Automatically backfill genre/style covers for any playlists without artwork
  initPlaylistCoversBackfill(db);
  // One-time background repair for existing variant tracks (Slowed, Sped Up, Reverb, Instrumental, etc.)
  repairVariantTracksIfNeeded();
  // One-time background repair for studio tracks accidentally downloaded as Live/Acoustic/Cover
  repairMismatchedLiveTracksIfNeeded();
});
