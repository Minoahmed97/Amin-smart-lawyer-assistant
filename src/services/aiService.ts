import { getSessionToken } from './authService.ts';
import { upload } from '@vercel/blob/client';
import type { LegalCaseContext, SmartDocumentEditorRequest } from '../types.ts';
import { getAllLawModels } from '../utils/legalVaultService.ts';

// Throttling control to prevent burst requests
let lastRequestTimestamp = 0;
const MIN_REQUEST_INTERVAL_MS = 150;

async function throttleRequests(): Promise<void> {
  const now = Date.now();
  const timeSinceLast = now - lastRequestTimestamp;
  if (timeSinceLast < MIN_REQUEST_INTERVAL_MS) {
    await new Promise((r) => setTimeout(r, MIN_REQUEST_INTERVAL_MS - timeSinceLast));
  }
  lastRequestTimestamp = Date.now();
}

export function getRequestHeaders(): Record<string, string> {
  // Gemini credentials stay exclusively on the central server.
  // The AI endpoints require the user's existing central session token.
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const sessionToken = getSessionToken();
  if (sessionToken) headers.Authorization = `Bearer ${sessionToken}`;
  return headers;
}

export function cleanDirectResponse(rawText: string): string {
  if (!rawText) return '';
  let text = rawText.trim();
  const introPatterns = [
    /^(?:[\s\*\#\-\>]*)(?:أهلاً|مرحباً|عزيزي|المحامي|إليك)[^\n]*\n+/i,
  ];
  for (const pattern of introPatterns) {
    text = text.replace(pattern, '').trim();
  }
  return text;
}

export function formatFriendlyLegalAiError(rawMsg: string): string {
  if (!rawMsg) return 'حدث خطأ غير متوقع...';
  if (rawMsg.includes('413') || rawMsg.includes('Payload Too Large')) {
    return 'حجم الملف كبير جداً، يرجى تقسيمه أو تقليله.';
  }
  return 'تعذر إتمام العملية حالياً، يرجى المحاولة لاحقاً...';
}


type SavedJobType = 'counter-brief' | 'deconstruct' | 'reply' | 'qualify' | 'refine' | 'ocr';

export interface SavedOcrJob {
  jobId: string;
  fileName: string;
  mimeType: string;
  status: 'pending' | 'completed' | 'failed';
  createdAt: string;
  error?: string;
}

export interface SavedOcrTaskLifecycle {
  onStatus?: (status: 'queued' | 'processing' | 'completed' | 'failed') => void | Promise<void>;
  onProgress?: (partialText: string) => void | Promise<void>;
  onStage?: (stage: 'drafting' | 'reviewing' | 'completed' | 'failed') => void;
  signal?: AbortSignal;
  enqueueOnly?: boolean;
  deferQueue?: boolean;
}

function sanitizeStoragePart(value: string): string {
  return String(value || 'default').replace(/[^a-zA-Z0-9_-]/g, '_');
}

type PrivacyEntry = { token: string; original: string };
type PrivacyResult = { payload: Record<string, any>; entries: PrivacyEntry[]; status: 'masked' | 'none' | 'unavailable'; counts: Record<string, number> };

function privacyMapStorageKey(userId: string | undefined, jobId: string): string {
  return `amin_privacy_map_${sanitizeStoragePart(userId || 'default')}_${sanitizeStoragePart(jobId)}`;
}

function publishPrivacyStatus(jobId: string, status: PrivacyResult['status'], counts: Record<string, number> = {}): void {
  const messages = {
    masked: 'تم حجب البيانات المحددة أدناه محلياً قبل إرسال الطلب إلى Gemini. قد تبقى بيانات شخصية داخل النص الحر لم يتمكن النظام من اكتشافها.',
    none: 'لم يتم اكتشاف بيانات قابلة للحجب في هذه المهمة. لا تعتبر ذلك ضماناً لخلو النص من البيانات الشخصية.',
    unavailable: 'تعذر حفظ خريطة الحجب محلياً؛ لم يتم حجب البيانات وستستمر المهمة بالمسار الحالي.',
  };
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('amin-privacy-status', {
        detail: { jobId, status, message: messages[status], counts, total: Object.values(counts).reduce((sum, count) => sum + count, 0), phase: 'before-send' },
      }));
    }
  } catch {}
}

function privacyCategoryForKey(key: string): string | null {
  if (/(?:national.?id|national.?number|identity.?number|رقم.?قومي|بطاقة.?رقم)/i.test(key)) return 'NATIONAL_ID';
  if (/(?:phone|mobile|telephone|هاتف|موبايل|تليفون)/i.test(key)) return 'PHONE';
  if (/(?:address|العنوان|عنوان)/i.test(key)) return 'ADDRESS';
  if (/(?:case.?number|رقم.?الدعوى|رقم.?القضية|رقم.?الجنحة|رقم.?الاستئناف)/i.test(key)) return 'CASE_NUMBER';
  if (/(?:email|البريد.?الإلكتروني)/i.test(key)) return 'EMAIL';
  if (/(?:client.?name|opponent.?name|party.?name|plaintiff.?name|defendant.?name|applicant.?name|owner.?name|clientName|opponentName|اسم.?الموكل|اسم.?الخصم|اسم.?المدعي|اسم.?المدعى.?عليه|اسم.?الطالب|اسم.?صاحب)/i.test(key)) return 'PARTY';
  return null;
}

