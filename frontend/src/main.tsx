/// <reference types="vite-plugin-pwa/client" />
import React from 'react';
import ReactDOM from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { isPlaybackActive } from './store/playerStore';
import { diag } from './utils/playbackDiag';
import {
  isPwaUpdatePostponed,
  registerPwaUpdateController,
  setPwaRegistration,
  setPwaUpdatePostponed,
} from './utils/pwaUpdate';
import { initMetadataCache } from './utils/idbCache';
import App from './App';
import './index.css';

// PWA update handler: checks for updates on startup, focus, and back online
const updateSW = registerSW({
  immediate: true,
  onNeedRefresh() {
    if (isPlaybackActive()) {
      console.log('[PWA] New version available, but songs are currently playing. Postponing update until browser reload.');
      diag('[pwa] update ready — deferred while playing');
      setPwaUpdatePostponed(true);
      return;
    }
    console.log('[PWA] New version available, reloading to apply updates...');
    diag('[pwa] applying SW update (idle)', true);
    setPwaUpdatePostponed(false);
    updateSW(true);
  },
  onOfflineReady() {
    console.log('[PWA] Application ready to work offline');
  },
  onRegistered(registration?: ServiceWorkerRegistration) {
    if (registration) {
      setPwaRegistration(registration);
      // If a new worker is waiting and no songs are playing, activate immediately
      if (registration.waiting && !isPlaybackActive()) {
        console.log('[PWA] Service worker waiting found on startup. Applying update...');
        diag('[pwa] applying waiting SW on startup', true);
        setPwaUpdatePostponed(false);
        updateSW(true);
      }

      // 1. Immediately trigger an update check on startup
      registration.update().catch(() => {});

      // 2. Check for updates whenever user returns to the app / focuses the tab
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          registration.update().catch(() => {});
        }
      });

      // 3. Check for updates whenever internet connectivity returns
      window.addEventListener('online', () => {
        registration.update().catch(() => {});
      });

      // 4. Periodic background update check every 10 minutes
      setInterval(() => {
        registration.update().catch(() => {});
      }, 10 * 60 * 1000);
    }
  },
});

registerPwaUpdateController(updateSW);

// Auto-reload once new service worker takes over clients
// Suppressed if music is currently playing or if the update was postponed until manual browser reload
if ('serviceWorker' in navigator) {
  let refreshing = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (refreshing) return;
    if (isPlaybackActive() || isPwaUpdatePostponed()) {
      console.log('[PWA] Service worker updated, but playback is active or update was postponed. Reload suppressed until browser reload.');
      return;
    }
    refreshing = true;
    window.location.reload();
  });
}

// Hydrate IndexedDB metadata mirror before first render (bounded 250ms race so startup never blocks)
Promise.race([
  initMetadataCache(),
  new Promise<void>((resolve) => setTimeout(resolve, 250)),
]).finally(() => {
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
});
