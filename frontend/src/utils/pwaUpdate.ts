import { isPlaybackActive } from '../store/playerStore';
import { diag } from './playbackDiag';

type UpdateSWFn = (reloadPage?: boolean) => Promise<void>;

let swRegistration: ServiceWorkerRegistration | null = null;
let updateSWFn: UpdateSWFn | null = null;
let updatePostponed = false;

export function registerPwaUpdateController(
  updateSW: UpdateSWFn,
  registration?: ServiceWorkerRegistration | null
) {
  updateSWFn = updateSW;
  if (registration) {
    swRegistration = registration;
  }
}

export function setPwaRegistration(registration: ServiceWorkerRegistration | null) {
  swRegistration = registration;
}

export function setPwaUpdatePostponed(val: boolean) {
  updatePostponed = val;
}

export function isPwaUpdatePostponed(): boolean {
  return updatePostponed;
}

/**
 * Checks for a new Service Worker version (with a short timeout so pull-to-refresh never hangs).
 * If music is NOT playing and a new version is waiting, activates it cleanly.
 * If music IS playing, never interrupts playback — only checks in background.
 * Returns true if an update activation/reload was initiated.
 */
export async function checkAndApplyPwaUpdateIfIdle(timeoutMs = 2500): Promise<boolean> {
  try {
    let reg = swRegistration;
    if (!reg && 'serviceWorker' in navigator) {
      reg = (await navigator.serviceWorker.getRegistration()) || null;
      if (reg) swRegistration = reg;
    }

    if (!reg) return false;

    // Trigger SW update check with a bounded timeout
    await Promise.race([
      reg.update().catch(() => {}),
      new Promise<void>((resolve) => window.setTimeout(resolve, timeoutMs)),
    ]);

    // If a new worker is currently installing and playback is idle, give it a brief moment to finish installing
    if (reg.installing && !isPlaybackActive()) {
      await new Promise<void>((resolve) => {
        const installing = reg!.installing;
        if (!installing) {
          resolve();
          return;
        }
        const timer = window.setTimeout(resolve, 2000);
        const onStateChange = () => {
          if (installing.state === 'installed' || installing.state === 'redundant') {
            window.clearTimeout(timer);
            installing.removeEventListener('statechange', onStateChange);
            resolve();
          }
        };
        installing.addEventListener('statechange', onStateChange);
      });
    }

    if (!isPlaybackActive() && (reg.waiting || updatePostponed)) {
      if (reg.waiting && updateSWFn) {
        updatePostponed = false;
        diag('[pwa] applying waiting SW on pull-to-refresh (idle)', true);
        await updateSWFn(true);
        return true;
      }
    }

    return false;
  } catch {
    return false;
  }
}
