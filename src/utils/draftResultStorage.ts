const DATABASE_NAME = 'amin-judicial-draft-results';
const DATABASE_VERSION = 1;
const STORE_NAME = 'results';

interface DraftResultRecord {
  key: string;
  userId: string;
  fingerprint: string;
  content: string;
  updatedAt: string;
}

const sanitize = (value: string | null | undefined) =>
  String(value || 'default').replace(/[^a-zA-Z0-9_-]/g, '_');

function recordKey(userId: string | null | undefined, fingerprint: string): string {
  return `${sanitize(userId)}::${fingerprint}`;
}

function openDraftResultDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is not available in this browser.'));
      return;
    }
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME, { keyPath: 'key' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Could not open draft result storage.'));
    request.onblocked = () => reject(new Error('Draft result storage upgrade is blocked by another tab.'));
  });
}

export async function getDraftResult(userId: string | null | undefined, fingerprint: string): Promise<string> {
  if (!fingerprint) return '';
  const database = await openDraftResultDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readonly');
      const request = transaction.objectStore(STORE_NAME).get(recordKey(userId, fingerprint));
      request.onsuccess = () => {
        const record = request.result as DraftResultRecord | undefined;
        resolve(record && record.fingerprint === fingerprint && record.userId === sanitize(userId) ? record.content : '');
      };
      request.onerror = () => reject(request.error || new Error('Could not read the saved draft result.'));
    });
  } finally {
    database.close();
  }
}

export async function setDraftResult(userId: string | null | undefined, fingerprint: string, content: string): Promise<void> {
  if (!fingerprint) return;
  const database = await openDraftResultDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite');
      const record: DraftResultRecord = {
        key: recordKey(userId, fingerprint),
        userId: sanitize(userId),
        fingerprint,
        content: String(content || ''),
        updatedAt: new Date().toISOString(),
      };
      transaction.objectStore(STORE_NAME).put(record);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error || new Error('Could not save the draft result.'));
      transaction.onabort = () => reject(transaction.error || new Error('Draft result save was aborted.'));
    });
  } finally {
    database.close();
  }
}

export async function removeDraftResult(userId: string | null | undefined, fingerprint: string): Promise<void> {
  if (!fingerprint) return;
  const database = await openDraftResultDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite');
      transaction.objectStore(STORE_NAME).delete(recordKey(userId, fingerprint));
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error || new Error('Could not remove the saved draft result.'));
      transaction.onabort = () => reject(transaction.error || new Error('Draft result removal was aborted.'));
    });
  } finally {
    database.close();
  }
}
