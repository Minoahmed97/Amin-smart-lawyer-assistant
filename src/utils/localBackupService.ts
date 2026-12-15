const BACKUP_FORMAT = 'amin-local-backup';
const BACKUP_VERSION = 3;
const APP_DATABASE_NAMES = ['amin-file-batch-storage', 'amin-legal-vault-original-files', 'amin-legal-data'] as const;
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
  for (let¶»§q«^