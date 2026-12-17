const BACKUP_FORMAT = 'amin-local-backup';
const BACKUP_VERSION = 3;
const APP_DATABASE_NAMES = ['amin-file-batch-storage', 'amin-legal-vault-original-files', 'amin-legal-data', 'amin-local-result-cache'] as const;
const PBKDF2_ITERATIONS = 310_000;
const EXCLUDED_STORAGE_KEY = /(^amin_(?:platform|admin)_session$|^admin_owner_logged_in$|(^|[_-])(token|password|secret|api[_-]?key|authorization)([_-]|$)|supabase)/i;
const APP_STORAGE_KEY_PREFIXES = ['amin_', 'judicial_', '_judicial_', '_egyptian_'];

function isAppStorageKey(key: string): boolean {
  return APP_STORAGE_KEY_PREFIXES.some((prefix) => key.startsWith(prefix));
}

type EncodedValue = any;
type StoreSnapshot = { name: string; keyPath: IDBObjectStoreParameters['keyPath']; autoIncrement: boolean; indexes: Array<{name:string; keyPath: string | string[]; unique:boolean; multiEntry:boolean}>; records: EncodedValue[]; keys?: EncodedValue[] };
type DatabaseSnapshot = { name: string; version: number; stores: StoreSnapshot[] };
type BackupPayload = { format: string; version: number; createdAt: string; databases: DatabaseSnapshot[]; localStorage: Record<string,string>; sessionStorage: Record<string,string> };

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
async function encodeValue(value: any, ancestors = new Set<object>()): Promise<EncodedValue> {
  if (value === null || typeof value !== 'object') return value;
  if (ancestors.has(value)) throw new Error('تحتوي البيانات المحلية على مرجع دائري لا تدعمه النسخة الاحتياطية؛ لم يتم إنشاء نسخة قد تفقد بيانات.');
  const nextAncestors = new Set(ancestors);
  nextAncestors.add(value);

  if (typeof File !== 'undefined' && value instanceof File) {
    return { __aminType: 'File', name: value.name, lastModified: value.lastModified, type: value.type, data: bytesToBase64(new Uint8Array(await value.arrayBuffer())) };
  }
  if (value instanceof Blob) return { __aminType: 'Blob', type: value.type, data: bytesToBase64(new Uint8Array(await value.arrayBuffer())) };
  if (value instanceof Date) return { __aminType: 'Date', value: value.toISOString() };
  if (value instanceof RegExp) return { __aminType: 'RegExp', source: value.source, flags: value.flags, lastIndex: value.lastIndex };
  if (value instanceof Map) {
    const entries: EncodedValue[] = [];
    for (const [mapKey, mapValue] of value.entries()) {
      entries.push([await encodeValue(mapKey, nextAncestors), await encodeValue(mapValue, nextAncestors)]);
    }
    return { __aminType: 'Map', entries };
  }
  if (value instanceof Set) {
    const entries: EncodedValue[] = [];
    for (const item of value.values()) entries.push(await encodeValue(item, nextAncestors));
    return { __aminType: 'Set', entries };
  }
  if (value instanceof DataView) {
    return { __aminType: 'DataView', data: bytesToBase64(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)) };
  }
  if (value instanceof ArrayBuffer) return { __aminType: 'ArrayBuffer', data: bytesToBase64(new Uint8Array(value)) };
  if (ArrayBuffer.isView(value)) return { __aminType: 'TypedArray', name: value.constructor.name, data: bytesToBase64(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)) };
  if (Array.isArray(value)) {
    const items: EncodedValue[] = [];
    for (const item of value) items.push(await encodeValue(item, nextAncestors));
    return items;
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new Error(`نوع بيانات محلي غير مدعوم في النسخ الاحتياطي: ${value.constructor?.name || 'unknown'}. لم يتم إنشاء نسخة ناقصة.`);
  }
  const entries: Array<[string, EncodedValue]> = [];
  for (const [key, item] of Object.entries(value)) entries.push([key, await encodeValue(item, nextAncestors)]);
  return { __aminType: 'Object', entries };
}
function decodeValue(value: any, version = BACKUP_VERSION): any {
  if (Array.isArray(value)) return value.map((item) => decodeValue(item, version));
  if (value && typeof value === 'object') {
    if (version >= 3 && value.__aminType === 'Object' && Array.isArray(value.entries)) {
      return Object.fromEntries(value.entries.map(([key, item]: [string, EncodedValue]) => [key, decodeValue(item, version)]));
    }
    if (value.__aminType === 'File') return new File([base64ToBytes(value.data)], value.name || 'file', { type: value.type || '', lastModified: Number(value.lastModified) || 0 });
    if (value.__aminType === 'Blob') return new Blob([base64ToBytes(value.data)], { type: value.type || '' });
    if (value.__aminType === 'Date') return new Date(value.value);
    if (value.__aminType === 'RegExp') { const result = new RegExp(value.source, value.flags); result.lastIndex = Number(value.lastIndex) || 0; return result; }
    if (value.__aminType === 'Map') return new Map((value.entries || []).map(([key, item]: EncodedValue[]) => [decodeValue(key, version), decodeValue(item, version)]));
    if (value.__aminType === 'Set') return new Set((value.entries || []).map((item: EncodedValue) => decodeValue(item, version)));
    if (value.__aminType === 'DataView') { const bytes = base64ToBytes(value.data); return new DataView(bytes.buffer); }
    if (value.__aminType === 'ArrayBuffer') return base64ToBytes(value.data).buffer;
    if (value.__aminType === 'TypedArray') {
      const bytes = base64ToBytes(value.data);
      const constructors: Record<string, any> = { Uint8Array, Uint8ClampedArray, Int8Array, Uint16Array, Int16Array, Uint32Array, Int32Array, Float32Array, Float64Array, BigInt64Array, BigUint64Array };
      const Ctor = constructors[value.name];
      return Ctor ? new Ctor(bytes.buffer) : bytes;
    }
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, decodeValue(item, version)]));
  }
  return value;
}
function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('تعذرت قراءة بيانات النسخة الاحتياطية.'));
  });
}
function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('فشلت عملية استعادة البيانات.'));
    tx.onabort = () => reject(tx.error || new Error('تم إلغاء استعادة البيانات.'));
  });
}
async function openExistingDatabase(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name);
    request.onsuccess = () => { request.result.onversionchange = () => request.result.close(); resolve(request.result); };
    request.onerror = () => reject(request.error || new Error('تعذر فتح قاعدة بيانات محلية.'));
  });
}
function indexMatches(index: IDBIndex, savedIndex: StoreSnapshot['indexes'][number]): boolean {
  return JSON.stringify(index.keyPath) === JSON.stringify(savedIndex.keyPath)
    && index.unique === savedIndex.unique
    && index.multiEntry === savedIndex.multiEntry;
}

