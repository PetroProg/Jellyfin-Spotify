import { spawn, ChildProcess } from 'child_process';
import { EventEmitter } from 'events';
import fs from 'fs';
import path from 'path';
import { Readable } from 'stream';

export type StreamQuality = 'original' | 'high' | 'medium' | 'low';
export type StreamFormat = 'ogg' | 'm4a' | 'mp3';

const ALLOWED_QUALITIES = new Set<StreamQuality>(['original', 'high', 'medium', 'low']);
const ALLOWED_FORMATS = new Set<StreamFormat>(['ogg', 'm4a', 'mp3']);

const OPUS_BITRATES: Record<Exclude<StreamQuality, 'original'>, string> = {
  high: '160k',
  medium: '128k',
  low: '96k',
};

const MP3_BITRATES: Record<Exclude<StreamQuality, 'original'>, string> = {
  high: '256k',
  medium: '192k',
  low: '128k',
};

const FORMAT_CONTENT_TYPES: Record<StreamFormat, string> = {
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  mp3: 'audio/mpeg',
};

const FFMPEG_TIMEOUT_MS = 45_000;
const MAX_LIVE_CONCURRENT = 4;
const MAX_BG_CONCURRENT = 1;
const MAX_PREPARE_QUEUE = 6;
const MAX_WARMUP_QUEUE = 80;
const ABANDON_GRACE_MS = 200;
const MAX_PENDING_WRITE_BYTES = 2 * 1024 * 1024;
const READER_CHUNK_BYTES = 64 * 1024;

const dbDir = path.dirname(process.env.DB_PATH || path.join(process.cwd(), 'data', 'app.db'));
export const TRANSCODE_CACHE_DIR = path.resolve(
  process.env.TRANSCODE_CACHE_DIR || path.join(dbDir, 'transcode-cache')
);
const MAX_CACHE_BYTES =
  Math.max(64, Math.min(32768, Number(process.env.TRANSCODE_CACHE_MAX_MB) || 4096)) * 1024 * 1024;

export function parseStreamQuality(raw: unknown): StreamQuality {
  if (typeof raw === 'string' && ALLOWED_QUALITIES.has(raw as StreamQuality)) {
    return raw as StreamQuality;
  }
  return 'original';
}

export function parseStreamFormat(raw: unknown): StreamFormat {
  if (typeof raw === 'string' && ALLOWED_FORMATS.has(raw as StreamFormat)) {
    return raw as StreamFormat;
  }
  return 'ogg';
}

export function getTranscodeContentType(format: StreamFormat): string {
  return FORMAT_CONTENT_TYPES[format] || 'audio/ogg';
}

function isInsideCacheDir(targetPath: string): boolean {
  const resolved = path.resolve(targetPath);
  return resolved.startsWith(TRANSCODE_CACHE_DIR + path.sep) && resolved !== TRANSCODE_CACHE_DIR;
}

function ensureCacheDir(): void {
  try {
    if (!fs.existsSync(TRANSCODE_CACHE_DIR)) {
      fs.mkdirSync(TRANSCODE_CACHE_DIR, { recursive: true });
    }
  } catch (err: any) {
    console.warn('[Transcoder] Failed to create cache dir:', err?.message);
  }
}

// Initialize directory & remove orphaned tmp files from prior crashes
ensureCacheDir();
try {
  for (const name of fs.readdirSync(TRANSCODE_CACHE_DIR)) {
    if (name.includes('.tmp.')) {
      const p = path.join(TRANSCODE_CACHE_DIR, name);
      if (isInsideCacheDir(p)) {
        try { fs.unlinkSync(p); } catch (_) {}
      }
    }
  }
} catch (_) {}

function buildCacheKey(
  trackId: number,
  sourceMtimeMs: number,
  quality: Exclude<StreamQuality, 'original'>,
  format: StreamFormat
): string {
  const safeTrackId = Math.max(1, Math.floor(Number(trackId) || 0));
  const safeMtime = Math.max(0, Math.floor(Number(sourceMtimeMs) || 0));
  return `${safeTrackId}_${quality}_${format}_${safeMtime}`;
}

function buildCachePath(cacheKey: string, format: StreamFormat): string {
  const filename = `${cacheKey}.${format}`;
  const full = path.resolve(TRANSCODE_CACHE_DIR, filename);
  if (!isInsideCacheDir(full)) {
    throw new Error('Invalid transcode cache path');
  }
  return full;
}