function maskLegalJobPayload(payload: Record<string, any>, userId: string | undefined, jobId: string): PrivacyResult {
  const key = privacyMapStorageKey(userId, jobId);
  let entries: PrivacyEntry[] = [];
  let hadStoredMap = false;
  try {
    const raw = localStorage.getItem(key);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        entries = parsed.filter((entry) => entry && typeof entry.token === 'string' && typeof entry.original === 'string');
        hadStoredMap = true;
      }
    }
  } catch {
    return { payload, entries: [], status: 'unavailable', counts: {} };
  }

  const candidates: Array<{ original: string; category: string }> = [];
  const addCandidate = (value: unknown, category: string) => {
    if (typeof value !== 'string') return;
    const original = value.trim();
    if (original.length < 3 || /^\[[A-Z_]+_\d+\]$/.test(original)) return;
    if (!candidates.some((item) => item.original === original)) candidates.push({ original, category });
  };
  const inspect = (value: any, field = '') => {
    if (typeof value === 'string') {
      const category = privacyCategoryForKey(field);
      if (category) addCandidate(value, category);
      if (/^[\[{]/.test(value.trim())) {
        try {
          const parsed = JSON.parse(value);
          if (parsed && typeof parsed === 'object') inspect(parsed, field);
        } catch {}
      }
      return;
    }
    if (Array.isArray(value)) { value.forEach((item) => inspect(item, field)); return; }
    if (value && typeof value === 'object') {
      Object.entries(value).forEach(([childKey, child]) => inspect(child, childKey));
    }
  };
  if (!hadStoredMap) {
    inspect(payload);
    const scanText = (value: any) => {
      if (typeof value === 'string') {
        const patterns: Array<[RegExp, string]> = [
          [/(?:^|[^\p{L}\p{N}])([0-9٠-٩۰-۹]{14})(?=$|[^\p{L}\p{N}])/gu, 'NATIONAL_ID'],
          [/(?:^|[^\p{L}\p{N}])((?:01|٠١|۰۱)[0125٠١٢٥۰۱۲۵][0-9٠-٩۰-۹]{8})(?=$|[^\p{L}\p{N}])/gu, 'PHONE'],
          [/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, 'EMAIL'],
        ];
        for (const [pattern, category] of patterns) {
          for (const match of value.matchAll(pattern)) {
            const found = match[1] || match[0];
            addCandidate(found, category);
          }
        }
        if (/^[\[{]/.test(value.trim())) {
          try { const parsed = JSON.parse(value); if (parsed && typeof parsed === 'object') scanText(parsed); } catch {}
        }
      } else if (Array.isArray(value)) value.forEach(scanText);
      else if (value && typeof value === 'object') Object.values(value).forEach(scanText);
    };
    scanText(payload);
    const counters: Record<string, number> = {};
    for (const candidate of candidates.sort((a, b) => b.original.length - a.original.length)) {
      counters[candidate.category] = (counters[candidate.category] || 0) + 1;
      entries.push({ original: candidate.original, token: `[${candidate.category}_${String(counters[candidate.category]).padStart(2, '0')}]` });
    }
    if (entries.length) {
      try {
        localStorage.setItem(key, JSON.stringify(entries));
        if (localStorage.getItem(key) !== JSON.stringify(entries)) throw new Error('privacy map persistence failed');
      } catch {
        return { payload, entries: [], status: 'unavailable' };
      }
    }
  }

  const replaceText = (value: string): string => {
    let result = value;
    for (const entry of entries) {
      if (entry.original) result = result.split(entry.original).join(entry.token);
    }
    return result;
  };
  const transform = (value: any): any => {
    if (typeof value === 'string') {
      if (/^[\[{]/.test(value.trim())) {
        try {
          const parsed = JSON.parse(value);
          if (parsed && typeof parsed === 'object') return JSON.stringify(transform(parsed));
        } catch {}
      }
      return replaceText(value);
    }
    if (Array.isArray(value)) return value.map(transform);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([childKey, child]) => [childKey, transform(child)]));
    }
    return value;
  };
  const counts = entries.reduce<Record<string, number>>((result, entry) => {
    const category = entry.token.match(/^\[([A-Z_]+)_\d+\]$/)?.[1] || 'OTHER';
    result[category] = (result[category] || 0) + 1;
    return result;
  }, {});
  return {
    payload: transform(payload),
    entries,
    status: entries.length ? 'masked' : 'none',
    counts,
  };
}

function restorePrivacyText(value: string, entries: PrivacyEntry[]): string {
  let result = value;
  for (const entry of entries) {
    if (entry.token) result = result.split(entry.token).join(entry.original);
  }
  return result;
}

/** Stable local identity for a drafting snapshot; ignores volatile updatedAt fields. */
export function getDraftCaseFingerprint(input: any): string {
  let context: any = input?.caseContext || null;
  if (typeof context === 'string') {
    try { context = JSON.parse(context); } catch { context = null; }
  }
  const materials = Array.isArray(context?.materials)
    ? context.materials.filter((item: any) => item && item.kind !== 'drafting_snapshot')
        .map((item: any) => ({ kind: String(item.kind || ''), title: String(item.title || ''), content: String(item.content || '') }))
    : [];
  const identity = JSON.stringify({
    caseId: String(context?.caseId || ''),
    caseTitle: String(input?.caseTitle || context?.caseTitle || ''),
    court: String(input?.courtType || context?.court || ''),
    circuit: String(input?.circuit || context?.circuit || ''),
    caseNumber: String(input?.caseNumber || context?.caseNumber || ''),
    clientName: String(input?.clientName || context?.clientName || ''),
    clientRole: String(input?.clientRole || context?.clientRole || ''),
    opponentName: String(input?.opponentName || context?.opponentName || ''),
    workType: String(input?.customJudicialWorkType || input?.judicialWorkType || input?.briefType || context?.selectedDocumentType || ''),
    facts: String(input?.facts || ''),
    defenses: String(input?.defenses || context?.defenses || ''),
    requests: String(input?.requests || context?.requests || ''),
    customInstructions: String(input?.customInstructions || ''),
    executionMode: String(input?.executionMode || ''),
    executionReport: String(input?.executionReport || ''),
    sourceDocumentType: String(input?.sourceDocumentType || ''),
    mandatoryRequests: String(input?.mandatoryRequests || ''),
    materials,
  });
  let hashA = 0x811c9dc5;
  let hashB = 5381;
  for (let index = 0; index < identity.length; index += 1) {
    const code = identity.charCodeAt(index);
    hashA = Math.imul(hashA ^ code, 0x01000193);
    hashB = Math.imul(hashB, 33) ^ code;
  }
  return `case-${(hashA >>> 0).toString(36)}-${(hashB >>> 0).toString(36)}-${identity.length.toString(36)}`;
}

export interface SavedDraftJobReference { jobId: string; caseFingerprint: string; updatedAt: string; }
function draftJobReferenceStorageKey(userId: string | undefined, fingerprint: string): string {
  return `amin_judicial_draft_job_ref_${sanitizeStoragePart(userId || 'default')}_${sanitizeStoragePart(fingerprint)}`;
}
export function getSavedDraftJobReference(userId: string | undefined, fingerprint: string): SavedDraftJobReference | null {
  if (!fingerprint) return null;
  try {
    const raw = localStorage.getItem(draftJobReferenceStorageKey(userId, fingerprint));
    const value = raw ? JSON.parse(raw) : null;
    return value && typeof value.jobId === 'string' && value.caseFingerprint === fingerprint ? value as SavedDraftJobReference : null;
  } catch { return null; }
}
function saveDraftJobReference(userId: string | undefined, jobId: string, fingerprint: string): void {
  if (!jobId || !fingerprint) return;
  try { localStorage.setItem(draftJobReferenceStorageKey(userId, fingerprint), JSON.stringify({ jobId, caseFingerprint: fingerprint, updatedAt: new Date().toISOString() } satisfies SavedDraftJobReference)); }
  catch (error) { console.warn('Draft recovery reference could not be saved:', error); }
}
export function clearSavedDraftJobReference(userId: string | undefined, fingerprint: string, expectedJobId?: string): void {
  if (!fingerprint) return;
  const reference = getSavedDraftJobReference(userId, fingerprint);
  if (expectedJobId && reference?.jobId !== expectedJobId) return;
  try {
    localStorage.removeItem(draftJobReferenceStorageKey(userId, fingerprint));
    if (reference) {
      const currentJobKey = jobStorageKey('counter-brief', userId);
      if (localStorage.getItem(currentJobKey) === reference.jobId) localStorage.removeItem(currentJobKey);
    }
  } catch {}
}

function ocrJobsStorageKey(scope: string, userId?: string): string {
  return `amin_ai_ocr_jobs_${sanitizeStoragePart(scope)}_${sanitizeStoragePart(userId || 'default')}`;
}

function readSavedOcrJobs(scope: string, userId?: string): SavedOcrJob[] {
  try {
    const raw = localStorage.getItem(ocrJobsStorageKey(scope, userId));
    const rows = raw ? JSON.parse(raw) : [];
    return Array.isArray(rows) ? rows.filter((row) =>
      row && typeof row.jobId === 'string' && typeof row.fileName === 'string'
    ) as SavedOcrJob[] : [];
  } catch {
    return [];
  }
}

function writeSavedOcrJobs(scope: string, userId: string | undefined, rows: SavedOcrJob[]): void {
  try {
    if (rows.length) localStorage.setItem(ocrJobsStorageKey(scope, userId), JSON.stringify(rows));
    else localStorage.removeItem(ocrJobsStorageKey(scope, userId));
  } catch (error) {
    console.warn('OCR job recovery metadata could not be saved:', error);
  }
}

function upsertSavedOcrJob(scope: string, userId: string | undefined, job: SavedOcrJob): void {
  const rows = readSavedOcrJobs(scope, userId).filter((row) => row.jobId !== job.jobId);
  rows.push(job);
  writeSavedOcrJobs(scope, userId, rows);
}

function updateSavedOcrJob(scope: string, userId: string | undefined, jobId: string, status: SavedOcrJob['status'], error?: string): void {
  const rows = readSavedOcrJobs(scope, userId).map((row) => row.jobId === jobId ? { ...row, status, ...(error ? { error } : {}) } : row);
  writeSavedOcrJobs(scope, userId, rows);
}

export function getSavedOcrJobs(scope: string, userId?: string): SavedOcrJob[] {
  return readSavedOcrJobs(scope, userId).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export function acknowledgeSavedOcrJob(scope: string, userId: string | undefined, jobId: string): void {
  const rows = readSavedOcrJobs(scope, userId).filter((row) => row.jobId !== jobId);
  writeSavedOcrJobs(scope, userId, rows);
  const key = jobStorageKey('ocr', userId, scope);
  try {
    if (localStorage.getItem(key) === jobId) localStorage.removeItem(key);
  } catch {}
}


function makeJobId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  } catch {}
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.random() * 16 | 0;
    return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
  });
}

