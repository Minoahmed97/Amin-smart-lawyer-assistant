import { LegalCaseContext } from '../types.ts';
import { persistentStorage } from '../utils/persistentStorage.ts';

export interface LegalCaseRecord {
  case_id: string;
  case_data: LegalCaseContext;
  created_at?: string;
  updated_at?: string;
}

const DB_NAME = 'amin-local-lawyer-data';
const DB_VERSION = 1;
const STORE_NAME = 'legal-cases';
const legacyKey = (userId: string) => `amin_legal_case_files_${String(userId || 'owner').replace(/[^a-zA-Z0-9_-]/g, '_')}`;

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('التخزين المحلي الدائم غير مدعوم في هذا المتصفح.'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME, { keyPath: 'case_id' });
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => reject(request.error || new Error('تعذر فتح قاعدة بيانات القضايا المحلية.'));
    request.onblocked = () => reject(new Error('قاعدة البيانات المحلية مشغولة في نافذة أخرى.'));
  });
}

async function withStore<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest, fallback: string): Promise<T> {
  const db = await openDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, mode);
      const request = action(tx.objectStore(STORE_NAME));
      let value: T | undefined;
      request.onsuccess = () => { value = request.result as T; };
      request.onerror = () => reject(request.error || new Error(fallback));
      tx.oncomplete = () => resolve(value as T);
      tx.onerror = () => reject(tx.error || new Error(fallback));
      tx.onabort = () => reject(tx.error || new Error(fallback));
    });
  } finally {
    db.close();
  }
}

async function migrateLegacyCases(userId: string): Promise<void> {
  const legacyRows: LegalCaseRecord[] = [];
  try {
    const keys = new Set<string>([legacyKey(userId)]);
    if (typeof localStorage !== 'undefined') {
      for (let index = 0; index < localStorage.length; index += 1) {
        const key = localStorage.key(index);
        if (key?.startsWith('amin_legal_case_files_')) keys.add(key);
      }
    }
    for (const key of keys) {
      const rows = persistentStorage.getJSON<LegalCaseRecord[]>(key, []);
      if (Array.isArray(rows)) legacyRows.push(...rows);
    }
  } catch {}
  if (!legacyRows.length) return;
  const existing = await withStore<LegalCaseRecord[]>('readonly', store => store.getAll(), 'تعذر فحص القضايا المحلية.');
  const existingIds = new Set(existing.map(row => row.case_id));
  const missing = legacyRows.filter(row => row?.case_id && row?.case_data?.caseId === row.case_id && !existingIds.has(row.case_id));
  if (!missing.length) return;
  const db = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      for (const row of missing) tx.objectStore(STORE_NAME).put(row);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('تعذر نقل القضايا القديمة إلى التخزين المحلي الدائم.'));
      tx.onabort = () => reject(tx.error || new Error('تم إلغاء نقل القضايا القديمة.'));
    });
  } finally {
    db.close();
  }
}

export async function listLegalCases(_userId: string): Promise<{ cases: LegalCaseRecord[]; cloudAvailable: boolean }> {
  await migrateLegacyCases(_userId);
  const rows = await withStore<LegalCaseRecord[]>('readonly', store => store.getAll(), 'تعذر استعادة ملفات القضايا من الجهاز.');
  return {
    cases: rows.sort((a, b) => Date.parse(b.updated_at || '') - Date.parse(a.updated_at || '')),
    cloudAvailable: false,
  };
}

export async function saveLegalCase(_userId: string, context: LegalCaseContext): Promise<{ cases: LegalCaseRecord[]; cloudSaved: boolean }> {
  await migrateLegacyCases();
  const existing = await withStore<LegalCaseRecord | undefined>('readonly', store => store.get(context.caseId), 'تعذر قراءة ملف القضية المحلي.');
  const now = new Date().toISOString();
  const record: LegalCaseRecord = {
    case_id: context.caseId,
    case_data: context,
    created_at: existing?.created_at || now,
    updated_at: now,
  };
  await withStore<IDBValidKey>('readwrite', store => store.put(record), 'تعذر حفظ ملف القضية على الجهاز.');
  const { cases } = await listLegalCases(_userId);
  return { cases, cloudSaved: false };
}

export async function deleteLegalCase(_userId: string, caseId: string): Promise<{ cases: LegalCaseRecord[]; cloudDeleted: boolean }> {
  await withStore<undefined>('readwrite', store => store.delete(caseId), 'تعذر حذف ملف القضية من الجهاز.');
  const { cases } = await listLegalCases(_userId);
  return { cases, cloudDeleted: false };
}

export async function getLocalLegalCases(userId: string): Promise<LegalCaseRecord[]> {
  return (await listLegalCases(userId)).cases;
}
