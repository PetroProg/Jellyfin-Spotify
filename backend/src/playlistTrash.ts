import fs from 'fs';
import path from 'path';
import { db } from './db';
import { cancelPlaylistDownloads } from './downloader';

export const PLAYLIST_TRASH_RETENTION_DAYS = 7;
export const PLAYLIST_TRASH_RETENTION_MS = PLAYLIST_TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000;

export function parseUtcTimestamp(ts: string | null | undefined): number {
  if (!ts) return 0;
  const trimmed = String(ts).trim();
  if (!trimmed) return 0;
  // Handle SQLite "YYYY-MM-DD HH:MM:SS" as UTC as well as ISO-8601 strings
  const normalized = trimmed.includes('T')
    ? (trimmed.endsWith('Z') || /[+-]\d{2}:?\d{2}$/.test(trimmed) ? trimmed : `${trimmed}Z`)
    : `${trimmed.replace(' ', 'T')}Z`;
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function computeTrashExpiry(deletedAt: string): {
  expires_at: string;
  days_left: number;
  hours_left: number;
} {
  const deletedMs = parseUtcTimestamp(deletedAt) || Date.now();
  const expiresMs = deletedMs + PLAYLIST_TRASH_RETENTION_MS;
  const remainingMs = Math.max(0, expiresMs - Date.now());
  const hoursLeft = Math.max(0, Math.ceil(remainingMs / (60 * 60 * 1000)));
  const daysLeft = Math.max(0, Math.ceil(remainingMs / (24 * 60 * 60 * 1000)));
  return {
    expires_at: new Date(expiresMs).toISOString(),
    days_left: daysLeft,
    hours_left: hoursLeft,
  };
}

export function removePlaylistCoverFiles(playlistId: number): void {
  if (!Number.isInteger(playlistId) || playlistId <= 0) return;
  const coversDir = path.join(process.cwd(), 'data', 'covers');
  for (const ext of ['jpg', 'png', 'svg']) {
    const filePath = path.join(coversDir, `playlist_${playlistId}.${ext}`);
    if (fs.existsSync(filePath)) {
      try {
        fs.unlinkSync(filePath);
      } catch (_) {}
    }
  }
}

export function permanentlyDeletePlaylist(playlistId: number, userId?: number): boolean {
  if (!Number.isInteger(playlistId) || playlistId <= 0) return false;
  try {
    cancelPlaylistDownloads([playlistId]);
  } catch (_) {}

  let deleted = 0;
  db.transaction(() => {
    db.prepare('DELETE FROM playlist_tracks WHERE playlist_id = ?').run(playlistId);
    db.prepare('DELETE FROM download_jobs WHERE playlist_id = ?').run(playlistId);
    if (userId !== undefined) {
      const info = db.prepare('DELETE FROM playlists WHERE id = ? AND user_id = ?').run(playlistId, userId);
      deleted = info.changes;
    } else {
      const info = db.prepare('DELETE FROM playlists WHERE id = ?').run(playlistId);
      deleted = info.changes;
    }
  })();

  if (deleted > 0) {
    removePlaylistCoverFiles(playlistId);
  }
  return deleted > 0;
}

/**
 * Permanently deletes any trashed playlists older than 7 days.
 */
export function purgeExpiredTrashedPlaylists(userId?: number): number {
  const cutoffMs = Date.now() - PLAYLIST_TRASH_RETENTION_MS;
  const rows = (userId !== undefined
    ? db.prepare('SELECT id, user_id, deleted_at FROM playlists WHERE user_id = ? AND deleted_at IS NOT NULL').all(userId)
    : db.prepare('SELECT id, user_id, deleted_at FROM playlists WHERE deleted_at IS NOT NULL').all()
  ) as Array<{ id: number; user_id: number; deleted_at: string }>;

  let purged = 0;
  for (const row of rows) {
    const deletedMs = parseUtcTimestamp(row.deleted_at);
    if (deletedMs > 0 && deletedMs <= cutoffMs) {
      if (permanentlyDeletePlaylist(row.id, row.user_id)) {
        purged++;
      }
    }
  }

  if (purged > 0) {
    console.log(`[PlaylistTrash] Permanently purged ${purged} expired playlist(s) older than ${PLAYLIST_TRASH_RETENTION_DAYS} days.`);
  }
  return purged;
}