function jobStorageKey(type: SavedJobType, userId?: string, storageScope?: string): string {
  const user = sanitizeStoragePart(userId || 'default');
  if (type === 'counter-brief') return `amin_judicial_draft_job_id_${user}`;
  if (type === 'ocr' && storageScope) return `amin_ai_job_ocr_${sanitizeStoragePart(storageScope)}_${user}`;
  return `amin_ai_job_${type}_${user}`;
}

function draftJobPayloadKey(userId: string | undefined, fingerprint: string, jobId: string): string {
  return `amin_judicial_draft_job_payload_${sanitizeStoragePart(userId || 'default')}_${sanitizeStoragePart(fingerprint)}_${sanitizeStoragePart(jobId)}`;
}
function savedTaskPayloadKey(type: SavedJobType, userId?: string, scope?: string): string {
  const base = `amin_ai_job_payload_${sanitizeStoragePart(type)}_${sanitizeStoragePart(userId || 'default')}`;
  return type === 'counter-brief' && scope ? `${base}_${sanitizeStoragePart(scope)}` : base;
}
function savedTaskPartialKey(type: SavedJobType, userId?: string, scope?: string): string {
  const base = `amin_ai_job_partial_${sanitizeStoragePart(type)}_${sanitizeStoragePart(userId || 'default')}`;
  return type === 'counter-brief' && scope ? `${base}_${sanitizeStoragePart(scope)}` : base;
}
function saveTaskPayload(type: SavedJobType, userId: string | undefined, payload: Record<string, any>, scope?: string): void {
  try { localStorage.setItem(savedTaskPayloadKey(type, userId, scope), JSON.stringify(payload)); } catch {}
}
function readTaskPayload(type: SavedJobType, userId?: string, scope?: string): Record<string, any> | null {
  try {
    const raw = localStorage.getItem(savedTaskPayloadKey(type, userId, scope));
    const value = raw ? JSON.parse(raw) : null;
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch { return null; }
}
function saveTaskPartial(type: SavedJobType, userId: string | undefined, text: string, scope?: string): void {
  try { if (text) localStorage.setItem(savedTaskPartialKey(type, userId, scope), text); } catch {}
}
function readTaskPartial(type: SavedJobType, userId?: string, scope?: string): string {
  try { return localStorage.getItem(savedTaskPartialKey(type, userId, scope)) || ''; } catch { return ''; }
}
function clearTaskRecovery(type: SavedJobType, userId?: string, scope?: string): void {
  try {
    localStorage.removeItem(savedTaskPayloadKey(type, userId, scope));
    localStorage.removeItem(savedTaskPartialKey(type, userId, scope));
  } catch {}
}
function saveDraftJobPayload(userId: string | undefined, fingerprint: string, jobId: string, payload: Record<string, any>): void {
  try { localStorage.setItem(draftJobPayloadKey(userId, fingerprint, jobId), JSON.stringify(payload)); }
  catch (error) { console.warn('Draft recovery payload could not be persisted locally:', error); }
}
function readDraftJobPayload(userId: string | undefined, fingerprint: string, jobId: string): Record<string, any> | null {
  try {
    const raw = localStorage.getItem(draftJobPayloadKey(userId, fingerprint, jobId));
    const value = raw ? JSON.parse(raw) : null;
    return value && typeof value === 'object' && typeof value.facts === 'string' && value._draftCaseFingerprint === fingerprint ? value : null;
  } catch { return null; }
}
function clearDraftJobPayload(userId: string | undefined, fingerprint: string, jobId: string): void {
  try { localStorage.removeItem(draftJobPayloadKey(userId, fingerprint, jobId)); } catch {}
}

export async function enableCompletionPushNotifications(): Promise<'enabled' | 'denied' | 'unsupported' | 'failed'> {
  try {
    if (typeof window === 'undefined' || !('Notification' in window) || !('serviceWorker' in navigator) || !('PushManager' in window)) return 'unsupported';
    // Fetch the public key from the backend so the browser and server always
    // use the same VAPID configuration; the private key never leaves the server.
    const keyResponse = await fetch('/api/gemini/jobs?action=push-public-key', {
      method: 'GET',
      headers: getRequestHeaders(),
      cache: 'no-store',
    });
    if (!keyResponse.ok) {
      const keyError = await keyResponse.json().catch(() => ({}));
      console.warn('Completion push server configuration is unavailable:', keyResponse.status, keyError?.error || '');
      return 'failed';
    }
    const keyData = await keyResponse.json().catch(() => ({}));
    const publicKey = String(keyData?.publicKey || '').trim();
    if (!publicKey) return 'failed';
    const permission = Notification.permission;
    if (permission !== 'granted') return permission === 'denied' ? 'denied' : 'failed';
    await navigator.serviceWorker.register('/sw.js');
    const readyRegistration = await navigator.serviceWorker.ready;
    let subscription = await readyRegistration.pushManager.getSubscription();
    if (!subscription) {
      const padding = '='.repeat((4 - publicKey.length % 4) % 4);
      const base64 = (publicKey + padding).replace(/-/g, '+').replace(/_/g, '/');
      const raw = atob(base64);
      const applicationServerKey = Uint8Array.from(raw, (character) => character.charCodeAt(0));
      subscription = await readyRegistration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
    }
    const response = await fetch('/api/gemini/jobs', {
      method: 'POST',
      headers: getRequestHeaders(),
      body: JSON.stringify({ action: 'subscribe-push', subscription: subscription.toJSON() }),
    });
    if (!response.ok) {
      const subscriptionError = await response.json().catch(() => ({}));
      console.warn('Could not save completion notification subscription:', response.status, subscriptionError?.error || '');
      return 'failed';
    }
    return 'enabled';
  } catch (error) {
    // Notification permission or push setup must never block the requested legal task.
    console.warn('Completion notifications are unavailable on this device/browser:', error);
    return 'failed';
  }
}

function createOcrAbortError(): Error {
  const error = new Error('تم إلغاء معالجة الملف وحذفه من القائمة.');
  error.name = 'AbortError';
  return error;
}

async function cancelServerOcrJob(jobId: string, headers: Record<string, string>): Promise<void> {
  if (!jobId) return;
  try {
    await fetch('/api/gemini/jobs', {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'cancel-ocr', jobId }),
      signal: AbortSignal.timeout(8000),
    });
  } catch (error) {
    console.warn('The OCR job cancellation request could not reach the server:', error);
  }
}

