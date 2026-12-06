// Lightweight persistent playback diagnostics (ring buffer in localStorage).
// Helps to understand why Android/Chrome stops background playback or kills the PWA renderer:
// records page lifecycle events (hidden/freeze/resume/pagehide), track transitions and
// detects on next launch whether the previous session was killed while playing.
// Never logs tokens, URLs with credentials or personal data — only track ids and states.

const DIAG_KEY = 'jellyfy_playback_diag_v1';
const HEARTBEAT_KEY = 'jellyfy_playback_heartbeat_v1';
const MAX_ENTRIES = 250;
const MAX_AGE_MS = 10 * 60 * 1000; // Keep and export only the last 10 minutes

type DiagEntry = { t: number; m: string };

let buffer: DiagEntry[] | null = null;
let flushTimer: any = null;

function prune(entries: DiagEntry[], now = Date.now()): DiagEntry[] {
  const cutoff = now - MAX_AGE_MS;
  const recent = entries.filter(
    (e) => e && typeof e.t === 'number' && Number.isFinite(e.t) && e.t >= cutoff
  );
  return recent.length > MAX_ENTRIES ? recent.slice(-MAX_ENTRIES) : recent;
}

function load(): DiagEntry[] {
  if (buffer) {
    buffer = prune(buffer);
    return buffer;
  }
  try {
    const raw = localStorage.getItem(DIAG_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    buffer = Array.isArray(parsed) ? prune(parsed) : [];
  } catch (_) {
    buffer = [];
  }
  return buffer!;
}

function flush() {
  flushTimer = null;
  try {
    const pruned = prune(load());
    buffer = pruned;
    localStorage.setItem(DIAG_KEY, JSON.stringify(pruned));
  } catch (_) {}
}

export function diag(message: string, immediate = false): void {
  if (typeof window === 'undefined') return;
  const now = Date.now();
  const buf = load();
  buf.push({ t: now, m: String(message).slice(0, 300) });
  buffer = prune(buf, now);
  if (immediate) {
    if (flushTimer) clearTimeout(flushTimer);
    flush();
  } else if (!flushTimer) {
    flushTimer = setTimeout(flush, 1500);
  }
}

/** Periodic heartbeat while playing: lets the next launch detect an unexpected renderer kill. */
export function diagHeartbeat(isPlaying: boolean, trackId: number | null | undefined): void {
  try {
    localStorage.setItem(
      HEARTBEAT_KEY,
      JSON.stringify({ t: Date.now(), playing: isPlaying, track: trackId ?? null, hidden: document.hidden })
    );
  } catch (_) {}
}

export function getDiagLogText(maxAgeMs = MAX_AGE_MS): string {
  const now = Date.now();
  const cutoff = now - maxAgeMs;
  const entries = prune(load(), now).filter((e) => e.t >= cutoff);
  buffer = entries;
  try {
    localStorage.setItem(DIAG_KEY, JSON.stringify(entries));
  } catch (_) {}
  const fmt = (ts: number) => {
    const d = new Date(ts);
    return d.toLocaleString(undefined, { hour12: false }) + '.' + String(d.getMilliseconds()).padStart(3, '0');
  };
  const windowMin = Math.round(maxAgeMs / 60000);
  const header = `Jellyfy playback diagnostics (last ${windowMin} min)\nUA: ${navigator.userAgent}\nExported: ${fmt(now)}\n\n`;
  if (entries.length === 0) {
    return header + `(no events in the last ${windowMin} minutes)`;
  }
  return header + entries.map((e) => `${fmt(e.t)}  ${e.m}`).join('\n');
}

export function clearDiagLog(): void {
  buffer = [];
  try {
    localStorage.removeItem(DIAG_KEY);
  } catch (_) {}
}

let initialized = false;
export function initPlaybackDiagnostics(): void {
  if (initialized || typeof window === 'undefined' || typeof document === 'undefined') return;
  initialized = true;

  // Detect how the previous session ended
  try {
    const raw = localStorage.getItem(HEARTBEAT_KEY);
    const hb = raw ? JSON.parse(raw) : null;
    const wasDiscarded = Boolean((document as any).wasDiscarded);
    if (hb && hb.playing) {
      const ago = Math.round((Date.now() - Number(hb.t || 0)) / 1000);
      const hadPagehide = Boolean(hb.pagehideAt && Date.now() - Number(hb.pagehideAt) < 20000);
      if (hadPagehide) {
        diag(
          `[startup] previous session was PLAYING (track #${hb.track}, hidden=${hb.hidden}) — page reloaded/unloaded (${ago}s ago)`,
          true
        );
      } else {
        diag(
          `[startup] previous session was PLAYING (track #${hb.track}, hidden=${hb.hidden}) — last heartbeat ${ago}s ago` +
            ` → app was killed during playback${wasDiscarded ? ' (document.wasDiscarded=true: Chrome tab discard)' : ' (renderer process killed by OS / Chrome)'}`,
          true
        );
      }
    } else {
      diag(`[startup] app launched (wasDiscarded=${wasDiscarded})`, true);
    }
    localStorage.setItem(
      HEARTBEAT_KEY,
      JSON.stringify({ t: Date.now(), playing: false, track: hb?.track ?? null, hidden: document.hidden })
    );
  } catch (_) {}

  const mem = () => {
    try {
      const m = (performance as any).memory;
      return m ? ` heap=${Math.round(m.usedJSHeapSize / 1048576)}MB` : '';
    } catch (_) {
      return '';
    }
  };

  document.addEventListener('visibilitychange', () => diag(`[lifecycle] visibility=${document.visibilityState}${mem()}`, true));
  document.addEventListener('freeze', () => diag('[lifecycle] FREEZE (page frozen by Chrome)', true));
  document.addEventListener('resume', () => diag('[lifecycle] resume after freeze', true));
  window.addEventListener('pagehide', (e) => {
    try {
      const raw = localStorage.getItem(HEARTBEAT_KEY);
      if (raw) {
        const hb = JSON.parse(raw);
        if (hb && typeof hb === 'object') {
          localStorage.setItem(HEARTBEAT_KEY, JSON.stringify({ ...hb, pagehideAt: Date.now() }));
        }
      }
    } catch (_) {}
    diag(`[lifecycle] pagehide persisted=${(e as PageTransitionEvent).persisted}`, true);
  });
  window.addEventListener('online', () => diag('[net] online'));
  window.addEventListener('offline', () => diag('[net] offline'));
}
