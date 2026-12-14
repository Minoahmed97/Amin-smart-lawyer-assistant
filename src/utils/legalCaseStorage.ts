export interface LocalLegalCaseRecord {
  userId: string;
  case_id: string;
  case_data: any;
  created_at?: string;
  updated_at?: string;
}

const DB_NAME = 'amin-legal-data';
const DB_VERSION = 1;
const STORE_NAME = 'cases';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('التخزين المحلي غير مدعوم في هذا المتصفح.'));
      return;
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        const store = database.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('userId', 'userId', { unique: false });
        store.createIndex('updatedAt', 'updated_at', { unique: false });
      }
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => reject(request.error || new Error('تعذر فتح مخزن القضايا المحلي.'));
    request.onblocked = () => reject(new Error('مخزن القضايا مشغول بتحديث آخر. أغلق النسخ الأخرى من التطبيق ثم أعد المحاولة.'));
  });
}

function storageId(userId: string, caseId: string): string {
  return `${userId}::${caseId}`;
}

export async function listLocalLegalCaseRecords(userId: string): Promise<LocalLegalCaseRecord[]> {
  if (!userId) return [];
  const database = await openDatabase();
  try {
    return await new Promise<LocalLegalCaseRecord[]>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readonly');
      const request = transaction.objectStore(STORE_NAME).index('userId').getAll(userId);
      request.onsuccess = () => {
        const rows = Array.isArray(request.result) ? request.result : [];
        resolve(rows
          .filter((row: any) => row?.userId === userId && row?.case_id && row?.case_data?.caseId === row.case_id)
          .sort((a: any, b: any) => Date.parse(b.updated_at || '') - Date.parse(a.updated_at || '')) as LocalLegalCaseRecord[]);
      };
      request.onerror = () => reject(request.error || new Error('تعذرت قراءة ملفات القضايا المحفوظة محليًا.'));
      transaction.onerror = () => reject(transaction.error || new Error('تعذرت قراءة مخزن القضايا المحلي.'));
    });
  } finally {
    database.close();
  }
}

export async function saveLocalLegalCaseRecord(record: LocalLegalCaseRecord): Promise<void> {
  if (!record.userId || !record.case_id || record.case_data?.caseId !== record.case_id) {
    throw new Error('بيانات ملف القضية غير صالحة للحفظ المحلي.');
  }
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite');
      transaction.objectStore(STORE_NAME).put({
        ...record,
        id: storageId(record.userId, record.case_id),
      });
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error || new Error('تعذر حفظ ملف القضية محليًا.'));
      transaction.onabort = () => reject(transaction.error || new Error('تم إلغاء حفظ ملف القضية المحلي.'));
    });
  } finally {
    database.close();
  }
}

export async function deleteLocalLegalCaseRecord(userId: string, caseId: string): Promise<void> {
  if (!userId || !caseId) return;
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite');
      transaction.objectStore(STORE_NAME).delete(storageId(userId, caseId));
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error || new Error('تعذر حذف ملف القضية من التخزين المحلي.'));
      transaction.onabort = () => reject(transaction.error || new Error('تم إلغاء حذف ملف القضية المحلي.'));
    });
  } finally {
    database.close();
  }
}