export async function cancelSavedOcrTask(jobId: string): Promise<void> {
  await cancelServerOcrJob(jobId, getRequestHeaders());
}

async function requestSavedJob<T extends Record<string, any>>(
  type: SavedJobType,
  payload: T,
  onChunk?: (text: string) => void,
  userId?: string,
  resumeId?: string,
  storageScope?: string,
  ocrMetadata?: { fileName: string; mimeType: string },
  forcedJobId?: string,
  lifecycle?: SavedOcrTaskLifecycle,
): Promise<string> {
  const key = jobStorageKey(type, userId, storageScope);
  const jobId = resumeId || forcedJobId || makeJobId();
  let jobPayload: T = payload;
  const initialDraftFingerprint = type === 'counter-brief' ? String((jobPayload as any)._draftCaseFingerprint || '') : '';
  const recoveryScopeKey = type === 'counter-brief' ? `${initialDraftFingerprint}_${jobId}` : undefined;
  const hasProvidedPayload = Object.values(jobPayload).some((value) => value !== undefined && value !== null && String(value).length > 0);
  const savedPayload = type === 'counter-brief' && recoveryScopeKey ? readDraftJobPayload(userId, initialDraftFingerprint, jobId) : readTaskPayload(type, userId);
  if (!hasProvidedPayload && savedPayload) jobPayload = savedPayload as T;
  const privacyEnabled = ['counter-brief', 'deconstruct', 'reply'].includes(type);
  const privacyResult = privacyEnabled
    ? maskLegalJobPayload(jobPayload, userId, jobId)
    : { payload: jobPayload, entries: [] as PrivacyEntry[], status: 'none' as const, counts: {} as Record<string, number> };
  jobPayload = privacyResult.payload as T;
  if (privacyEnabled) publishPrivacyStatus(jobId, privacyResult.status, privacyResult.counts);
  const privacyEntries = privacyResult.entries;
  if (Object.values(jobPayload).some((value) => value !== undefined && value !== null && String(value).length > 0)) {
    saveTaskPayload(type, userId, jobPayload, recoveryScopeKey);
    if (type === 'counter-brief' && recoveryScopeKey) saveDraftJobPayload(userId, initialDraftFingerprint, jobId, jobPayload);
  }
  let storage: Storage | null = null;
  try {
    if (typeof localStorage !== 'undefined') storage = localStorage;
  } catch {
    // IndexedDB in the upload component remains the durable source of the OCR job ID.
  }
  // A manual run always gets a new id. Reusing an old localStorage id is only
  // allowed when the caller explicitly invokes one of the resume functions.
  // Keep the newly generated id before POST so a lost response can be recovered
  // idempotently without charging for a second generation.
  if (type === 'counter-brief' && recoveryScopeKey) saveDraftJobReference(userId, jobId, initialDraftFingerprint);
  const reportOcrStatus = async (status: 'queued' | 'processing' | 'completed' | 'failed') => {
    try {
      await lifecycle?.onStatus?.(status);
    } catch (error) {
      // A local UI/IndexedDB status write must not interrupt or duplicate a server OCR job.
      console.warn('Could not persist the current OCR task status:', error);
    }
  };
  try {
    storage?.setItem(key, jobId);
  } catch (error) {
    console.warn('OCR job ID could not be mirrored to localStorage; the IndexedDB file record remains authoritative:', error);
  }
  const hasLocalJobReference = () => {
    try { return storage?.getItem(key) === jobId; } catch { return false; }
  };
  if (type === 'ocr' && storageScope && ocrMetadata && !resumeId) {
    upsertSavedOcrJob(storageScope, userId, {
      jobId,
      fileName: ocrMetadata.fileName,
      mimeType: ocrMetadata.mimeType,
      status: 'pending',
      createdAt: new Date().toISOString(),
    });
  }
  const clearJobReference = () => {
    try { if (hasLocalJobReference()) storage?.removeItem(key); } catch {}
    if (type === 'counter-brief' && recoveryScopeKey) clearSavedDraftJobReference(userId, recoveryScopeKey, jobId);
    if (type === 'ocr' && storageScope) {
      writeSavedOcrJobs(storageScope, userId, readSavedOcrJobs(storageScope, userId).filter((row) => row.jobId !== jobId));
    }
  };

  const headers = getRequestHeaders();
  const cancelIfAborted = async () => {
    if (type === 'ocr' && lifecycle?.signal?.aborted) {
      await cancelServerOcrJob(jobId, headers);
      clearJobReference();
      throw createOcrAbortError();
    }
  };
  let created = Boolean(resumeId);
  if (!resumeId) {
    // Retry transient create responses with the same ID; this is idempotent and cannot duplicate generation.
    await cancelIfAborted();
    let receivedHttpResponse = false;
    let createData: any = null;
    for (let attempt = 0; attempt < 4 && !created; attempt += 1) {
      receivedHttpResponse = false;
      try {
        const createResponse = await fetch('/api/gemini/jobs', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            taskType: String(jobPayload._routeTaskType || type),
            payload: jobPayload,
            jobId,
            deferQueue: type === 'ocr' && lifecycle?.deferQueue === true,
          }),
        });
        receivedHttpResponse = true;
        if (!createResponse.ok) {
          const error = await createResponse.json().catch(() => ({}));
          if ([408, 425, 429, 500, 502, 503, 504].includes(createResponse.status) && attempt < 3) {
            await new Promise((resolve) => setTimeout(resolve, 700 * (attempt + 1)));
            continue;
          }
          const failure: any = new Error(error?.error || `تعذر حفظ المهمة (${createResponse.status}).`);
          failure.status = createResponse.status;
          failure.statusCode = createResponse.status;
          clearJobReference();
          throw failure;
        }
        createData = await createResponse.json().catch(() => ({}));
        created = true;
      } catch (err: any) {
        // A lost response may mean the server accepted the job, so keep the same ID and poll it.
        if (receivedHttpResponse || (!hasLocalJobReference() && !forcedJobId)) throw err;
        if (attempt < 3) {
          await new Promise((resolve) => setTimeout(resolve, 700 * (attempt + 1)));
          continue;
        }
      }
    }
    if (created && type === 'ocr') {
      const initialStatus = String(createData?.status || 'queued');
      const normalizedInitialStatus: 'queued' | 'processing' | 'completed' | 'failed' = initialStatus === 'running' ? 'processing'
        : initialStatus === 'completed' ? 'completed'
          : initialStatus === 'failed' ? 'failed'
            : 'queued';
      await reportOcrStatus(normalizedInitialStatus);
    }
  }

  await cancelIfAborted();
  // Batch image uploads first create all server-side job records, then start the ordered queue.
  if (type === 'ocr' && lifecycle?.enqueueOnly) return '';
  let lastText = '';
  let lastDisplayedText = '';
  let lastReportedOcrStatus = '';
  let transientFailures = 0;
  let consecutiveNotFound = 0;
  let recoveryAttempted = false;
  while (true) {
    await cancelIfAborted();
    try {
      const response = await fetch(`/api/gemini/jobs?id=${encodeURIComponent(jobId)}`, {
        method: 'GET',
        headers,
        cache: 'no-store',
        ...(type === 'ocr' && lifecycle?.signal ? { signal: lifecycle.signal } : {}),
      });
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        if (response.status === 404) consecutiveNotFound++;
        else consecutiveNotFound = 0;
        const failure: any = new Error(
          error?.error || (response.status === 404
            ? 'لم يتم العثور على المهمة المحفوظة لهذا الحساب.'
            : `تعذر استرجاع حالة المهمة (${response.status}).`),
        );
        failure.statusCode = response.status;
        throw failure;
      }
      const data = await response.json();
      transientFailures = 0;
      consecutiveNotFound = 0;
      if (lifecycle?.onStage && ['drafting', 'reviewing', 'completed', 'failed'].includes(String(data?.stage || ''))) lifecycle.onStage(data.stage);
      if (type === 'ocr') {
        const currentStatus = String(data?.status || '');
        const normalizedStatus = currentStatus === 'completed' || currentStatus === 'failed'
          ? currentStatus
          : currentStatus === 'queued' || currentStatus === 'running' ? 'processing' : '';
        if (normalizedStatus && normalizedStatus !== lastReportedOcrStatus) {
          lastReportedOcrStatus = normalizedStatus;
          await reportOcrStatus(normalizedStatus as 'processing' | 'completed' | 'failed');
        }
      }
      const currentText = String(data?.partialResult || data?.result || '');
      // Keep checkpoints masked on-device/server; only restore values for the visible UI.
      const restoredCurrentText = restorePrivacyText(currentText, privacyEntries);
      let progressChanged = false;
      if (currentText.length > lastText.length && currentText.startsWith(lastText)) {
        const delta = restoredCurrentText.startsWith(lastDisplayedText)
          ? restoredCurrentText.slice(lastDisplayedText.length)
          : restoredCurrentText;
        if (delta && onChunk) onChunk(delta);
        lastText = currentText;
        lastDisplayedText = restoredCurrentText;
        saveTaskPartial(type, userId, lastText, recoveryScopeKey);
        progressChanged = true;
      } else if (currentText && !lastText) {
        if (onChunk) onChunk(restoredCurrentText);
        lastText = currentText;
        lastDisplayedText = restoredCurrentText;
        saveTaskPartial(type, userId, lastText, recoveryScopeKey);
        progressChanged = true;
      }
      if (type === 'ocr' && progressChanged && lifecycle?.onProgress) {
        try { await lifecycle.onProgress(restoredCurrentText); }
        catch (progressError) { console.warn('Could not update OCR progress locally:', progressError); }
      }

      if (data.status === 'completed') {
        const result = restorePrivacyText(String(data.result || lastText), privacyEntries);
        if (type === 'ocr' && storageScope) updateSavedOcrJob(storageScope, userId, jobId, 'completed');
        else if (hasLocalJobReference()) storage?.removeItem(key);
        clearTaskRecovery(type, userId, recoveryScopeKey);
        if (type === 'counter-brief' && recoveryScopeKey) {
          clearDraftJobPayload(userId, initialDraftFingerprint, jobId);
          clearSavedDraftJobReference(userId, initialDraftFingerprint, jobId);
        }
        return result;
      }
      if (data.status === 'failed') {
        const failure: any = new Error(data.error || 'فشلت المهمة المحفوظة.');
        failure.terminalJobError = true;
        failure.jobId = jobId;
        if (type === 'ocr' && storageScope) updateSavedOcrJob(storageScope, userId, jobId, 'failed', failure.message);
        else clearJobReference();
        if (type === 'counter-brief' && recoveryScopeKey) clearDraftJobPayload(userId, initialDraftFingerprint, jobId);
        throw failure;
      }
    } catch (err: any) {
      if (type === 'ocr' && lifecycle?.signal?.aborted) {
        await cancelIfAborted();
      }
      const statusCode = Number(err?.statusCode);
      if (statusCode === 404 && consecutiveNotFound >= 2 && ['counter-brief', 'deconstruct', 'qualify'].includes(type) &&
          !recoveryAttempted && Object.values(jobPayload).some((value) => typeof value === 'string' && value.trim())) {
        recoveryAttempted = true;
        const restoreResponse = await fetch('/api/gemini/jobs', {
          method: 'POST',
          headers,
          body: JSON.stringify({ taskType: type, payload: { ...jobPayload, _resumePartialText: lastText || readTaskPartial(type, userId, recoveryScopeKey) }, jobId }),
        }).catch(() => null);
        if (restoreResponse?.ok) {
          consecutiveNotFound = 0;
          transientFailures = 0;
          await new Promise((resolve) => setTimeout(resolve, 1000));
          continue;
        }
        const restoreError = await restoreResponse?.json().catch(() => ({}));
        const restoreStatus = Number(restoreResponse?.status || 0);
        if (restoreStatus >= 400 && restoreStatus < 500 && restoreStatus !== 408 && restoreStatus !== 429) {
          const failure: any = new Error(restoreError?.error || 'تعذر استعادة مهمة الصياغة بنفس معرّفها وبياناتها المحفوظة.');
          failure.statusCode = restoreStatus;
          failure.savedJobPending = true;
          throw failure;
        }
        consecutiveNotFound = 0;
        transientFailures = 0;
        await new Promise((resolve) => setTimeout(resolve, 3000));
        continue;
      }
      const permanentClientError = statusCode >= 400 && statusCode < 500 && statusCode !== 408 && statusCode !== 425 && statusCode !== 429 && statusCode !== 404;
      if (err?.terminalJobError || permanentClientError || (statusCode === 404 && consecutiveNotFound >= 6)) {
        if (statusCode === 404) {
          err.message = 'لم يتم العثور على المهمة مؤقتًا في سجل الخادم بعد عدة محاولات. احتفظنا بمعرّفها والجزء المحفوظ؛ لم نبدأ توليدًا جديدًا ولم نحذف مرجع الاستعادة. أعد فتح التطبيق للمحاولة مرة أخرى.';
          err.savedJobPending = true;
        }
        throw err;
      }
      transientFailures++;
      if (transientFailures >= 8) {
        // A temporary mobile-network outage is not a failed generation.
        // Keep polling the same durable job; never discard its ID or restart Gemini.
        transientFailures = 0;
        await new Promise((resolve) => setTimeout(resolve, 5000));
        continue;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  const failure: any = new Error('المهمة ما زالت قيد المعالجة. ارجع لاحقًا لاستعادة النتيجة المحفوظة دون بدء توليد جديد.');
  failure.savedJobPending = true;
  throw failure;
}

export async function resumeDraftCounterBrief(
  jobId: string,
  onChunk?: (text: string) => void,
  userId?: string,
  fallbackPayload?: Record<string, any>,
  onStage?: (stage: 'drafting' | 'reviewing' | 'completed' | 'failed') => void,
  expectedCaseFingerprint = '',
): Promise<string> {
  const reference = getSavedDraftJobReference(userId, expectedCaseFingerprint);
  if (!reference || reference.jobId !== jobId) throw new Error('تم منع استعادة مهمة صياغة لا تخص القضية المفتوحة حالياً.');
  let payload = readDraftJobPayload(userId, expectedCaseFingerprint, jobId) || fallbackPayload || {};
  if (payload._draftCaseFingerprint !== expectedCaseFingerprint) throw new Error('بيانات استعادة الصياغة لا تخص ملف القضية الحالي. لم نبدأ توليداً جديداً.');
  if (typeof payload.facts === 'string' && payload.facts.trim() && !payload.effectiveWorkType) {
    payload = { ...payload, effectiveWorkType: String(payload.customJudicialWorkType || payload.judicialWorkType || payload.briefType || payload.caseContext?.selectedDocumentType || '').trim() };
  }
  const partial = readTaskPartial('counter-brief', userId, `${expectedCaseFingerprint}_${jobId}`);
  if (partial && !payload._resumePartialText) payload = { ...payload, _resumePartialText: partial };
  if (typeof payload.facts === 'string' && payload.facts.trim()) saveDraftJobPayload(userId, expectedCaseFingerprint, jobId, payload);
  return requestSavedJob('counter-brief', payload, onChunk, userId, jobId, undefined, undefined, undefined, { onStage });
}


export async function resumeSavedAiTask(type: 'deconstruct' | 'reply' | 'qualify', jobId: string, onChunk?: (text: string) => void, userId?: string, onStage?: (stage: 'drafting' | 'reviewing' | 'completed' | 'failed') => void): Promise<string> {
  const payload = readTaskPayload(type, userId) || {};
  const partial = readTaskPartial(type, userId);
  if (partial) payload._resumePartialText = partial;
  return requestSavedJob(type, payload, onChunk, userId, jobId, undefined, undefined, undefined, { onStage });
}

export async function runSavedPdfOcrTask(
  file: File,
  storageScope: string,
  userId?: string,
  requestedJobId?: string,
  lifecycle?: SavedOcrTaskLifecycle,
): Promise<{ text: string; jobId: string }> {
  const jobId = requestedJobId || makeJobId();
  if (lifecycle?.signal?.aborted) throw Object.assign(new Error('تم إلغاء معالجة الملف.'), { name: 'AbortError' });
  const sessionHeaders = getRequestHeaders();
  const sessionToken = sessionHeaders.Authorization || sessionHeaders.authorization || '';
  const pathname = `ocr/${jobId}/${file.name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-120)}`;
  const blob = await upload(pathname, file, { access: 'private', handleUploadUrl: '/api/blob-upload', headers: sessionToken ? { Authorization: sessionToken } : {}, contentType: file.type || 'application/pdf', multipart: true, clientPayload: JSON.stringify({ fileName: file.name, fileSize: file.size }), abortSignal: lifecycle?.signal });
  const text = await requestSavedJob(
    'ocr',
    { storagePath: String(blob.pathname), mimeType: file.type || 'application/pdf', fileName: file.name, recoveryScope: sanitizeStoragePart(storageScope) },
    undefined,
    userId,
    undefined,
    storageScope,
    { fileName: file.name, mimeType: file.type || 'application/pdf' },
    jobId,
    lifecycle,
  );
  return { text, jobId };
}

export async function runSavedOcrTask(
  base64Data: string,
  mimeType: string,
  fileName: string,
  storageScope: string,
  userId?: string,
  requestedJobId?: string,
  lifecycle?: SavedOcrTaskLifecycle,
  extraPayload: Record<string, unknown> = {},
): Promise<{ text: string; jobId: string }> {
  const jobId = requestedJobId || makeJobId();
  const text = await requestSavedJob(
    'ocr',
    { base64Data, mimeType, fileName, recoveryScope: sanitizeStoragePart(storageScope), ...extraPayload },
    undefined,
    userId,
    undefined,
    storageScope,
    { fileName, mimeType },
    jobId,
    lifecycle,
  );
  return { text, jobId };
}

export async function runSavedOcrBatchTask(
  images: Array<{ pageNumber: number; base64Data: string; mimeType: string }>,
  pageTexts: Array<{ pageNumber: number; text: string }>,
  fileName: string,
  storageScope: string,
  userId?: string,
  requestedJobId?: string,
  lifecycle?: SavedOcrTaskLifecycle,
  extraPayload: Record<string, unknown> = {},
): Promise<{ text: string; jobId: string }> {
  const jobId = requestedJobId || makeJobId();
  const text = await requestSavedJob(
    'ocr',
    { images: JSON.stringify(images), pageTexts: JSON.stringify(pageTexts), mimeType: 'application/pdf', fileName, recoveryScope: sanitizeStoragePart(storageScope), ...extraPayload },
    undefined, userId, undefined, storageScope, { fileName, mimeType: 'application/pdf' }, jobId, lifecycle,
  );
  return { text, jobId };
}

export async function resumeSavedOcrTask(
  jobId: string,
  storageScope: string,
  userId?: string,
  lifecycle?: SavedOcrTaskLifecycle,
): Promise<string> {
  return requestSavedJob('ocr', {}, undefined, userId, jobId, storageScope, undefined, undefined, lifecycle);
}

async function postWithSilentRetry( url: string, payload: any, maxRetries = 5, onChunk?: (text: string) => void ): Promise<any> {
  let lastError: any = null;

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    let streamStarted = false;
    try {
      // Use the stable JSON response path for legal generation. The current mobile
      // WebView intermittently drops long-lived SSE/NDJSON streams and reports
      // a generic network error even when the server-side handler is healthy.
      // Existing handlers support ordinary JSON requests as well.
      const requestPayload = payload;
      const response = await fetch(url, {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify(requestPayload),
      });

      if (response.ok && onChunk && response.body) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        const isSse = (response.headers.get('content-type') || '').toLowerCase().includes('text/event-stream');
        let buffer = '';
        let fullText = '';

        const processEvent = (raw: string) => {
          const lines = raw.split(/\r?\n/);
          const payload = isSse
            ? lines.filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n').trim()
            : raw.trim();
          if (!payload) return;

          let event: any;
          try {
            event = JSON.parse(payload);
          } catch {
            return;
          }

          if (event.type === 'chunk' && typeof event.text === 'string') {
            streamStarted = true;
            fullText += event.text;
            onChunk(event.text);
          } else if (event.type === 'error') {
            throw new Error(event.error || 'فشلت الاستجابة المتدفقة.');
          }
        };

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const separator = isSse ? /\r?\n\r?\n/ : /\r?\n/;
          const parts = buffer.split(separator);
          buffer = parts.pop() || '';
          for (const part of parts) processEvent(part);
        }

        buffer += decoder.decode();
        if (buffer.trim()) processEvent(buffer);

        return { result: fullText };
      }

      if (response.ok) {
        const data = await response.json();
        if (onChunk && typeof data?.result === 'string' && data.result) {
          // Preserve the existing UI callback contract; deliver the completed
          // result once instead of progressive chunks.
          onChunk(data.result);
        }
        return data;
      }

      if (response.status === 425 || response.status === 429 || response.status >= 500) {
        if (attempt < maxRetries - 1) {
          await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
          continue;
        }
      }

      const errorData = await response.json().catch(() => ({}));
      const responseError: any = new Error(errorData.error || `خطأ استجابة (${response.status})`);
      responseError.status = response.status;
      responseError.statusCode = response.status;
      throw responseError;
    } catch (err: any) {
      lastError = err;

      // Never restart an already visible stream, otherwise the user could see
      // duplicated legal text. Do not retry permanent HTTP/client errors such
      // as invalid input, missing session, or access denial.
      if (streamStarted) throw err;
      const status = Number(err?.status || err?.statusCode);
      if (status >= 400 && status < 500 && status !== 408 && status !== 429) {
        throw err;
      }

      // Retry transport failures and transient server/rate-limit responses only.
      if (attempt < maxRetries - 1) {
        await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
        continue;
      }
      if (!status && (err instanceof TypeError || /network|fetch|timeout|timed out|abort/i.test(String(err?.message || '')))) {
        throw new Error('تعذر الاتصال بالخادم المركزي للذكاء الاصطناعي. تحقق من اتصال الإنترنت ثم حاول مرة أخرى.');
      }
      throw err;
    }
  }

  throw lastError || new Error('فشلت محاولة الاتصال.');
}

