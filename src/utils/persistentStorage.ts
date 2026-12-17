/** * Persistent Storage Engine for Egyptian Judicial Assistant. * Keeps the newest field value available when localStorage reaches quota, * while preserving the existing localStorage/sessionStorage/memory behavior. */
const memoryCache = new Map<string, string>();
const localStorageFallbackKeys = new Set<string>();
const FALLBACK_MARKER_PREFIX = '__judicial_persistent_fallback__:';

const DURABLE_RESULT_DB = 'amin-local-result-cache';
const DURABLE_RESULT_STORE = 'results';
const DURABLE_RESULT_TOMBSTONE = '__amin_durable_result_cleared__:';
let durableResultDbPromise: Promise<IDBDatabase | null> | null = null;

function isDurableResultKey(key: string): boolean {
  return key === 'judicial_deconstruct_result' ||
    key === 'judicial_reply_result' ||
    key === 'judicial_qualify_result' ||
    key.startsWith('judicial_deconstruct_result_') ||
    key.startsWith('judicial_reply_result_') ||
    key.startsWith('amin_judicial_draft_result_user_') ||
    (key.startsWith('amin_smart_document_editor_') && key.endsWith('_gemini_result')) ||
    key.startsWith('amin_legal_followup_') ||
    key.startsWith('amin_ai_job_payload_') ||
    key.startsWith('amin_ai_job_partial_') ||
    key.startsWith('amin_ai_job_stage_') ||
    key.startsWith('amin_judicial_draft_job_payload_');
}

function openDurableResultDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (!durableResultDbPromise) {
    durableResultDbPromise = new Promise((resolve) => {
      try {
        const request = indexedDB.open(DURABLE_RESULT_DB, 1);
        request.onupgradeneeded = () => {
          const database = request.result;
          if (!database.objectStoreNames.contains(DURABLE_RESULT_STORE)) {
            database.createObjectStore(DURABLE_RESULT_STORE, { keyPath: 'key' });
          }
        };
        request.onsuccess = () => {
          const database = request.result;
          database.onversionchange = () => database.close();
          resolve(database);
        };
        request.onerror = () => resolve(null);
        request.onblocked = () => resolve(null);
      } catch { resolve(null); }
    });
  }
  return durableResultDbPromise;
}

function writeDurableResult(key: string, value: string): Promise<void> {
  return openDurableResultDb().then((database) => new Promise<void>((resolve, reject) => {
    if (!database) { resolve(); return; }
    try {
      const transaction = database.transaction(DURABLE_RESULT_STORE, 'readwrite');
      const store = transaction.objectStore(DURABLE_RESULT_STORE);
      if (value) store.put({ key, value, updatedAt: Date.now() });
      else store.delete(key);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    } catch (error) { reject(error); }
  }));
}

function readDurableResult(key: string): Promise<string | null> {
  return openDurableResultDb().then((database) => new Promise<string | null>((resolve) => {
    if (!database) { resolve(null); return; }
    try {
      const request = database.transaction(DURABLE_RESULT_STORE, 'readonly').objectStore(DURABLE_RESULT_STORE).get(key);
      request.onsuccess = () => {
        const value = request.result?.value;
        resolve(typeof value === 'string' ? value : null);
      };
      request.onerror = () => resolve(null);
    } catch { resolve(null); }
  }));
}

function hasDurableResultTombstone(key: string): boolean {
  const marker = DURABLE_RESULT_TOMBSTONE + key;
  try {
    if (typeof window !== 'undefined' && window.localStorage.getItem(marker) === '1') return true;
    if (typeof window !== 'undefined' && window.sessionStorage.getItem(marker) === '1') return true;
  } catch {}
  return false;
}