async function openDatabaseForRestore(snapshot: DatabaseSnapshot): Promise<IDBDatabase> {
  const existingDb = await openExistingDatabase(snapshot.name);
  const existingVersion = existingDb.version;
  let needsUpgrade = snapshot.stores.some((savedStore) => {
    if (!existingDb.objectStoreNames.contains(savedStore.name)) return true;
    const currentStore = existingDb.transaction(savedStore.name, 'readonly').objectStore(savedStore.name);
    return savedStore.indexes.some((savedIndex) => {
      if (!currentStore.indexNames.contains(savedIndex.name)) return true;
      return !indexMatches(currentStore.index(savedIndex.name), savedIndex);
    });
  });
  if (!existingDb.objectStoreNames.length && snapshot.stores.length) needsUpgrade = true;
  existingDb.close();
  const version = Math.max(snapshot.version || 1, existingVersion + (needsUpgrade ? 1 : 0));
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(snapshot.name, version);
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const savedStore of snapshot.stores) {
        let store: IDBObjectStore;
        if (!db.objectStoreNames.contains(savedStore.name)) {
          store = db.createObjectStore(savedStore.name, { keyPath: savedStore.keyPath as string | string[] | null, autoIncrement: savedStore.autoIncrement });
        } else {
          store = request.transaction!.objectStore(savedStore.name);
        }
        for (const savedIndex of savedStore.indexes) {
          if (store.indexNames.contains(savedIndex.name)) {
            const currentIndex = store.index(savedIndex.name);
            if (!indexMatches(currentIndex, savedIndex)) store.deleteIndex(savedIndex.name);
          }
          if (!store.indexNames.contains(savedIndex.name)) {
            store.createIndex(savedIndex.name, savedIndex.keyPath, { unique: savedIndex.unique, multiEntry: savedIndex.multiEntry });
          }
        }
      }
    };
    request.onsuccess = () => { request.result.onversionchange = () => request.result.close(); resolve(request.result); };
    request.onerror = () => reject(request.error || new Error('تعذر تجهيز مخزن البيانات لاستعادة النسخة.'));
    request.onblocked = () => reject(new Error('أغلق علامات تبويب التطبيق الأخرى قبل استعادة النسخة.'));
  });
}