const EGYPTIAN_LEGAL_SYSTEM_PROMPT = `أنت «أمين»؛ مساعد قانوني مصري شديد الدقة. اقرأ كامل المعلومات المقدمة قبل الإجابة، وحلل الوقائع والمستندات والتواريخ والطلبات والدفوع والتناقضات ونقاط القوة والضعف والثغرات الظاهرة والخفية. لا تخترع واقعة أو مستنداً أو مادة أو حكماً أو رقم طعن. ميّز بين الثابت والاستنتاج والرأي وما يحتاج تحققاً، واعرض البدائل القانونية عند وجودها. نفّذ مراجعة داخلية نهائية قبل الإخراج، وابدأ مباشرة دون تحية أو مقدمة عامة.`;

async function callDirectGeminiApi(_prompt: string, _systemInstruction = EGYPTIAN_LEGAL_SYSTEM_PROMPT): Promise<string> {
  throw new Error('تعذر الاتصال بالخادم المركزي للذكاء الاصطناعي.');
}

export async function deconstructBrief( params: { taskMode?: 'deconstruct' | 'reply'; opponentBriefText: string; courtType?: string; caseNature?: string; judicialWorkType?: string; sourceDocumentType?: string; mandatoryRequests?: string; ourPosition?: string; additionalFacts?: string; caseContext?: LegalCaseContext; userId?: string; vaultModelId?: string; vaultUseMode?: 'exact' | 'structure' | 'style'; }, onChunk?: (text: string) => void, onStage?: (stage: 'drafting' | 'reviewing' | 'completed' | 'failed') => void ): Promise<string> {
  await throttleRequests();
  const payload = {
    taskMode: params.taskMode || 'deconstruct',
    ...(params.taskMode === 'reply' ? { _routeTaskType: 'deconstruct' } : {}),
    opponentBriefText: params.opponentBriefText,
    courtType: params.courtType || '',
    caseNature: params.caseNature || '',
    judicialWorkType: params.judicialWorkType || '',
    sourceDocumentType: params.sourceDocumentType || '',
    mandatoryRequests: params.mandatoryRequests || '',
    ourPosition: params.ourPosition || '',
    additionalFacts: params.additionalFacts || '',
    caseContext: params.caseContext ? JSON.stringify(params.caseContext) : ''
  };

  try {
    const jobType: SavedJobType = params.taskMode === 'reply' ? 'reply' : 'deconstruct';
    const result = await requestSavedJob(jobType, payload, onChunk, params.userId, undefined, undefined, undefined, undefined, { onStage });
    return cleanDirectResponse(result);
  } catch (err: any) {
    throw new Error(err?.message || 'تعذر إتمام العملية عبر الخادم المركزي.');
  }
}