export const persistentStorage = {
  getItem(key: string, defaultValue: string = ''): string {
    if (localStorageFallbackKeys.has(key) && memoryCache.has(key)) {
      return memoryCache.get(key) ?? defaultValue;
    }

    // A failed localStorage write can leave an older value under the same key.
    // In that case, use the current session copy before reading that stale value.
    try {
      if (typeof window !== 'undefined' && window.sessionStorage) {
        const fallbackMarker = `${FALLBACK_MARKER_PREFIX}${key}`;
        if (window.sessionStorage.getItem(fallbackMarker) === '1') {
          const fallbackValue = window.sessionStorage.getItem(key);
          if (fallbackValue !== null && fallbackValue !== undefined) {
            memoryCache.set(key, fallbackValue);
            return fallbackValue;
          }
          // Never revive an older localStorage value when its session fallback
          // marker says that the newer value was stored only in sessionStorage.
          return memoryCache.get(key) ?? defaultValue;
        }
      }
    } catch {}

    // 1. Try localStorage when it is the current source of truth.
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        const val = window.localStorage.getItem(key);
        if (val !== null && val !== undefined) {
          memoryCache.set(key, val);
          return val;
        }
      }
    } catch {}

    // 2. Try sessionStorage.
    try {
      if (typeof window !== 'undefined' && window.sessionStorage) {
        const val = window.sessionStorage.getItem(key);
        if (val !== null && val !== undefined) {
          memoryCache.set(key, val);
          return val;
        }
      }
    } catch {}

    // 3. Fallback to memoryCache.
    if (memoryCache.has(key)) {
      return memoryCache.get(key) ?? defaultValue;
    }
    return defaultValue;
  },

  setItem(key: string, rawValue: string): void {
    const value = rawValue === undefined || rawValue === null ? '' : String(rawValue);
    const fallbackMarker = `${FALLBACK_MARKER_PREFIX}${key}`;
    if (isDurableResultKey(key)) {
      try {
        const marker = DURABLE_RESULT_TOMBSTONE + key;
        if (value) {
          window.localStorage.removeItem(marker);
          window.sessionStorage.removeItem(marker);
        } else {
          window.localStorage.setItem(marker, '1');
          window.sessionStorage.setItem(marker, '1');
        }
      } catch {}
      void writeDurableResult(key, value).catch((error) => console.warn('Durable local result backup failed:', error));
    }
    memoryCache.set(key, value);

    let localStorageSaved = false;
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        try {
          window.localStorage.setItem(key, value);
          localStorageSaved = true;
        } catch (firstError) {
          // Preserve the newest text first, then retry after freeing only this
          // key's obsolete value. This is useful when a long OCR/legal result
          // makes replacing the previous value exceed the browser's quota.
          try {
            if (window.sessionStorage) {
              window.sessionStorage.setItem(key, value);
              window.sessionStorage.setItem(fallbackMarker, '1');
            }
          } catch {}

          try {
            window.localStorage.removeItem(key);
            window.localStorage.setItem(key, value);
            localStorageSaved = true;
          } catch (retryError) {
            console.warn('localStorage setItem skipped; using session fallback where available:', retryError || firstError);
          }
        }
      }
    } catch (e) {
      console.warn('localStorage is unavailable; using fallback storage where available:', e);
    }

    // Mirror the latest value. Mark the session copy as authoritative if the
    // local write failed, so getItem never revives a stale localStorage value.
    if (localStorageSaved) localStorageFallbackKeys.delete(key);
    else localStorageFallbackKeys.add(key);

    try {
      if (typeof window !== 'undefined' && window.sessionStorage) {
        window.sessionStorage.setItem(key, value);
        if (localStorageSaved) {
          window.sessionStorage.removeItem(fallbackMarker);
        } else {
          window.sessionStorage.setItem(fallbackMarker, '1');
        }
      }
    } catch (e) {
      if (!localStorageSaved) {
        console.warn('Session fallback storage write failed:', e);
      }
    }
  },

  async setItemAsync(key: string, rawValue: string): Promise<void> {
    const value = rawValue === undefined || rawValue === null ? '' : String(rawValue);
    if (!isDurableResultKey(key)) {
      this.setItem(key, value);
      return;
    }
    const database = await openDurableResultDb();
    if (!database) {
      this.setItem(key, value);
      return;
    }
    const marker = DURABLE_RESULT_TOMBSTONE + key;
    const fallbackMarker = `${FALLBACK_MARKER_PREFIX}${key}`;
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.removeItem(marker);
        window.sessionStorage.removeItem(marker);
      }
    } catch {}
    await writeDurableResult(key, value);
    memoryCache.set(key, value);
    localStorageFallbackKeys.delete(key);
    // Task payloads and checkpoints can be large; keep them in IndexedDB,
    // not in the smaller localStorage/sessionStorage quotas.
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.removeItem(key);
        window.sessionStorage.removeItem(key);
        window.sessionStorage.removeItem(fallbackMarker);
      }
    } catch {}
  },

  async getItemAsync(key: string, defaultValue: string = ''): Promise<string> {
    const current = this.getItem(key, '');
    if (current) return current;
    if (!isDurableResultKey(key) || hasDurableResultTombstone(key)) return defaultValue;
    const saved = await readDurableResult(key);
    if (saved === null || !saved) return defaultValue;
    this.setItem(key, saved);
    return saved;
  },

  getJSON<T>(key: string, defaultValue: T | null = null): T | null {
    const raw = this.getItem(key, '');
    if (!raw) return defaultValue;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return defaultValue;
    }
  },

  setJSON<T>(key: string, value: T): void {
    try {
      const serialized = JSON.stringify(value);
      this.setItem(key, serialized);
    } catch (e) {
      console.warn('setJSON serialization error:', e);
    }
  },

  removeItem(key: string): void {
    if (isDurableResultKey(key)) {
      try {
        const marker = DURABLE_RESULT_TOMBSTONE + key;
        window.localStorage.setItem(marker, '1');
        window.sessionStorage.setItem(marker, '1');
      } catch {}
      void writeDurableResult(key, '').catch((error) => console.warn('Durable local result cleanup failed:', error));
    }
    memoryCache.delete(key);
    localStorageFallbackKeys.delete(key);
    const fallbackMarker = `${FALLBACK_MARKER_PREFIX}${key}`;
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.removeItem(key);
      }
    } catch {}
    try {
      if (typeof window !== 'undefined' && window.sessionStorage) {
        window.sessionStorage.removeItem(key);
        window.sessionStorage.removeItem(fallbackMarker);
      }
    } catch {}
  },
};
