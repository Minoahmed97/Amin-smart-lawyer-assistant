import { sanitizeGeminiKey, isValidKeyFormat } from './centralKeys.ts';

/**
 * No persistent credential store is used by this application.
 * Gemini credentials are read only from server environment variables. The
 * browser never receives the secret values and Supabase is never used
 * as a database for API credentials. Vercel environment variables hold server secrets only.
 */
export type GeminiKeyRuntimeStatus = 'not_tested' | 'working' | 'invalid' | 'quota' | 'temporary' | 'error';
export type OCRGroqFallbackConfig = { enabled: boolean; apiKey: string; model: string };

const runtimeStatus = new Map<string, {
  runtimeStatus: GeminiKeyRuntimeStatus;
  lastModel: string | null;
  lastError: string | null;
  lastAttemptAt: string | null;
}>();

function readEnvKeyList(names: string[]): string[] {
  const values: string[] = [];
  for (const name of names) {
    const raw = String(process.env[name] || '').trim();
    if (!raw) continue;
    let parsed: unknown = raw;
    if (raw.startsWith('[')) {
      try { parsed = JSON.parse(raw); } catch { parsed = raw; }
    }
    const entries = Array.isArray(parsed) ? parsed : raw.split(/[\\n,;]+/);
    for (const entry of entries) {
      const key = sanitizeGeminiKey(entry);
      if (isValidKeyFormat(key) && !values.includes(key)) values.push(key);
    }
  }
  return values;
}

function readNumberedKeys(prefix: string, max = 40): string[] {
  const values: string[] = [];
  for (let index = 1; index <= max; index += 1) {
    const key = sanitizeGeminiKey(process.env[`${prefix}_${index}`]);
    if (isValidKeyFormat(key) && !values.includes(key)) values.push(key);
  }
  return values;
}

function readGeminiKeys(names: string[], numberedPrefix: string): string[] {
  return [...readEnvKeyList(names), ...readNumberedKeys(numberedPrefix)].filter((key, index, all) => all.indexOf(key) === index);
}

function maskKey(key: string): string {
  return key.length > 8 ? `${key.slice(0, 4)}...${key.slice(-4)}` : '****';
}

export async function fetchServerCloudGeminiKeys(_timeoutMs?: number, _forceRefresh = false): Promise<string[]> {
  return [
    ...readGeminiKeys(['GEMINI_API_KEYS', 'GEMINI_API_KEY', 'GOOGLE_GENAI_API_KEY', 'GOOGLE_API_KEY'], 'GEMINI_API_KEY'),
    ...readNumberedKeys('GEMINI_KEY'),
  ].filter((key, index, all) => all.indexOf(key) === index);
}

export async function fetchServerCloudGeminiKeyRuntimeStatuses(): Promise<Array<{
  masked: string;
  runtimeStatus: GeminiKeyRuntimeStatus;
  lastModel: string | null;
  lastError: string | null;
  lastAttemptAt: string | null;
}>> {
  const keys = await fetchServerCloudGeminiKeys();
  return keys.map((key) => ({
    masked: maskKey(key),
    ...(runtimeStatus.get(key) || {
      runtimeStatus: 'not_tested' as const,
      lastModel: null,
      lastError: null,
      lastAttemptAt: null,
    }),
  }));
}

export async function recordServerCloudGeminiKeyAttempt(
  geminiKey: string,
  model: string,
  status: Exclude<GeminiKeyRuntimeStatus, 'not_tested'>,
  errorMessage?: string,
): Promise<void> {
  const key = sanitizeGeminiKey(geminiKey);
  if (!isValidKeyFormat(key)) return;
  runtimeStatus.set(key, {
    runtimeStatus: status,
    lastModel: String(model || '').slice(0, 120) || null,
    lastError: errorMessage ? String(errorMessage).slice(0, 500) : null,
    lastAttemptAt: new Date().toISOString(),
  });
}

function envOnlyError(): Error {
  const error: any = new Error('إدارة المفاتيح من داخل الموقع متوقفة منعاً لحفظ الأسرار في قاعدة بيانات. أضف المفاتيح في متغيرات بيئة الخادم GEMINI_API_KEYS أو GEMINI_API_KEY ثم أعد النشر.');
  error.statusCode = 403;
  return error;
}

export async function saveServerCloudGeminiKey(_geminiKey: string): Promise<boolean> {
  throw envOnlyError();
}
export async function deleteServerCloudGeminiKey(_geminiKey: string): Promise<boolean> {
  throw envOnlyError();
}

export async function fetchServerCloudOCRGeminiKeys(_timeoutMs?: number): Promise<string[]> {
  const dedicated = readGeminiKeys(['GEMINI_OCR_API_KEYS', 'GEMINI_OCR_API_KEY'], 'GEMINI_OCR_API_KEY');
  return dedicated.length ? dedicated : fetchServerCloudGeminiKeys();
}
export async function saveServerCloudOCRGeminiKey(_geminiKey: string): Promise<boolean> {
  throw envOnlyError();
}
export async function deleteServerCloudOCRGeminiKey(_geminiKey: string): Promise<boolean> {
  throw envOnlyError();
}

const OCR_GROQ_DEFAULT_MODEL = 'qwen/qwen3.8-27b';
export async function fetchServerCloudOCRGroqFallbackConfig(_forceRefresh = false): Promise<OCRGroqFallbackConfig> {
  const apiKey = String(process.env.GROQ_API_KEY || '').trim();
  return {
    enabled: String(process.env.OCR_GROQ_ENABLED || '').toLowerCase() === 'true' && /^gsk_[A-Za-z0-9_-]{20,}$/.test(apiKey),
    apiKey: /^gsk_[A-Za-z0-9_-]{20,}$/.test(apiKey) ? apiKey : '',
    model: String(process.env.OCR_GROQ_MODEL || OCR_GROQ_DEFAULT_MODEL).trim().slice(0, 100) || OCR_GROQ_DEFAULT_MODEL,
  };
}
export async function saveServerCloudOCRGroqFallbackConfig(_config: OCRGroqFallbackConfig): Promise<boolean> {
  const error: any = new Error('إعداد Groq يُقرأ من متغيرات بيئة الخادم فقط (GROQ_API_KEY وOCR_GROQ_ENABLED وOCR_GROQ_MODEL)، ولا يُحفظ داخل الموقع.');
  error.statusCode = 403;
  throw error;
}

export default function handler(req: any, res: any) {
  return res.status(200).json({ ok: true, storage: 'environment-only' });
}