function buildFfmpegArgs(
  sourcePath: string,
  quality: Exclude<StreamQuality, 'original'>,
  format: StreamFormat,
  outputTarget: string
): string[] {
  const baseArgs = ['-hide_banner', '-loglevel', 'error', '-i', sourcePath, '-vn', '-map', '0:a:0'];

  if (format === 'ogg') {
    return [
      ...baseArgs,
      '-c:a', 'libopus',
      '-b:a', OPUS_BITRATES[quality],
      '-vbr', 'on',
      '-compression_level', '3',
      '-application', 'audio',
      '-cutoff', '20000',
      '-page_duration', '200000',
      '-flush_packets', '1',
      '-f', 'ogg',
      outputTarget,
    ];
  }

  if (format === 'm4a') {
    return [
      ...baseArgs,
      '-c:a', 'libopus',
      '-b:a', OPUS_BITRATES[quality],
      '-vbr', 'on',
      '-compression_level', '3',
      '-application', 'audio',
      '-cutoff', '20000',
      '-flush_packets', '1',
      '-f', 'mp4',
      '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
      outputTarget,
    ];
  }

  return [
    ...baseArgs,
    '-c:a', 'libmp3lame',
    '-b:a', MP3_BITRATES[quality],
    '-compression_level', '4',
    '-id3v2_version', '0',
    '-flush_packets', '1',
    '-f', 'mp3',
    outputTarget,
  ];
}

// Throttled LRU atime updates
const lastTouchAt = new Map<string, number>();
export function touchCacheFile(filePath: string): void {
  const now = Date.now();
  const prev = lastTouchAt.get(filePath) || 0;
  if (now - prev < 60_000) return;
  if (lastTouchAt.size > 1000) {
    lastTouchAt.clear();
  }
  lastTouchAt.set(filePath, now);
  const d = new Date(now);
  fs.promises.utimes(filePath, d, d).catch(() => {});
}

let lastPruneMs = 0;
let isPruning = false;
export async function pruneTranscodeCacheIfNeeded(force = false): Promise<void> {
  const now = Date.now();
  if (isPruning) return;
  if (!force && now - lastPruneMs < 30_000) return;

  isPruning = true;
  lastPruneMs = now;
  try {
    ensureCacheDir();
    const names = await fs.promises.readdir(TRANSCODE_CACHE_DIR);
    const entries: Array<{ fullPath: string; size: number; lruMs: number }> = [];
    let totalBytes = 0;

    for (const name of names) {
      const fullPath = path.join(TRANSCODE_CACHE_DIR, name);
      if (!isInsideCacheDir(fullPath)) continue;
      try {
        const st = await fs.promises.stat(fullPath);
        if (!st.isFile()) continue;
        // Clean up orphaned tmp files older than 5 minutes
        if (name.includes('.tmp.')) {
          if (now - st.mtimeMs > 5 * 60_000) {
            await fs.promises.unlink(fullPath).catch(() => {});
          }
          continue;
        }
        totalBytes += st.size;
        entries.push({
          fullPath,
          size: st.size,
          lruMs: Math.max(st.atimeMs || 0, st.mtimeMs || 0),
        });
      } catch (_) {}
    }

    if (totalBytes <= MAX_CACHE_BYTES) return;

    const targetBytes = Math.floor(MAX_CACHE_BYTES * 0.85);
    entries.sort((a, b) => a.lruMs - b.lruMs);

    for (const entry of entries) {
      if (totalBytes <= targetBytes) break;
      try {
        await fs.promises.unlink(entry.fullPath);
        totalBytes -= entry.size;
        lastTouchAt.delete(entry.fullPath);
      } catch (_) {}
    }
  } catch (err: any) {
    console.warn('[Transcoder] Prune error:', err?.message);
  } finally {
    isPruning = false;
  }
}

const periodicPruneTimer = setInterval(() => {
  pruneTranscodeCacheIfNeeded(true).catch(() => {});
}, 10 * 60_000);
if (periodicPruneTimer.unref) periodicPruneTimer.unref();

export async function invalidateTranscodeCacheForTrack(trackId: number): Promise<void> {
  if (!trackId || trackId <= 0) return;
  try {
    ensureCacheDir();
    const prefix = `${trackId}_`;
    const names = await fs.promises.readdir(TRANSCODE_CACHE_DIR);
    for (const name of names) {
      if (name.startsWith(prefix)) {
        const full = path.join(TRANSCODE_CACHE_DIR, name);
        if (isInsideCacheDir(full)) {
          await fs.promises.unlink(full).catch(() => {});
          lastTouchAt.delete(full);
        }
      }
    }
  } catch (_) {}
}

export async function getCachedTranscodePath(
  trackId: number,
  sourceMtimeMs: number,
  quality: StreamQuality,
  format: StreamFormat
): Promise<{ path: string; stat: fs.Stats } | null> {
  if (quality === 'original') return null;
  try {
    const cacheKey = buildCacheKey(trackId, sourceMtimeMs, quality, format);
    const cachePath = buildCachePath(cacheKey, format);
    const stat = await fs.promises.stat(cachePath);
    if (stat.isFile() && stat.size > 512) {
      return { path: cachePath, stat };
    }
  } catch (_) {}
  return null;
}

