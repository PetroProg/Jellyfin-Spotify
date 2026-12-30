// Lightweight IndexedDB key-value store with a synchronous in-memory mirror.
// Eliminates localStorage's 5 MB quota limit and synchronous JSON.stringify main-thread stalls
// for large playlist & Liked Songs caches while keeping reads 0ms synchronous.

const DB_NAME = 'jellyfy_metadata_v1';
const DB_VERSION = 1;
const STORE_NAME = 'kv';

const MIGRATE_EXACT_KEYS = [
  'jellyfy_all_playlists_cache',
  'jellyfy_daily_mixes_cache',
  'jellyfy_cached_liked_tracks',
];
const MIGRATE_PREFIX = 'jellyfy_offline_playlist_';

const memStore = new Map<string, any>();
let dbPromise: Promise<IDBDatabase | null> | null = null;
let initPromise: Promise<void> | null = null;
let isHydrated = false;

function openDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        console.warn('[IdbCache] Failed to open IndexedDB, using memory/localStorage fallback');
        resolve(null);
      };
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

function putToDb(db: IDBDatabase, key: string, value: any): Promise<void> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

function deleteFromDb(db: IDBDatabase, key: string): Promise<void> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

function readAllFromDb(db: IDBDatabase): Promise<Array<[string, any]>> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const entries: Array<[string, any]> = [];
      const cursorReq = store.openCursor();
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor) {
          entries.push([String(cursor.key), cursor.value]);
          cursor.continue();
        } else {
          resolve(entries);
        }
      };
      cursorReq.onerror = () => resolve(entries);
    } catch {
      resolve([]);
    }
  });
}

/**
 * Hydrates the in-memory mirror from IndexedDB and performs a one-time migration
 * of heavy metadata caches out of localStorage. Safe to call multiple times.
 */
export function initMetadataCache(): Promise<void> {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    const db = await openDb();
    if (db) {
      const existing = await readAllFromDb(db);
      for (const [k, v] of existing) {
        if (!memStore.has(k)) {
          memStore.set(k, v);
        }
      }

      // One-time migration from legacy localStorage keys
      if (typeof localStorage !== 'undefined') {
        try {
          const keysToMigrate: string[] = [];
          for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (!k) continue;
            if (MIGRATE_EXACT_KEYS.includes(k) || k.startsWith(MIGRATE_PREFIX)) {
              keysToMigrate.push(k);
            }
          }

          for (const k of keysToMigrate) {
            try {
              const raw = localStorage.getItem(k);
              if (raw && !memStore.has(k)) {
                const parsed = JSON.parse(raw);
                memStore.set(k, parsed);
                await putToDb(db, k, parsed);
              }
              // Free up localStorage quota once migrated to IndexedDB
              localStorage.removeItem(k);
            } catch {}
          }
        } catch {}
      }
    }
    isHydrated = true;
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('jellyfy:idb_ready'));
    }
  })();
  return initPromise;
}

export function isMetadataCacheHydrated(): boolean {
  return isHydrated;
}

/**
 * Synchronous read from the in-memory mirror, with automatic fallback to localStorage
 * if called before initMetadataCache completes or when IndexedDB is unavailable.
 */
export function getMetaCache<T = any>(key: string): T | null {
  if (memStore.has(key)) {
    return memStore.get(key) as T;
  }
  if (typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(key);
      if (raw !== null) {
        const parsed = JSON.parse(raw) as T;
        memStore.set(key, parsed);
        return parsed;
      }
    } catch {}
  }
  return null;
}

/**
 * Updates the in-memory mirror immediately (0ms) and persists asynchronously to IndexedDB.
 */
export function setMetaCache(key: string, value: any): void {
  memStore.set(key, value);
  openDb()
    .then((db) => {
      if (db) {
        return putToDb(db, key, value);
      }
      // Fallback only when IndexedDB is completely unavailable
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem(key, JSON.stringify(value));
        } catch {}
      }
    })
    .catch(() => {});
}

export function deleteMetaCache(key: string): void {
  memStore.delete(key);
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(key);
    } catch {}
  }
  openDb()
    .then((db) => {
      if (db) return deleteFromDb(db, key);
    })
    .catch(() => {});
}

export function deleteMetaCacheByPrefix(prefix: string): void {
  const toDelete: string[] = [];
  for (const k of memStore.keys()) {
    if (k.startsWith(prefix)) toDelete.push(k);
  }
  for (const k of toDelete) {
    deleteMetaCache(k);
  }
}