function getIndexValue(record: any, keyPath: string | string[]): any {
  if (Array.isArray(keyPath)) {
    const parts = keyPath.map((part) => getIndexValue(record, part));
    return parts.some((part) => part === undefined) ? undefined : parts;
  }
  let value = record;
  for (const part of keyPath.split('.')) {
    if (value === null || value === undefined || !Object.prototype.hasOwnProperty.call(Object(value), part)) return undefined;
    value = value[part];
  }
  return value === undefined ? undefined : value;
}

function assertUniqueIndexValues(records: any[], index: StoreSnapshot['indexes'][number], databaseName: string, storeName: string): void {
  const entries: Array<{ key: IDBValidKey; recordIndex: number }> = [];
  records.forEach((record, recordIndex) => {
    const raw = getIndexValue(record, index.keyPath);
    const candidates = index.multiEntry && Array.isArray(raw) ? raw : [raw];
    for (const candidate of candidates) {
      if (candidate === undefined) continue;
      try {
        indexedDB.cmp(candidate as IDBValidKey, candidate as IDBValidKey);
        entries.push({ key: candidate as IDBValidKey, recordIndex });
      } catch {
        // IndexedDB omits records whose index key is not a valid IndexedDB key.
      }
    }
  });
  entries.sort((left, right) => indexedDB.cmp(left.key, right.key));
  for (let position = 1; position < entries.length; position += 1) {
    if (entries[position - 1].recordIndex !== entries[position].recordIndex
      && indexedDB.cmp(entries[position - 1].key, entries[position].key) === 0) {
      throw new Error(`تعذر ضمان الفهرس الفريد ${databaseName}/${storeName}/${index.name} بسبب قيم مكررة؛ أوقفت الاستعادة قبل تعديل البيانات.`);
    }
  }
}