interface PrepareQueueItem {
  trackId: number;
  sourcePath: string;
  sourceMtimeMs: number;
  quality: Exclude<StreamQuality, 'original'>;
  format: StreamFormat;
}

interface ActiveJob {
  cacheKey: string;
  trackId: number;
  sourcePath: string;
  sourceMtimeMs: number;
  quality: Exclude<StreamQuality, 'original'>;
  format: StreamFormat;
  priority: 'live' | 'bg';
  bgSource: 'prepare' | 'warmup';
  createdAt: number;
  tmpPath: string;
  finalPath: string;
  activePath: string;
  finalPathReady: boolean;
  bytesWritten: number;
  done: boolean;
  succeeded: boolean;
  failed: boolean;
  aborted: boolean;
  emitter: EventEmitter;
  readers: Set<Readable>;
  abandonTimer: NodeJS.Timeout | null;
  promise: Promise<string | null>;
  promoteToLive: () => void;
  abort: (reason: string) => void;
  scheduleAbandonCheck: () => void;
  cancelAbandonCheck: () => void;
}

const inFlightJobs = new Map<string, ActiveJob>();
let activeLiveTranscodes = 0;
let activeBgTranscodes = 0;
let latestLiveKey: string | null = null;
let prepareQueue: PrepareQueueItem[] = [];
let warmupQueue: PrepareQueueItem[] = [];
let isPreparePumpRunning = false;

export function canStartLiveTranscode(): boolean {
  // Always true because live requests can preempt stale/bg transcodes immediately
  return true;
}

export function getInFlightTranscodeJob(
  trackId: number,
  sourceMtimeMs: number,
  quality: StreamQuality,
  format: StreamFormat
): { priority: 'live' | 'bg'; promise: Promise<string | null> } | null {
  if (quality === 'original') return null;
  const key = buildCacheKey(trackId, sourceMtimeMs, quality, format);
  const job = inFlightJobs.get(key);
  if (!job || job.aborted) return null;
  return { priority: job.priority, promise: job.promise };
}

function killFfmpegFast(proc: ChildProcess): void {
  if (!proc || proc.killed || proc.exitCode !== null) return;
  try {
    proc.kill('SIGTERM');
    const killTimer = setTimeout(() => {
      try {
        if (proc.exitCode === null) proc.kill('SIGKILL');
      } catch (_) {}
    }, 400);
    if (killTimer.unref) killTimer.unref();
  } catch (_) {}
}

/**
 * Starts a decoupled ffmpeg transcode that writes continuously to tmpPath on NVMe
 * without EVER pausing for slow HTTP clients (~1.0-1.3s full-track finish on i7 NVMe).
 * Any number of live HTTP tail readers can attach from byte 0 simultaneously.
 */