export async function draftCounterBrief(params: { courtType?: string; circuit?: string; briefType?: string; judicialWorkType?: string; customJudicialWorkType?: string; clientRole?: string; clientName?: string; opponentName?: string; caseNumber?: string; sessionDate?: string; facts: string; defenses?: string; requests?: string; customInstructions?: string; caseAnalysisContext?: string; executionMode?: 'deconstruction-transfer' | 'free'; executionReport?: string; sourceDocumentType?: string; mandatoryRequests?: string; caseContext?: LegalCaseContext; userId?: string; }, onChunk?: (text: string) => void, onStage?: (stage: 'drafting' | 'reviewing' | 'completed' | 'failed') => void ): Promise<string> {
  await throttleRequests();
  const effectiveWorkType =
    params.customJudicialWorkType?.trim()
      ? params.customJudicialWorkType.trim()
      : params.judicialWorkType?.trim()
        ? params.judicialWorkType.trim()
        : params.briefType?.trim()
          ? params.briefType.trim()
          : String(params.caseContext?.selectedDocumentType || '').trim();

  // The UI requires the lawyer to confirm the exact vault model and usage mode.
  const selectedVaultModel = params.vaultModelId
    ? getAllLawModels(params.userId).find((model) => model.id === params.vaultModelId && String(model.content || '').trim())
    : null;
  if (!selectedVaultModel) {
    throw new Error('يجب اختيار نموذج من الخزينة وتأكيده قبل بدء الصياغة.');
  }
  const vaultUseMode = params.vaultUseMode || 'structure';
  try {
    const { userId: _userId, caseAnalysisContext: _caseAnalysisContext, ...requestParams } = params;
    const requestPayload = {
      ...requestParams,
      _draftCaseFingerprint: getDraftCaseFingerprint(params),
      caseContext: params.caseContext ? JSON.stringify(params.caseContext) : '',
      effectiveWorkType,
      taskMode: 'drafting',
      vaultModelId: selectedVaultModel?.id || '',
      vaultModelTitle: selectedVaultModel?.title || '',
      vaultModelType: selectedVaultModel.judicialWorkType || selectedVaultModel.category || '',
      vaultModelContent: selectedVaultModel.content,
      vaultUseMode,
      caseAnalysisContext: '',
    };
    const existingPayloadLength = Object.entries(requestPayload).reduce(
      (total, [key, value]) => total + (key !== 'caseAnalysisContext' && ['string', 'number', 'boolean'].includes(typeof value) ? String(value).length : 0),
      0,
    );
    const contextBudget = Math.max(0, Math.min(150000, 1200000 - existingPayloadLength - 1024));
    if (contextBudget && params.caseAnalysisContext?.trim()) {
      requestPayload.caseAnalysisContext = params.caseAnalysisContext.trim().slice(0, contextBudget);
    }
    const result = await requestSavedJob('counter-brief', requestPayload, onChunk, params.userId, undefined, undefined, undefined, undefined, { onStage });
    return cleanDirectResponse(result);
  } catch (err: any) {
    throw new Error(err?.message || 'تعذر إتمام العملية عبر الخادم المركزي.');
  }
}

