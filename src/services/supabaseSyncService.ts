import { sanitizeGeminiKey, isValidKeyFormat } from '../config/centralKeys.ts';
import { getAdminSessionToken } from './authService.ts';

export interface SupabaseConfig {
  url: string;
  anonKey: string;
  isConnected: boolean;
}

/** Supabase is intentionally disabled for this single-user local-storage build. */
export function getStoredSupabaseConfig(): SupabaseConfig {
  try {
    localStorage.removeItem('judicial_supabase_url');
    localStorage.removeItem('judicial_supabase_key');
    localStorage.removeItem('judicial_cloud_cached_keys');
  } catch {}
  return { url: '', anonKey: '', isConnected: false };
}

export function saveSupabaseConfig(_url: string, _anonKey: string): void {
  clearSupabaseConfig();
}

export function clearSupabaseConfig(): void {
  try {
    localStorage.removeItem('judicial_supabase_url');
    localStorage.removeItem('judicial_supabase_key');
    localStorage.removeItem('judicial_cloud_cached_keys');
  } catch {}
}

export async function testSupabaseConnection(
  _urlInput: string,
  _keyInput: string,
): Promise<{ success: boolean; message: string }> {
  return { success: false, message: 'تم إيقاف Supabase في هذه النسخة. لا يلزم إدخال رابط أو مفتاح قاعدة بيانات.' };
}

/** Only masked server-environment key status is returned; secret values never reach the browser. */
export async function fetchCloudGeminiKeys(): Promise<string[]> {
  try {
    const token = getAdminSessionToken();
    if (!token) return [];
    const response = await fetch('/api/admin/keys-status', { headers: { 'x-admin-session': token } });
    if (!response.ok) return [];
    const data = await response.json().catch(() => ({}));
    return Array.isArray(data?.keys) ? data.keys.map((item: any) => String(item?.masked || '')).filter(Boolean) : [];
  } catch { return []; }
}

export async function saveGeminiKeyToSupabase(geminiKey: string): Promise<{ success: boolean; message: string }> {
  const cleanKey = sanitizeGeminiKey(geminiKey);
  if (!isValidKeyFormat(cleanKey)) return { success: false, message: 'مفتاح Gemini غير صالح.' };
  return {
    success: false,
    message: 'لا يتم حفظ مفاتيح Gemini من داخل الموقع. أضف المفتاح إلى متغيرات بيئة الخادم GEMINI_API_KEYS أو GEMINI_API_KEY ثم أعد النشر.',
  };
}

export async function deleteGeminiKeyFromSupabase(_geminiKey: string): Promise<boolean> {
  return false;
}