async function preflightDatabaseLayouts(databases: DatabaseSnapshot[]): Promise<void> {
  if (typeof indexedDB.databases !== 'function') {
    throw new Error('لا يمكن فحص قواعد البيانات المحلية كلها قبل الاستعادة في هذا المتصفح؛ حدّث Chrome ثم أعد المحاولة. لم يتم تعديل البيانات.');
  }
  const infos = await indexedDB.databases();
  const existingNames = new Set(infos.map((info) => info.name).filter((name): name is string => Boolean(name)));
  for (const snapshot of databases) {
    const dbExists = existingNames.has(snapshot.name);
    const db = dbExists ? await openExistingDatabase(snapshot.name) : null;
    try {
      for (const savedStore of snapshot.stores) {
        const savedRecords = savedStore.records;
        for (const savedIndex of savedStore.indexes) {
          if (!savedIndex.unique) continue;
          // Validate the backup itself before any schema upgrade or data write.
          assertUniqueIndexValues(savedRecords, savedIndex, snapshot.name, savedStore.name);
        }
        if (!db || !db.objectStoreNames.contains(savedStore.name)) continue;
        const tx = db.transaction(savedStore.name, 'readonly');
        const currentStore = tx.objectStore(savedStore.name);
        if (JSON.stringify(currentStore.keyPath) !== JSON.stringify(savedStore.keyPath)
          || currentStore.autoIncrement !== savedStore.autoIncrement) {
          throw new Error(`تخطيط مخزن البيانات غير متوافق: ${snapshot.name}/${savedStore.name}. أوقفت الاستعادة قبل أي تعديل على قواعد البيانات.`);
        }
        const currentRecords = await requestResult(currentStore.getAll());
        for (const savedIndex of savedStore.indexes) {
          if (!savedIndex.unique) continue;
          const indexAlreadyMatches = currentStore.indexNames.contains(savedIndex.name)
            && indexMatches(currentStore.index(savedIndex.name), savedIndex);
          // A matching unique index already enforces uniqueness. If it must be
          // created or replaced, check existing rows before IndexedDB upgrades.
          if (!indexAlreadyMatches) {
            assertUniqueIndexValues(currentRecords, savedIndex, snapshot.name, savedStore.name);
          }
        }
      }
    } finally {
      db?.close();
    }
  }
}
function validateBackupPayload(payload: BackupPayload): void {
  if (!Array.isArray(payload.databases)
    || !payload.localStorage || Object.getPrototypeOf(payload.localStorage) !== Object.prototype
    || !payload.sessionStorage || Object.getPrototypeOf(payload.sessionStorage) !== Object.prototype) {
    throw new Error('محتوى النسخة الاحتياطية غير مكتمل.');
  }
  for (const [key, value] of Object.entries(payload.localStorage)) {
    if (typeof key !== 'string' || typeof value !== 'string') throw new Error('بيانات التخزين المحلي في النسخة غير سليمة.');
  }
  for (const [key, value] of Object.entries(payload.sessionStorage)) {
    if (typeof key !== 'string' || typeof value !== 'string') throw new Error('بيانات جلسة المتصفح في النسخة غير سليمة.');
  }
  const databaseNames = new Set<string>();
  for (const database of payload.databases) {
    if (!database || typeof database.name !== 'string' || !database.name
      || !Number.isSafeInteger(database.version) || database.version < 1
      || !Array.isArray(database.stores) || databaseNames.has(database.name)) {
      throw new Error('تعريف إحدى قواعد البيانات في النسخة الاحتياطية غير سليم أو مكرر.');
    }
    databaseNames.add(database.name);
    const storeNames = new Set<string>();
    for (const store of database.stores) {
      if (!store || typeof store.name !== 'string' || !store.name || storeNames.has(store.name)
        || !(store.keyPath === null || typeof store.keyPath === 'string'
          || (Array.isArray(store.keyPath) && store.keyPath.every((part) => typeof part === 'string')))
        || typeof store.autoIncrement !== 'boolean' || !Array.isArray(store.indexes)
        || !Array.isArray(store.records) || (store.keys !== undefined && !Array.isArray(store.keys))
        || (Array.isArray(store.keys) && store.keys.length !== store.records.length)) {
        throw new Error('تعريف أحد مخازن البيانات في النسخة الاحتياطية غير سليم أو مكرر.');
      }
      storeNames.add(store.name);
      const indexNames = new Set<string>();
      for (const index of store.indexes) {
        if (!index || typeof index.name !== 'string' || !index.name || indexNames.has(index.name)
          || !(typeof index.keyPath === 'string'
            || (Array.isArray(index.keyPath) && index.keyPath.every((part) => typeof part === 'string')))
          || typeof index.unique !== 'boolean' || typeof index.multiEntry !== 'boolean') {
          throw new Error('تعريف أحد فهارس قاعدة البيانات في النسخة الاحتياطية غير سليم أو مكرر.');
        }
        indexNames.add(index.name);
      }
      if (store.keyPath === null && (!Array.isArray(store.keys) || store.keys.length !== store.records.length)) {
        throw new Error('النسخة لا تحتوي مفاتيح أحد مخازن البيانات؛ لا يمكن استعادتها بأمان.');
      }
    }
  }
}

async function deriveKey(passphrase: string, salt: Uint8Array): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt','decrypt']);
}