export async function refineDraftText(
  draftText: string,
  enhancementType: 'moreDecisive' | 'addPrecedents' | 'addProceduralDefenses' | 'auditCheck',
  onChunk?: (text: string) => void,
  userId?: string,
  caseContext?: string,
): Promise<string> {
  await throttleRequests();
  try {
    const requestPayload = {
      draftText,
      enhancementType,
      caseContext: '',
    };
    const existingPayloadLength = Object.entries(requestPayload).reduce(
      (total, [key, value]) => total + (key !== 'caseContext' && ['string', 'number', 'boolean'].includes(typeof value) ? String(value).length : 0),
      0,
    );
    const contextBudget = Math.max(0, Math.min(28000, 230000 - existingPayloadLength - 1024));
    if (contextBudget && caseContext?.trim()) {
      requestPayload.caseContext = caseContext.trim().slice(0, contextBudget);
    }
    const result = await requestSavedJob('refine', requestPayload, onChunk, userId);
    return cleanDirectResponse(result);
  } catch (err: any) {
    throw new Error(err?.message || 'تعذر إتمام العملية عبر الخادم المركزي.');
  }
}


export async function editLegalDocumentWithGemini(params: SmartDocumentEditorRequest, onChunk?: (text: string) => void): Promise<string> {
  await throttleRequests();
  const result = await requestSavedJob('refine', {
    draftText: params.documentText || 'لا يوجد مستند مفتوح؛ أنشئ مستنداً جديداً بالاستناد إلى المستند المرجعي المرفق وفق أمر المحامي.',
    operationMode: 'editor',
    editorCommand: params.command,
    selectedText: params.selectedText || '',
    referenceText: params.referenceText || '',
  }, onChunk, params.userId);
  return cleanDirectResponse(result);
}

export interface LegalFactsAuditResult {
  checked: number;
  found: number;
  missing: Array<{ source: string; kind: 'date' | 'amount' | 'identifier' | 'party'; value: string }>;
  coveragePercent: number;
  notice: string;
}

export async function auditLegalFactsCompleteness(
  sources: Array<{ label: string; text: string }>,
  generatedText: string,
): Promise<LegalFactsAuditResult> {
  const response = await fetch('/api/legal/facts-audit', {
    method: 'POST',
    headers: getRequestHeaders(),
    body: JSON.stringify({ sources, generatedText }),
    cache: 'no-store',
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data?.error || 'تعذرت مراجعة اكتمال الوقائع.');
  return data as LegalFactsAuditResult;
}