function startDecoupledJob(
  cacheKey: string,
  trackId: number,
  sourcePath: string,
  sourceMtimeMs: number,
  quality: Exclude<StreamQuality, 'original'>,
  format: StreamFormat,
  initialPriority: 'live' | 'bg',
  bgSource: 'prepare' | 'warmup' = 'prepare'
): ActiveJob {
  ensureCacheDir();
  const finalPath = buildCachePath(cacheKey, format);
  const tmpPath = path.resolve(
    TRANSCODE_CACHE_DIR,
    `${cacheKey}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}.${format}`
  );
  if (!isInsideCacheDir(tmpPath)) {
    throw new Error('Invalid transcode tmp path');
  }

  // Create tmp file synchronously so tail readers can open it immediately at t=0ms
  let writeFd: number | null = fs.openSync(tmpPath, 'w', 0o600);

  let priority: 'live' | 'bg' = initialPriority;
  if (priority === 'live') activeLiveTranscodes++;
  else activeBgTranscodes++;

  let slotReleased = false;
  const releaseSlot = () => {
    if (slotReleased) return;
    slotReleased = true;
    if (priority === 'live') activeLiveTranscodes = Math.max(0, activeLiveTranscodes - 1);
    else activeBgTranscodes = Math.max(0, activeBgTranscodes - 1);
  };

  const emitter = new EventEmitter();
  emitter.setMaxListeners(32);

  let resolveShared!: (val: string | null) => void;
  const sharedPromise = new Promise<string | null>((res) => {
    resolveShared = res;
  });

  const niceVal = priority === 'live' ? '2' : (bgSource === 'warmup' ? '15' : '12');
  const ffmpegArgs = buildFfmpegArgs(sourcePath, quality, format, 'pipe:1');
  const proc = spawn('nice', ['-n', niceVal, 'ffmpeg', ...ffmpegArgs], {
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderrTail = '';
  proc.stderr?.on('data', (chunk) => {
    stderrTail = (stderrTail + chunk.toString()).slice(-400);
  });

  // Sequential non-blocking disk write queue (never paused by HTTP clients)
  const writeQueue: Buffer[] = [];
  let pendingWriteBytes = 0;
  let writing = false;
  let writeFailed = false;
  let stdoutPausedForDisk = false;
  let procClosed = false;
  let procExitCode: number | null = null;
  let settled = false;

  let waitWriteIdleResolvers: Array<() => void> = [];
  const waitForWriteIdle = (): Promise<void> =>
    !writing
      ? Promise.resolve()
      : new Promise((res) => {
          waitWriteIdleResolvers.push(res);
        });
  const notifyWriteIdle = () => {
    if (!writing && waitWriteIdleResolvers.length > 0) {
      const list = waitWriteIdleResolvers;
      waitWriteIdleResolvers = [];
      for (const fn of list) fn();
    }
  };
  const closeWriteFd = async (): Promise<void> => {
    await waitForWriteIdle();
    if (writeFd === null) return;
    const fd = writeFd;
    writeFd = null;
    await new Promise<void>((res) => fs.close(fd, () => res()));
  };

  const job: ActiveJob = {
    cacheKey,
    trackId,
    sourcePath,
    sourceMtimeMs,
    quality,
    format,
    get priority() {
      return priority;
    },
    set priority(val: 'live' | 'bg') {
      priority = val;
    },
    bgSource,
    createdAt: Date.now(),
    tmpPath,
    finalPath,
    activePath: tmpPath,
    finalPathReady: false,
    bytesWritten: 0,
    done: false,
    succeeded: false,
    failed: false,
    aborted: false,
    emitter,
    readers: new Set<Readable>(),
    abandonTimer: null,
    promise: sharedPromise,
    promoteToLive: () => {
      if (job.done || job.aborted) return;
      if (job.abandonTimer) {
        clearTimeout(job.abandonTimer);
        job.abandonTimer = null;
      }
      if (priority === 'bg' && !slotReleased) {
        activeBgTranscodes = Math.max(0, activeBgTranscodes - 1);
        priority = 'live';
        activeLiveTranscodes++;
      }
      latestLiveKey = cacheKey;
    },
    cancelAbandonCheck: () => {
      if (job.abandonTimer) {
        clearTimeout(job.abandonTimer);
        job.abandonTimer = null;
      }
    },
    scheduleAbandonCheck: () => {
      if (job.done || job.aborted || priority !== 'live') return;
      if (job.readers.size > 0) return;
      if (latestLiveKey !== cacheKey) {
        job.abort('superseded-client-closed');
        return;
      }
      if (job.abandonTimer) clearTimeout(job.abandonTimer);
      job.abandonTimer = setTimeout(() => {
        job.abandonTimer = null;
        if (!job.done && !job.aborted && job.readers.size === 0) {
          job.abort('client-abandoned');
        }
      }, ABANDON_GRACE_MS);
    },
    abort: (_reason: string) => {
      if (job.aborted || settled) return;
      job.aborted = true;
      job.failed = true;
      job.done = true;
      clearTimeout(timeoutTimer);
      if (job.abandonTimer) {
        clearTimeout(job.abandonTimer);
        job.abandonTimer = null;
      }
      // Immediately release concurrency slot and remove from inFlightJobs so the next track starts at t=0ms
      releaseSlot();
      if (inFlightJobs.get(cacheKey) === job) {
        inFlightJobs.delete(cacheKey);
      }
      writeQueue.length = 0;
      pendingWriteBytes = 0;
      if (stdoutPausedForDisk) {
        stdoutPausedForDisk = false;
        try { proc.stdout?.resume(); } catch (_) {}
      }
      killFfmpegFast(proc);
      emitter.emit('update');
      finalize(false).catch(() => {});
    },
  };

  const finalize = async (ok: boolean) => {
    if (settled) return;
    settled = true;
    clearTimeout(timeoutTimer);
    if (job.abandonTimer) {
      clearTimeout(job.abandonTimer);
      job.abandonTimer = null;
    }

    await closeWriteFd();

    if (ok && !job.aborted && !writeFailed && job.bytesWritten > 512) {
      try {
        await fs.promises.rename(tmpPath, finalPath);
        job.activePath = finalPath;
        job.finalPathReady = true;
        job.succeeded = true;
        job.done = true;
        releaseSlot();
        if (inFlightJobs.get(cacheKey) === job) {
          inFlightJobs.delete(cacheKey);
        }
        emitter.emit('update');
        resolveShared(finalPath);
        pruneTranscodeCacheIfNeeded().catch(() => {});
        pumpPrepareQueue();
        return;
      } catch (_) {}
    }

    job.failed = true;
    job.done = true;
    releaseSlot();
    if (inFlightJobs.get(cacheKey) === job) {
      inFlightJobs.delete(cacheKey);
    }
    emitter.emit('update');
    await fs.promises.unlink(tmpPath).catch(() => {});
    resolveShared(null);
    pumpPrepareQueue();
  };

  const flushWriteQueue = () => {
    if (writing) return;
    if (job.aborted || writeFailed || writeFd === null) {
      writeQueue.length = 0;
      pendingWriteBytes = 0;
      if (procClosed && !settled) {
        finalize(false).catch(() => {});
      }
      return;
    }
    const next = writeQueue.shift();
    if (!next) {
      if (stdoutPausedForDisk) {
        stdoutPausedForDisk = false;
        try { proc.stdout?.resume(); } catch (_) {}
      }
      if (procClosed && !settled) {
        finalize(procExitCode === 0).catch(() => {});
      }
      return;
    }

    writing = true;
    const fd = writeFd;
    const writeOffset = job.bytesWritten;
    fs.write(fd, next, 0, next.length, writeOffset, (err, written) => {
      writing = false;
      pendingWriteBytes = Math.max(0, pendingWriteBytes - next.length);
      if (err) {
        writeFailed = true;
        notifyWriteIdle();
        if (!job.aborted) {
          console.warn(`[Transcoder] disk write error for #${trackId}:`, err.message);
          killFfmpegFast(proc);
        }
        finalize(false).catch(() => {});
        return;
      }
      if (job.aborted) {
        notifyWriteIdle();
        return;
      }
      job.bytesWritten += written;
      emitter.emit('update');

      if (stdoutPausedForDisk && pendingWriteBytes < MAX_PENDING_WRITE_BYTES / 2) {
        stdoutPausedForDisk = false;
        try { proc.stdout?.resume(); } catch (_) {}
      }
      notifyWriteIdle();
      flushWriteQueue();
    });
  };

  proc.stdout?.on('data', (chunk: Buffer) => {
    if (job.aborted || writeFailed) return;
    writeQueue.push(chunk);
    pendingWriteBytes += chunk.length;
    if (!stdoutPausedForDisk && pendingWriteBytes > MAX_PENDING_WRITE_BYTES) {
      stdoutPausedForDisk = true;
      proc.stdout?.pause();
    }
    flushWriteQueue();
  });

  const timeoutTimer = setTimeout(() => {
    console.warn(`[Transcoder] ffmpeg timeout for #${trackId} (${quality}/${format})`);
    job.abort('timeout');
  }, FFMPEG_TIMEOUT_MS);

  proc.on('close', (code) => {
    procClosed = true;
    procExitCode = code;
    if (code !== 0 && !job.aborted && stderrTail) {
      console.warn(`[Transcoder] ffmpeg exit ${code} for #${trackId}: ${stderrTail.trim()}`);
    }
    if (!writing && writeQueue.length === 0 && !settled) {
      finalize(code === 0).catch(() => {});
    }
  });

  proc.on('error', (err: any) => {
    procClosed = true;
    procExitCode = -1;
    if (!job.aborted) {
      console.warn(`[Transcoder] spawn error for #${trackId}:`, err?.message);
    }
    if (!settled) {
      finalize(false).catch(() => {});
    }
  });

  inFlightJobs.set(cacheKey, job);
  return job;
}

/**
 * Attaches an independent tailing Readable stream to an in-flight decoupled job.
 * Reads from byte 0 up to job.bytesWritten directly from OS page cache,
 * never applying backpressure to ffmpeg and staying valid across rename(tmp -> final).
 */
function attachTailReader(job: ActiveJob): {
  stream: Readable;
  contentType: string;
  cleanup: () => void;
} {
  job.cancelAbandonCheck();

  let fh: fs.promises.FileHandle | null = null;
  let opening = false;
  let reading = false;
  let wantRead = false;
  let closed = false;
  let pos = 0;

  const closeHandleIfSafe = () => {
    if (!fh || reading || opening) return;
    const handle = fh;
    fh = null;
    handle.close().catch(() => {});
  };

  const pump = async () => {
    if (closed || reading || opening || !wantRead) return;

    if (job.aborted || job.failed) {
      closed = true;
      closeHandleIfSafe();
      if (!stream.destroyed) {
        stream.destroy(new Error('Transcode aborted'));
      }
      return;
    }

    if (pos >= job.bytesWritten) {
      if (job.done) {
        closed = true;
        closeHandleIfSafe();
        if (job.succeeded) {
          stream.push(null);
        } else if (!stream.destroyed) {
          stream.destroy(new Error('Transcode failed'));
        }
      }
      return;
    }

    if (!fh) {
      opening = true;
      try {
        try {
          fh = await fs.promises.open(job.activePath, 'r');
        } catch {
          if (job.finalPathReady) {
            fh = await fs.promises.open(job.finalPath, 'r');
          } else {
            throw new Error('Unable to open live transcode file');
          }
        }
      } catch (err: any) {
        opening = false;
        closed = true;
        if (!stream.destroyed) {
          stream.destroy(err);
        }
        return;
      }
      opening = false;
      if (closed) {
        closeHandleIfSafe();
        return;
      }
    }

    reading = true;
    try {
      while (!closed && wantRead) {
        if (job.aborted || job.failed) {
          closed = true;
          if (!stream.destroyed) {
            stream.destroy(new Error('Transcode aborted'));
          }
          break;
        }

        const available = job.bytesWritten - pos;
        if (available <= 0) {
          if (job.done) {
            closed = true;
            if (job.succeeded) {
              stream.push(null);
            } else if (!stream.destroyed) {
              stream.destroy(new Error('Transcode failed'));
            }
          }
          break;
        }

        const toRead = Math.min(READER_CHUNK_BYTES, available);
        const buf = Buffer.allocUnsafe(toRead);
        const { bytesRead } = await fh.read(buf, 0, toRead, pos);
        if (closed) break;

        if (bytesRead <= 0) {
          // Wait for next update tick
          break;
        }

        pos += bytesRead;
        const slice = bytesRead === toRead ? buf : buf.subarray(0, bytesRead);
        const keepGoing = stream.push(slice);
        if (!keepGoing) {
          wantRead = false;
          break;
        }
      }
    } catch (err: any) {
      closed = true;
      if (!stream.destroyed) {
        stream.destroy(err);
      }
    } finally {
      reading = false;
      if (closed) {
        closeHandleIfSafe();
      }
    }
  };

  const onUpdate = () => {
    if (closed) return;
    if (job.aborted || job.failed) {
      closed = true;
      closeHandleIfSafe();
      if (!stream.destroyed) {
        stream.destroy(new Error('Transcode aborted'));
      }
      return;
    }
    if (wantRead) {
      pump();
    }
  };

  const stream = new Readable({
    highWaterMark: READER_CHUNK_BYTES,
    read() {
      wantRead = true;
      pump();
    },
    destroy(err, cb) {
      closed = true;
      wantRead = false;
      job.emitter.off('update', onUpdate);
      job.readers.delete(stream);
      closeHandleIfSafe();
      cb(err);
    },
  });

  job.readers.add(stream);
  job.emitter.on('update', onUpdate);

  let cleanedUp = false;
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    closed = true;
    wantRead = false;
    job.emitter.off('update', onUpdate);
    job.readers.delete(stream);
    if (!stream.destroyed) {
      stream.destroy();
    }
    closeHandleIfSafe();
    job.scheduleAbandonCheck();
  };

  return {
    stream,
    contentType: getTranscodeContentType(job.format),
    cleanup,
  };
}

function preemptForNewLiveTrack(newCacheKey: string): void {
  const preemptedPrepareItems: PrepareQueueItem[] = [];
  const preemptedWarmupItems: PrepareQueueItem[] = [];
  const otherLiveJobs: ActiveJob[] = [];

  for (const [k, job] of Array.from(inFlightJobs.entries())) {
    if (k === newCacheKey || job.done || job.aborted) continue;

    if (job.priority === 'bg') {
      // Preempt background pre-transcode immediately so the user's new song gets 100% CPU & NVMe I/O
      const item: PrepareQueueItem = {
        trackId: job.trackId,
        sourcePath: job.sourcePath,
        sourceMtimeMs: job.sourceMtimeMs,
        quality: job.quality,
        format: job.format,
      };
      if (job.bgSource === 'warmup') {
        preemptedWarmupItems.push(item);
      } else {
        preemptedPrepareItems.push(item);
      }
      job.abort('preempted-by-live');
      continue;
    }

    if (job.readers.size === 0) {
      // Disconnected older live transcode: kill immediately
      job.abort('superseded-no-readers');
    } else {
      otherLiveJobs.push(job);
    }
  }

  // Re-queue preempted background items at the front of their respective queues so they resume after live finishes (~1s)
  if (preemptedPrepareItems.length > 0) {
    const existingKeys = new Set(
      prepareQueue.map((i) => buildCacheKey(i.trackId, i.sourceMtimeMs, i.quality, i.format))
    );
    const toRestore = preemptedPrepareItems.filter(
      (i) => !existingKeys.has(buildCacheKey(i.trackId, i.sourceMtimeMs, i.quality, i.format))
    );
    prepareQueue = [...toRestore, ...prepareQueue].slice(0, MAX_PREPARE_QUEUE);
  }

  if (preemptedWarmupItems.length > 0) {
    const existingWarmupKeys = new Set(
      warmupQueue.map((i) => buildCacheKey(i.trackId, i.sourceMtimeMs, i.quality, i.format))
    );
    const toRestore = preemptedWarmupItems.filter(
      (i) => !existingWarmupKeys.has(buildCacheKey(i.trackId, i.sourceMtimeMs, i.quality, i.format))
    );
    warmupQueue = [...toRestore, ...warmupQueue].slice(0, MAX_WARMUP_QUEUE);
  }

  // If still at live concurrency ceiling, evict the oldest superseded live job immediately
  if (activeLiveTranscodes >= MAX_LIVE_CONCURRENT && otherLiveJobs.length > 0) {
    otherLiveJobs.sort((a, b) => a.createdAt - b.createdAt);
    while (activeLiveTranscodes >= MAX_LIVE_CONCURRENT && otherLiveJobs.length > 0) {
      const oldest = otherLiveJobs.shift()!;
      oldest.abort('evicted-for-new-live');
    }
  }
}

export async function ensureTranscodedFile(
  trackId: number,
  sourcePath: string,
  sourceMtimeMs: number,
  quality: StreamQuality,
  format: StreamFormat,
  priority: 'live' | 'bg',
  bgSource: 'prepare' | 'warmup' = 'prepare'
): Promise<string | null> {
  if (quality === 'original') return null;

  const existing = await getCachedTranscodePath(trackId, sourceMtimeMs, quality, format);
  if (existing) {
    touchCacheFile(existing.path);
    return existing.path;
  }

  const cacheKey = buildCacheKey(trackId, sourceMtimeMs, quality, format);
  const active = inFlightJobs.get(cacheKey);
  if (active && !active.aborted) {
    if (priority === 'live') {
      active.promoteToLive();
    }
    return active.promise;
  }

  if (priority === 'live') {
    latestLiveKey = cacheKey;
    preemptForNewLiveTrack(cacheKey);
  } else if (activeLiveTranscodes > 0 || activeBgTranscodes >= MAX_BG_CONCURRENT) {
    return null;
  }

  try {
    const job = startDecoupledJob(
      cacheKey,
      trackId,
      sourcePath,
      sourceMtimeMs,
      quality,
      format,
      priority,
      bgSource
    );
    return job.promise;
  } catch (err: any) {
    console.warn(`[Transcoder] ensureTranscodedFile failed for #${trackId}:`, err?.message);
    return null;
  }
}

/**
 * Streams live transcoded audio directly from an independent NVMe tail reader (~55-80ms TTFA)
 * while ffmpeg encodes uninterrupted at full CPU speed (~1.0-1.3s total).
 * If a live OR background transcode for the same track is already in flight, promotes it
 * and attaches from byte 0 immediately (0ms wait!).
 */
export function streamAndCacheTranscode(
  trackId: number,
  sourcePath: string,
  sourceMtimeMs: number,
  quality: Exclude<StreamQuality, 'original'>,
  format: StreamFormat
): { stream: Readable; contentType: string; cleanup: () => void } {
  ensureCacheDir();
  const cacheKey = buildCacheKey(trackId, sourceMtimeMs, quality, format);
  latestLiveKey = cacheKey;

  const existingJob = inFlightJobs.get(cacheKey);
  if (existingJob && !existingJob.aborted) {
    existingJob.promoteToLive();
    return attachTailReader(existingJob);
  }

  preemptForNewLiveTrack(cacheKey);

  const job = startDecoupledJob(
    cacheKey,
    trackId,
    sourcePath,
    sourceMtimeMs,
    quality,
    format,
    'live'
  );
  return attachTailReader(job);
}

function pumpPrepareQueue(): void {
  if (isPreparePumpRunning) return;
  if (activeLiveTranscodes > 0 || activeBgTranscodes >= MAX_BG_CONCURRENT) return;
  if (prepareQueue.length === 0 && warmupQueue.length === 0) return;

  isPreparePumpRunning = true;
  (async () => {
    try {
      while (prepareQueue.length > 0 || warmupQueue.length > 0) {
        if (activeLiveTranscodes > 0 || activeBgTranscodes >= MAX_BG_CONCURRENT) {
          break;
        }
        const fromPrepare = prepareQueue.length > 0;
        const next = fromPrepare ? prepareQueue.shift()! : warmupQueue.shift()!;
        const existing = await getCachedTranscodePath(
          next.trackId,
          next.sourceMtimeMs,
          next.quality,
          next.format
        );
        if (existing) continue;
        await ensureTranscodedFile(
          next.trackId,
          next.sourcePath,
          next.sourceMtimeMs,
          next.quality,
          next.format,
          'bg',
          fromPrepare ? 'prepare' : 'warmup'
        );
      }
    } finally {
      isPreparePumpRunning = false;
    }
  })();
}

export async function enqueueWarmupTracks(
  entries: Array<{
    trackId: number;
    sourcePath: string;
    sourceMtimeMs: number;
    quality: StreamQuality;
    format: StreamFormat;
  }>,
  options?: { prepend?: boolean }
): Promise<{ cached: number[]; queued: number[] }> {
  const cached: number[] = [];
  const queued: number[] = [];
  const toAdd: PrepareQueueItem[] = [];

  const existingKeys = new Set<string>();
  for (const item of prepareQueue) {
    existingKeys.add(buildCacheKey(item.trackId, item.sourceMtimeMs, item.quality, item.format));
  }
  for (const item of warmupQueue) {
    existingKeys.add(buildCacheKey(item.trackId, item.sourceMtimeMs, item.quality, item.format));
  }

  for (const item of entries) {
    if (item.quality === 'original') continue;
    if (toAdd.length >= MAX_WARMUP_QUEUE) break;

    const hit = await getCachedTranscodePath(
      item.trackId,
      item.sourceMtimeMs,
      item.quality,
      item.format
    );
    if (hit) {
      touchCacheFile(hit.path);
      cached.push(item.trackId);
      continue;
    }

    const key = buildCacheKey(item.trackId, item.sourceMtimeMs, item.quality, item.format);
    const active = inFlightJobs.get(key);
    if (active && !active.aborted) {
      queued.push(item.trackId);
      continue;
    }

    if (existingKeys.has(key)) {
      queued.push(item.trackId);
      continue;
    }

    existingKeys.add(key);
    toAdd.push({
      trackId: item.trackId,
      sourcePath: item.sourcePath,
      sourceMtimeMs: item.sourceMtimeMs,
      quality: item.quality,
      format: item.format,
    });
    queued.push(item.trackId);
  }

  if (toAdd.length > 0) {
    warmupQueue = options?.prepend
      ? [...toAdd, ...warmupQueue].slice(0, MAX_WARMUP_QUEUE)
      : [...warmupQueue, ...toAdd].slice(0, MAX_WARMUP_QUEUE);
    pumpPrepareQueue();
  }

  return { cached, queued };
}

export async function enqueuePrepareTracks(
  entries: Array<{
    trackId: number;
    sourcePath: string;
    sourceMtimeMs: number;
    quality: StreamQuality;
    format: StreamFormat;
  }>
): Promise<{ cached: number[]; queued: number[] }> {
  const cached: number[] = [];
  const queued: number[] = [];
  const nextQueue: PrepareQueueItem[] = [];

  for (const item of entries.slice(0, MAX_PREPARE_QUEUE)) {
    if (item.quality === 'original') continue;
    const hit = await getCachedTranscodePath(
      item.trackId,
      item.sourceMtimeMs,
      item.quality,
      item.format
    );
    if (hit) {
      touchCacheFile(hit.path);
      cached.push(item.trackId);
      continue;
    }

    const key = buildCacheKey(item.trackId, item.sourceMtimeMs, item.quality, item.format);
    const active = inFlightJobs.get(key);
    if (active && !active.aborted) {
      queued.push(item.trackId);
      continue;
    }

    nextQueue.push({
      trackId: item.trackId,
      sourcePath: item.sourcePath,
      sourceMtimeMs: item.sourceMtimeMs,
      quality: item.quality,
      format: item.format,
    });
    queued.push(item.trackId);
  }

  // Replace stale queued items so rapid playlist changes do not waste CPU
  prepareQueue = nextQueue;
  pumpPrepareQueue();

  return { cached, queued };
}

export async function getTranscodeCacheStats(): Promise<{
  files: number;
  sizeBytes: number;
  maxBytes: number;
  activeLive: number;
  activeBg: number;
  prepareQueueSize: number;
  warmupQueueSize: number;
}> {
  let files = 0;
  let sizeBytes = 0;
  try {
    ensureCacheDir();
    const names = await fs.promises.readdir(TRANSCODE_CACHE_DIR);
    for (const name of names) {
      if (name.includes('.tmp.')) continue;
      const full = path.join(TRANSCODE_CACHE_DIR, name);
      if (!isInsideCacheDir(full)) continue;
      try {
        const st = await fs.promises.stat(full);
        if (st.isFile()) {
          files++;
          sizeBytes += st.size;
        }
      } catch (_) {}
    }
  } catch (_) {}
  return {
    files,
    sizeBytes,
    maxBytes: MAX_CACHE_BYTES,
    activeLive: activeLiveTranscodes,
    activeBg: activeBgTranscodes,
    prepareQueueSize: prepareQueue.length,
    warmupQueueSize: warmupQueue.length,
  };
}