export async function createEncryptedLocalBackup(passphrase: string): Promise<void> {
  if (!passphrase || passphrase.length < 8) throw new Error('كلمة مرور النسخة الاحتياطية يجب ألا تقل عن 8 أحرف.');
  if (typeof indexedDB.databases !== 'function') {
    throw new Error('لا يمكن التأكد من قواعد بيانات التطبيق الموجودة في هذا المتصفح. حدّث Chrome ثم أعد إنشاء النسخة الاحتياطية؛ لم يتم إنشاء نسخة ناقصة.');
  }
  const databaseInfos = await indexedDB.databases();  const existingNames = new Set(databaseInfos.map((info) => info.name).filter((name): name is string => Boolean(name)));
  const databases: DatabaseSnapshot[] = [];
  for (const databaseName of APP_DATABASE_NAMES) {
    if (!existingNames.has(databaseName)) continue;
    const db = await openExistingDatabase(databaseName);
    try {
      const stores: StoreSnapshot[] = [];
      for (const storeName of Array.from(db.objectStoreNames)) {
        const tx = db.transaction(storeName, 'readonly');
        const store = tx.objectStore(storeName);
        const keysRequest = store.getAllKeys();
        const recordsRequest = store.getAll();
        const [keys, records] = await Promise.all([requestResult(keysRequest), requestResult(recordsRequest)]);
        stores.push({
          name: storeName, keyPath: store.keyPath, autoIncrement: store.autoIncrement,
          indexes: Array.from(store.indexNames).map((name) => {
            const index = store.index(name);
            return { name, keyPath: index.keyPath as string | string[], unique: index.unique, multiEntry: index.multiEntry };
          }),
          keys: await Promise.all(keys.map(encodeValue)),
          records: await Promise.all(records.map(encodeValue)),
        });
      }
      databases.push({ name: db.name, version: db.version, stores });
    } finally { db.close(); }
  }
  const local: Record<string,string> = {};
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key && isAppStorageKey(key) && !EXCLUDED_STORAGE_KEY.test(key)) {
      const value = localStorage.getItem(key);
      if (value !== null) local[key] = value;
    }
  }
  const session: Record<string,string> = {};
  for (let i = 0; i < sessionStorage.length; i++) {
    const key = sessionStorage.key(i);
    if (key && isAppStorageKey(key) && !EXCLUDED_STORAGE_KEY.test(key)) {
      const value = sessionStorage.getItem(key);
      if (value !== null) session[key] = value;
    }
  }
  const payload: BackupPayload = { format: BACKUP_FORMAT, version: BACKUP_VERSION, createdAt: new Date().toISOString(), databases, localStorage: local, sessionStorage: session };
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(passphrase, salt);
  const plaintext = new TextEncoder().encode(JSON.stringify(payload));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);
  const envelope = { format: BACKUP_FORMAT, version: BACKUP_VERSION, kdf: 'PBKDF2-SHA256', iterations: PBKDF2_ITERATIONS, salt: bytesToBase64(salt), iv: bytesToBase64(iv), ciphertext: bytesToBase64(new Uint8Array(ciphertext)) };
  const blob = new Blob([JSON.stringify(envelope)], { type: 'application/vnd.amin.backup+json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `amin-legal-backup-${new Date().toISOString().slice(0,10)}.aminbackup`;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export async function restoreEncryptedLocalBackup(file: File, passphrase: string): Promise<{ databases: number; records: number; localKeys: number }> {
  if (!passphrase) throw new Error('أدخل كلمة مرور النسخة الاحتياطية.');
  const envelope = JSON.parse(await file.text());
  if (envelope?.format !== BACKUP_FORMAT || ![1, 2, BACKUP_VERSION].includes(envelope?.version) || envelope?.kdf !== 'PBKDF2-SHA256') {
    throw new Error('ملف النسخة الاحتياطية غير معروف أو إصداره غير مدعوم.');
  }
  const key = await deriveKey(passphrase, base64ToBytes(envelope.salt));
  let plaintext: ArrayBuffer;
  try {
    plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: base64ToBytes(envelope.iv) }, key, base64ToBytes(envelope.ciphertext));
  } catch {
    throw new Error('كلمة المرور غير صحيحة أو ملف النسخة الاحتياطية تالف.');
  }
  const payload = JSON.parse(new TextDecoder().decode(plaintext)) as BackupPayload;
  if (payload?.format !== BACKUP_FORMAT || ![1, 2, BACKUP_VERSION].includes(payload?.version)) {
    throw new Error('محتوى النسخة الاحتياطية غير مكتمل.');
  }
  validateBackupPayload(payload);
  if (payload.databases.some((database) => !APP_DATABASE_NAMES.includes(database.name as any))) {
    throw new Error('تحتوي النسخة على قاعدة بيانات غير معروفة لهذا التطبيق؛ أوقفت الاستعادة لحماية بيانات المتصفح الأخرى.');
  }
  let records = 0;
  // Validate and decode all records before changing any local data.
  const decoded = payload.databases.map((database) => ({
    ...database,
    stores: database.stores.map((store) => ({
      ...store,
      records: store.records.map((record) => decodeValue(record, payload.version)),
      keys: Array.isArray(store.keys) ? store.keys.map((keyValue) => decodeValue(keyValue, payload.version)) : undefined,
    })),
  }));
  for (const database of decoded) {
    for (const store of database.stores) {
      if (store.keyPath === null && (!Array.isArray(store.keys) || store.keys.length !== store.records.length)) {
        throw new Error('هذه النسخة لا تحتوي مفاتيح أحد مخازن البيانات؛ لا يمكن استعادتها بأمان. لم يتم تعديل البيانات.');
      }
    }
  }
  // Check every existing object-store layout before any schema upgrade can occur.
  await preflightDatabaseLayouts(decoded);
  for (const database of decoded) {
    const db = await openDatabaseForRestore(database);
    try {
      for (const store of database.stores) {
        if (!db.objectStoreNames.contains(store.name)) throw new Error(`قاعدة البيانات المحلية تغيرت: ${database.name}/${store.name}. حدّث التطبيق قبل الاستعادة.`);
        const currentStore = db.transaction(store.name, 'readonly').objectStore(store.name);
        if (JSON.stringify(currentStore.keyPath) !== JSON.stringify(store.keyPath) || currentStore.autoIncrement !== store.autoIncrement) {
          throw new Error(`تخطيط مخزن البيانات تغير: ${database.name}/${store.name}. لم يتم تعديل أي بيانات؛ حدّث التطبيق قبل الاستعادة.`);
        }
        for (const index of store.indexes) {
          if (!currentStore.indexNames.contains(index.name) || !indexMatches(currentStore.index(index.name), index)) {
            throw new Error(`تعريف فهرس محلي غير مطابق: ${database.name}/${store.name}/${index.name}. أوقفت الاستعادة قبل استبدال السجلات.`);
          }
        }
      }
    } finally { db.close(); }
  }
  for (const database of decoded) {
    const db = await openDatabaseForRestore(database);
    try {
      const storeNames = database.stores.map((store) => store.name);
      if (!storeNames.length) continue;
      // Restore every store in one transaction so a failure cannot leave this
      // database half-cleared or partially repopulated.
      const tx = db.transaction(storeNames, 'readwrite');
      for (const store of database.stores) {
        const objectStore = tx.objectStore(store.name);
        objectStore.clear();
        for (let index = 0; index < store.records.length; index++) {
          const record = store.records[index];
          if (store.keyPath === null) objectStore.put(record, store.keys![index] as IDBValidKey);
          else objectStore.put(record);
        }
      }
      await transactionDone(tx);
      records += database.stores.reduce((total, store) => total + store.records.length, 0);
    } finally { db.close(); }
  }
  for (let i = localStorage.length - 1; i >= 0; i--) {
    const keyName = localStorage.key(i);
    if (keyName && isAppStorageKey(keyName) && !EXCLUDED_STORAGE_KEY.test(keyName)) localStorage.removeItem(keyName);
  }
  for (const [keyName, value] of Object.entries(payload.localStorage)) {
    if (isAppStorageKey(keyName) && !EXCLUDED_STORAGE_KEY.test(keyName)) localStorage.setItem(keyName, value);
  }
  for (let i = sessionStorage.length - 1; i >= 0; i--) {
    const keyName = sessionStorage.key(i);
    if (keyName && isAppStorageKey(keyName) && !EXCLUDED_STORAGE_KEY.test(keyName)) sessionStorage.removeItem(keyName);
  }
  for (const [keyName, value] of Object.entries(payload.sessionStorage)) {
    if (isAppStorageKey(keyName) && !EXCLUDED_STORAGE_KEY.test(keyName)) sessionStorage.setItem(keyName, value);
  }
  return { databases: decoded.length, records, localKeys: Object.keys(payload.localStorage).length + Object.keys(payload.sessionStorage).length };
}