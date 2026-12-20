import { neon } from '@neondatabase/serverless';
import crypto from 'node:crypto';

type NeonSql = ReturnType<typeof neon>;
let sqlClient: NeonSql | null = null;
let ownerIdPromise: Promise<string> | null = null;

export function getNeonSql(): NeonSql {
  const connectionString = String(process.env.APP_DATABASE_URL || process.env.DATABASE_URL || '').trim();
  if (!connectionString) {
    const error: any = new Error('DATABASE_URL غير مضبوط على Vercel؛ تعذر الاتصال بقاعدة Neon.');
    error.statusCode = 503;
    throw error;
  }
  if (!sqlClient) sqlClient = neon(connectionString);
  return sqlClient;
}

export async function getPrimaryOwnerId(): Promise<string> {
  if (!ownerIdPromise) {
    ownerIdPromise = (async () => {
      const sql = getNeonSql();
      let rows: any[];
      try {
        rows = await sql`SELECT id FROM public.app_owner WHERE owner_key = 'primary' LIMIT 1`;
      } catch (error: any) {
        // Temporary, non-sensitive connection diagnostics: never log DATABASE_URL or credentials.
        try {
          const diagnostic = await sql`
            SELECT current_database() AS database_name,
                   current_schema() AS schema_name,
                   current_setting('search_path') AS search_path,
                   to_regclass('public.app_owner')::text AS app_owner_relation
          `;
          const info = (diagnostic as any[])?.[0] || {};
          let connectionHost: string | null = null;
          try { connectionHost = new URL(String(process.env.APP_DATABASE_URL || process.env.DATABASE_URL || '')).hostname || null; } catch {}
          console.error('[Neon connection diagnostic]', JSON.stringify({
            database: info.database_name || null,
            schema: info.schema_name || null,
            searchPath: info.search_path || null,
            connectionHost,
            appOwnerRelation: info.app_owner_relation || null,
            originalErrorCode: error?.code || error?.cause?.code || null,
            originalErrorMessage: String(error?.message || '').slice(0, 180)
          }));
        } catch (diagnosticError: any) {
          console.error('[Neon connection diagnostic failed]', JSON.stringify({
            originalErrorCode: error?.code || error?.cause?.code || null,
            diagnosticErrorCode: diagnosticError?.code || diagnosticError?.cause?.code || null
          }));
        }
        throw error;
      }
      const id = String((rows as any[])?.[0]?.id || '');
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
        throw new Error('سجل المالك الأساسي غير موجود في Neon. تحقق من تشغيل مخطط قاعدة البيانات.');
      }
      return id;
    })().catch((error) => {
      ownerIdPromise = null;
      throw error;
    });
  }
  return ownerIdPromise;
}

function encryptionKey(): Buffer {
  const secret = String(process.env.APP_ENCRYPTION_KEY || '').trim();
  if (secret.length < 32) {
    const error: any = new Error('APP_ENCRYPTION_KEY غير مضبوط أو أقصر من 32 حرفاً على Vercel.');
    error.statusCode = 503;
    throw error;
  }
  return crypto.createHash('sha256').update(secret, 'utf8').digest();
}

export function encryptSecret(plainText: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(String(plainText), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['v1', iv.toString('base64url'), tag.toString('base64url'), encrypted.toString('base64url')].join('.');
}

export function decryptSecret(value: string): string {
  const [version, ivText, tagText, encryptedText] = String(value || '').split('.');
  if (version !== 'v1' || !ivText || !tagText || !encryptedText) {
    throw new Error('صيغة السر المشفر المخزن في Neon غير صالحة.');
  }
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(ivText, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagText, 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(encryptedText, 'base64url')),
    decipher.final(),
  ]).toString('utf8');
}

export function fingerprintSecret(value: string): string {
  return crypto.createHmac('sha256', encryptionKey()).update(String(value), 'utf8').digest('hex');
}

export async function readEncryptedSetting(settingKey: string): Promise<string | null> {
  const sql = getNeonSql();
  const rows = await sql`SELECT encrypted_value FROM public.app_platform_settings WHERE setting_key = ${settingKey} LIMIT 1`;
  const value = (rows as any[])?.[0]?.encrypted_value;
  return typeof value === 'string' && value ? decryptSecret(value) : null;
}

export async function writeEncryptedSetting(settingKey: string, value: string): Promise<void> {
  const sql = getNeonSql();
  const encrypted = encryptSecret(value);
  await sql`
    INSERT INTO public.app_platform_settings (setting_key, encrypted_value, json_value, updated_at)
    VALUES (${settingKey}, ${encrypted}, NULL, now())
    ON CONFLICT (setting_key) DO UPDATE
    SET encrypted_value = EXCLUDED.encrypted_value, json_value = NULL, updated_at = now()
  `;
}
