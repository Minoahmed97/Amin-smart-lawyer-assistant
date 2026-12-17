import { getLawyerStyleContext } from '../utils/legalVaultService.ts';
import { persistentStorage } from '../utils/persistentStorage.ts';
import { getSessionToken } from './authService.ts';
import type { DeconstructionExecutionPacket, LegalCaseContext, SmartDocumentEditorRequest } from '../types.ts';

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
  onStage?: (stage: 'drafting' | 'reviewing' | 'completed' | 'failed') => void;
  signal?: AbortSignal;
  enqueueOnly?: boolean;
  deferQueue?: boolean;
}

function sanitizeStoragePart(value: string): string {
  return String(value || 'default').replace(/[^a-zA-Z0-9_-]/g, '_');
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
    defenses: String(input?.draftingMode === 'deconstruction_execution'
      ? input?.defenses ?? ''
      : input?.defenses || context?.defenses || ''),
    requests: String(input?.draftingMode === 'deconstruction_execution'
      ? input?.requests ?? ''
      : input?.requests || context?.requests || ''),
    customInstructions: String(input?.customInstructions || ''),
    ...(input?.draftingMode === 'deconstruction_execution' ? {
      draftingMode: 'deconstruction_execution',
      executionPacket: input?.executionPacket ? JSON.stringify({
        source: input.executionPacket.source,
        requestsMode: input.executionPacket.requestsMode,
        executionPlan: input.executionPacket.executionPlan,
      }) : '',
    } : {}),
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
    localStorage.removeItem(`${key}:workflow:${jobId}`);
    localStorage.removeItem(`${key}:workflow-progress:${jobId}`);
    localStorage.removeItem(`${key}:workflow-attempt:${jobId}`);
  } catch {}
  clearTaskRecovery('ocr', userId, scope);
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
  if (storageScope) return `amin_ai_job_${type}_${sanitizeStoragePart(storageScope)}_${user}`;
  return `amin_ai_job_${type}_${user}`;
}

function draftJobPayloadKey(userId: string | undefined, fingerprint: string, jobId: string): string {
  return `amin_judicial_draft_job_payload_${sanitizeStoragePart(userId || 'default')}_${sanitizeStoragePart(fingerprint)}_${sanitizeStoragePart(jobId)}`;
}
function savedTaskPayloadKey(type: SavedJobType, userId?: string, scope?: string): string {
  const base = `amin_ai_job_payload_${sanitizeStoragePart(type)}_${sanitizeStoragePart(userId || 'default')}`;
  return scope ? `${base}_${sanitizeStoragePart(scope)}` : base;
}
function savedTaskPartialKey(type: SavedJobType, userId?: string, scope?: string): string {
  const base = `amin_ai_job_partial_${sanitizeStoragePart(type)}_${sanitizeStoragePart(userId || 'default')}`;
  return scope ? `${base}_${sanitizeStoragePart(scope)}` : base;
}

function savedTaskStageKey(type: SavedJobType, userId?: string, scope?: string): string {
  const base = `amin_ai_job_stage_${sanitizeStoragePart(type)}_${sanitizeStoragePart(userId || 'default')}`;
  return scope ? `${base}_${sanitizeStoragePart(scope)}` : base;
}
function saveTaskStage(type: SavedJobType, userId: string | undefined, stage: string, scope?: string): void {
  try { localStorage.setItem(savedTaskStageKey(type, userId, scope), stage); } catch {}
}
function readTaskStage(type: SavedJobType, userId?: string, scope?: string): string {
  try { return localStorage.getItem(savedTaskStageKey(type, userId, scope)) || 'drafting'; } catch { return 'drafting'; }
}
async function saveTaskPayload(type: SavedJobType, userId: string | undefined, payload: Record<string, any>, scope?: string): Promise<void> {
  await persistentStorage.setItemAsync(savedTaskPayloadKey(type, userId, scope), JSON.stringify(payload));
}
async function readTaskPayloadAsync(type: SavedJobType, userId?: string, scope?: string): Promise<Record<string, any> | null> {
  try {
    const raw = await persistentStorage.getItemAsync(savedTaskPayloadKey(type, userId, scope), '');
    const value = raw ? JSON.parse(raw) : null;
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch { return readTaskPayload(type, userId, scope); }
}
function readTaskPayload(type: SavedJobType, userId?: string, scope?: string): Record<string, any> | null {
  try {
    const raw = localStorage.getItem(savedTaskPayloadKey(type, userId, scope));
    const value = raw ? JSON.parse(raw) : null;
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch { return null; }
}
async function saveTaskPartial(type: SavedJobType, userId: string | undefined, text: string, scope?: string): Promise<void> {
  if (!text) return;
  await persistentStorage.setItemAsync(savedTaskPartialKey(type, userId, scope), text);
}
async function readTaskPartialAsync(type: SavedJobType, userId?: string, scope?: string): Promise<string> {
  try { return await persistentStorage.getItemAsync(savedTaskPartialKey(type, userId, scope), ''); }
  catch { return readTaskPartial(type, userId, scope); }
}
function readTaskPartial(type: SavedJobType, userId?: string, scope?: string): string {
  try { return localStorage.getItem(savedTaskPartialKey(type, userId, scope)) || ''; } catch { return ''; }
}
function clearTaskRecovery(type: SavedJobType, userId?: string, scope?: string): void {
  try {
    persistentStorage.removeItem(savedTaskPayloadKey(type, userId, scope));
    persistentStorage.removeItem(savedTaskPartialKey(type, userId, scope));
    localStorage.removeItem(savedTaskStageKey(type, userId, scope));
  } catch {}
}
async function readDraftJobPayloadAsync(userId: string | undefined, fingerprint: string, jobId: string): Promise<Record<string, any> | null> {
  try {
    const raw = await persistentStorage.getItemAsync(draftJobPayloadKey(userId, fingerprint, jobId), '');
    const value = raw ? JSON.parse(raw) : null;
    return value && typeof value === 'object' && typeof value.facts === 'string' && value._draftCaseFingerprint === fingerprint ? value : null;
  } catch { return readDraftJobPayload(userId, fingerprint, jobId); }
}
function readDraftJobPayload(userId: string | undefined, fingerprint: string, jobId: string): Record<string, any> | null {
  try {
    const raw = localStorage.getItem(draftJobPayloadKey(userId, fingerprint, jobId));
    const value = raw ? JSON.parse(raw) : null;
    return value && typeof value === 'object' && typeof value.facts === 'string' && value._draftCaseFingerprint === fingerprint ? value : null;
  } catch { return null; }
}
function clearDraftJobPayload(userId: string | undefined, fingerprint: string, jobId: string): void {
  persistentStorage.removeItem(draftJobPayloadKey(userId, fingerprint, jobId));
}

function createOcrAbortError(): Error {
  const error = new Error('تم إلغاء معالجة الملف وحذفه من القائمة.');
  error.name = 'AbortError';
  return error;
}

export async function cancelSavedOcrTask(jobId: string): Promise<void> {
  if (!jobId || typeof localStorage === 'undefined') return;
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (!key?.startsWith('amin_ai_job_ocr_') || localStorage.getItem(key) !== jobId) continue;
    const runKey = `${key}:workflow:${jobId}`;
    const runId = localStorage.getItem(runKey);
    if (runId) {
      const response = await fetch('/api/gemini/workflow/cancel', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({ runId }),
        cache: 'no-store',
      });
      if (!response.ok && response.status !== 404) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data?.error || `تعذر إيقاف مهمة OCR الخلفية (${response.status}).`);
      }
    }
    localStorage.removeItem(runKey);
    localStorage.removeItem(`${key}:workflow-progress:${jobId}`);
    localStorage.removeItem(`${key}:workflow-attempt:${jobId}`);
    return;
  }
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
  const initialDraftFingerprint = type === 'counter-brief' ? String((payload as any)._draftCaseFingerprint || '') : '';
  const recoveryScopeKey = type === 'counter-brief' ? initialDraftFingerprint + '_' + jobId : undefined;
  const taskRecoveryScope = recoveryScopeKey || (type !== 'counter-brief' ? storageScope : undefined);
  let jobPayload: T = payload;
  const hasProvidedPayload = Object.values(jobPayload).some((value) => value !== undefined && value !== null && String(value).length > 0);
  const savedPayload = type === 'counter-brief' && recoveryScopeKey
    ? (await readTaskPayloadAsync(type, userId, taskRecoveryScope) || await readDraftJobPayloadAsync(userId, initialDraftFingerprint, jobId))
    : await readTaskPayloadAsync(type, userId, taskRecoveryScope);
  if (!hasProvidedPayload && savedPayload) jobPayload = savedPayload as T;
  if (type === 'ocr' && resumeId && !hasProvidedPayload && !savedPayload && !localStorage.getItem(`${key}:workflow:${jobId}`)) {
    const rebuildError: any = new Error('مصدر OCR الأصلي محفوظ محلياً؛ أعد تجهيز الملف من مخزن الجهاز لاستكمال المهمة.');
    rebuildError.statusCode = 404;
    rebuildError.nonResumable = true;
    throw rebuildError;
  }
  if (type === 'ocr' && jobPayload.storagePath && !jobPayload.base64Data && !jobPayload.images) {
    const legacyError: any = new Error('هذه مهمة OCR قديمة كانت تعتمد على ملف مرفوع للخادم. أعد معالجة الملف الأصلي المحفوظ على الجهاز لإتمامها محلياً.');
    legacyError.statusCode = 404;
    legacyError.nonResumable = true;
    throw legacyError;
  }
  if (Object.values(jobPayload).some((value) => value !== undefined && value !== null && String(value).length > 0)) {
    // Save a durable recovery copy in IndexedDB for every task, including OCR.
    // The original file remains in the separate local file-batch database.
    await saveTaskPayload(type, userId, jobPayload, taskRecoveryScope);
  }
  try { localStorage.setItem(key, jobId); } catch {}
  if (type === 'counter-brief' && recoveryScopeKey) saveDraftJobReference(userId, jobId, initialDraftFingerprint);
  if (type === 'ocr' && storageScope && ocrMetadata && !resumeId) {
    upsertSavedOcrJob(storageScope, userId, {
      jobId, fileName: ocrMetadata.fileName, mimeType: ocrMetadata.mimeType,
      status: 'pending', createdAt: new Date().toISOString(),
    });
  }
  const reportOcrStatus = async (status: 'queued' | 'processing' | 'completed' | 'failed') => {
    try { await lifecycle?.onStatus?.(status); }
    catch (error) { console.warn('Could not persist local OCR status:', error); }
  };
  const clearLocalReference = () => {
    try { if (localStorage.getItem(key) === jobId) localStorage.removeItem(key); } catch {}
    if (type === 'counter-brief' && recoveryScopeKey) {
      clearDraftJobPayload(userId, initialDraftFingerprint, jobId);
      clearSavedDraftJobReference(userId, initialDraftFingerprint, jobId);
    }
    if (type === 'ocr' && storageScope) acknowledgeSavedOcrJob(storageScope, userId, jobId);
    clearTaskRecovery(type, userId, taskRecoveryScope);
  };
  if (lifecycle?.signal?.aborted) throw createOcrAbortError();

  const routeTaskType = String(jobPayload._routeTaskType || type);
  const route = type === 'ocr' ? '/api/ocr' : '/api/gemini/local-task';
  const isOcr = type === 'ocr';
  const partial = (resumeId || forcedJobId)
    ? ((await readTaskPartialAsync(type, userId, taskRecoveryScope)) || String(jobPayload._resumePartialText || ''))
    : String(jobPayload._resumePartialText || '');
  const resumeStage = resumeId ? readTaskStage(type, userId, taskRecoveryScope) : 'drafting';
  const requestPayload: Record<string, any> = {
    ...jobPayload,
    ...(!isOcr ? { taskType: routeTaskType, stream: true, _clientTaskId: jobId } : {}),
    ...(partial ? { _resumePartialText: partial } : {}),
    ...(!isOcr && resumeId ? { _resumeStage: resumeStage } : {}),
  };
  delete requestPayload._routeTaskType;
  await reportOcrStatus('processing');
  lifecycle?.onStage?.('drafting');

  // A resumed request already has a valid local checkpoint. Keep it as the
  // working result so an early disconnect cannot make the saved draft appear empty.
  let fullText = partial;
  // DraftingView keeps its visible document in a separate case-scoped key.
  // Rehydrate it from the task checkpoint whenever a drafting job is resumed.
  if (type === 'counter-brief' && fullText) onChunk?.(fullText);
  try {
    let autoResumeCount = 0;
    let requestCompleted = false;
    while (!requestCompleted) {
      try {
        if (isOcr && requestPayload._useDirectOcr === true) {
          const response = await fetch(route, {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify(requestPayload),
            cache: 'no-store',
            ...(lifecycle?.signal ? { signal: lifecycle.signal } : {}),
          });
          if (!response.ok) {
            const error = await response.json().catch(() => ({}));
            const failure: any = new Error(error?.error || ('تعذر تنفيذ المهمة محلياً (' + response.status + ').'));
            failure.statusCode = response.status;
            failure.status = response.status;
            throw failure;
          }
          const data = await response.json();
          fullText = String(data?.text || data?.result || '').trim();
          if (!fullText) throw new Error('لم تُرجع خدمة OCR نصاً صالحاً.');
          onChunk?.(fullText);
          await saveTaskPartial(type, userId, fullText, taskRecoveryScope);
        } else {
          const workflowRunKey = `${key}:workflow:${jobId}`;
          const workflowAttemptKey = `${key}:workflow-attempt:${jobId}`;
          const workflowProgressKey = `${key}:workflow-progress:${jobId}`;
          const workflowAttempt = Math.max(0, Number(localStorage.getItem(workflowAttemptKey)) || 0);
          let runId = localStorage.getItem(workflowRunKey) || "";
          if (!runId) {
            const startResponse = await fetch('/api/gemini/workflow/start', {
              method: 'POST',
              headers: getRequestHeaders(),
              body: JSON.stringify({
                taskType: routeTaskType,
                payload: requestPayload,
                _clientTaskId: jobId,
                _workflowAttempt: workflowAttempt,
              }),
              cache: 'no-store',
            });
            const startData = await startResponse.json().catch(() => ({}));
            if (!startResponse.ok || !startData?.runId) {
              const startError: any = new Error(startData?.error || `تعذر بدء المهمة الدائمة (${startResponse.status}).`);
              startError.statusCode = startResponse.status;
              startError.status = startResponse.status;
              throw startError;
            }
            runId = String(startData.runId);
            localStorage.setItem(workflowRunKey, runId);
            localStorage.removeItem(workflowProgressKey);
            // If the user removed the file while the start request was in flight,
            // cancel the newly-created background run before polling it.
            if (isOcr && lifecycle?.signal?.aborted) {
              await fetch('/api/gemini/workflow/cancel', {
                method: 'POST', headers: getRequestHeaders(),
                body: JSON.stringify({ runId }), cache: 'no-store',
              }).catch(() => undefined);
              localStorage.removeItem(workflowRunKey);
              throw createOcrAbortError();
            }
          }

          let workflowCompleted = false;
          let progressIndex = Math.max(0, Number(localStorage.getItem(workflowProgressKey)) || 0);
          let progressStreamActive: Promise<void> | null = null;
          let progressStreamClosed = false;

          const acceptProgressLine = (line: string) => {
            if (!line.trim()) return;
            let event: any;
            try { event = JSON.parse(line); } catch { return; }
            progressIndex += 1;
            localStorage.setItem(workflowProgressKey, String(progressIndex));
            if (event?.type !== 'checkpoint' || typeof event.text !== 'string') return;
            const nextText = event.text;
            if (nextText.length >= fullText.length && nextText !== fullText) {
              const addition = nextText.startsWith(fullText) ? nextText.slice(fullText.length) : nextText;
              fullText = nextText;
              if (addition) onChunk?.(addition);
              void saveTaskPartial(type, userId, fullText, taskRecoveryScope);
            }
            if (event.stage) saveTaskStage(type, userId, String(event.stage), taskRecoveryScope);
          };

          // The progress stream is deliberately independent from status polling.
          // A mobile/Vercel connection may close while the Workflow keeps running;
          // that must never abort the task or discard its locally saved checkpoint.
          const startProgressStream = () => {
            if (progressStreamActive || progressStreamClosed || lifecycle?.signal?.aborted) return;
            progressStreamActive = (async () => {
              try {
                const progressResponse = await fetch(
                  `/api/gemini/workflow/progress?runId=${encodeURIComponent(runId)}&startIndex=${progressIndex}`,
                  { method: 'GET', headers: getRequestHeaders(), cache: 'no-store', ...(lifecycle?.signal ? { signal: lifecycle.signal } : {}) },
                );
                if (!progressResponse.ok || !progressResponse.body) {
                  const progressErrorData = await progressResponse.json().catch(() => ({}));
                  throw new Error(progressErrorData?.error || `تعذر استلام تقدم المهمة (${progressResponse.status}).`);
                }
                const reader = progressResponse.body.getReader();
                const decoder = new TextDecoder();
                let buffer = '';
                try {
                  while (true) {
                    const item = await reader.read();
                    if (item.done) {
                      progressStreamClosed = true;
                      break;
                    }
                    buffer += decoder.decode(item.value, { stream: true });
                    const lines = buffer.split(/\\r?\\n/);
                    buffer = lines.pop() || '';
                    for (const line of lines) acceptProgressLine(line);
                  }
                  buffer += decoder.decode();
                  if (buffer.trim()) acceptProgressLine(buffer);
                } finally {
                  reader.releaseLock();
                }
              } catch (progressError: any) {
                if (!lifecycle?.signal?.aborted) {
                  console.warn('[AI] Workflow progress connection interrupted; status polling will continue and the stream will reconnect.', progressError);
                }
              } finally {
                progressStreamActive = null;
              }
            })();
          };

          while (!workflowCompleted) {
            startProgressStream();
            const statusResponse = await fetch('/api/gemini/workflow/status', {
              method: 'POST',
              headers: getRequestHeaders(),
              body: JSON.stringify({ runId }),
              cache: 'no-store',
            });
            const statusData = await statusResponse.json().catch(() => ({}));
            if (!statusResponse.ok) {
              const statusError: any = new Error(statusData?.error || `تعذر استعادة حالة المهمة (${statusResponse.status}).`);
              statusError.statusCode = statusResponse.status;
              statusError.status = statusResponse.status;
              throw statusError;
            }

            if (statusData.status === 'completed') {
              if (progressStreamActive) await progressStreamActive;
              const completed = statusData.result;
              if (!completed?.ok || typeof completed.result !== 'string' || !completed.result.trim()) {
                const terminalPartial = String(completed?.partial || fullText || '');
                // A Workflow can finish with an error after Gemini has already
                // produced useful text. Deliver that text to the drafting UI
                // before retrying or surfacing the terminal error.
                if (terminalPartial) {
                  const addition = terminalPartial.startsWith(fullText) ? terminalPartial.slice(fullText.length) : terminalPartial;
                  fullText = terminalPartial;
                  // Send a full snapshot for drafting so the view can recover
                  // even when every progress-stream connection was interrupted.
                  if (type === 'counter-brief') onChunk?.(terminalPartial);
                  else if (addition) onChunk?.(addition);
                }
                if (fullText) await saveTaskPartial(type, userId, fullText, taskRecoveryScope);
                if (completed?.stage) saveTaskStage(type, userId, String(completed.stage), taskRecoveryScope);
                const nextAttempt = workflowAttempt + 1;
                localStorage.setItem(workflowAttemptKey, String(nextAttempt));
                localStorage.removeItem(workflowRunKey);
                localStorage.removeItem(workflowProgressKey);
                const workflowError: any = new Error(String(completed?.error || 'انتهت المهمة دون نتيجة مكتملة.'));
                if (isOcr && !hasProvidedPayload && !savedPayload) workflowError.statusCode = 404;
                workflowError.workflowTerminalFailure = true;
                throw workflowError;
              }
              const textBeforeFinal = fullText;
              fullText = completed.result;
              if (fullText.startsWith(textBeforeFinal)) {
                const finalAddition = fullText.slice(textBeforeFinal.length);
                if (finalAddition) onChunk?.(finalAddition);
              } else if (fullText !== textBeforeFinal) {
                onChunk?.(fullText);
              }
              await saveTaskPartial(type, userId, fullText, taskRecoveryScope);
              localStorage.removeItem(workflowRunKey);
              localStorage.removeItem(workflowProgressKey);
              localStorage.removeItem(workflowAttemptKey);
              workflowCompleted = true;
              continue;
            }

            if (statusData.status === 'failed' || statusData.status === 'cancelled') {
              if (progressStreamActive) await progressStreamActive;
              localStorage.setItem(workflowAttemptKey, String(workflowAttempt + 1));
              localStorage.removeItem(workflowRunKey);
              localStorage.removeItem(workflowProgressKey);
              const workflowError: any = new Error(String(statusData.error || 'تعذر إكمال المهمة الدائمة على الخادم.'));
              if (isOcr && !hasProvidedPayload && !savedPayload) workflowError.statusCode = 404;
              workflowError.workflowTerminalFailure = true;
              throw workflowError;
            }

            await new Promise((resolve) => setTimeout(resolve, 900));
          }
        }
        requestCompleted = true;
      } catch (attemptError: any) {
        const attemptMessage = String(attemptError?.message || attemptError || '');
        const attemptStatus = Number(attemptError?.statusCode || attemptError?.status);
        const missingWorkflowRun = attemptStatus === 404 && /لم يتم العثور على المهمة/.test(attemptMessage);
        if (missingWorkflowRun) {
          localStorage.removeItem(`${key}:workflow:${jobId}`);
          localStorage.removeItem(`${key}:workflow-progress:${jobId}`);
          const previousAttempt = Math.max(0, Number(localStorage.getItem(`${key}:workflow-attempt:${jobId}`)) || 0);
          localStorage.setItem(`${key}:workflow-attempt:${jobId}`, String(previousAttempt + 1));
        }
        const resumableFailure = missingWorkflowRun || attemptError instanceof TypeError ||
          attemptStatus === 502 || attemptStatus === 503 || attemptStatus === 504 ||
          /failed to fetch|networkerror|network error|load failed|fetch failed|connection reset|socket hang up|econnreset|انقطع اتصال المهمة|انتهت المهلة المتاحة للتوليد|انتهى الوقت المتاح|انتهت مهلة المراجعة الآمنة|لم يتبق وقت آمن كافٍ لمراجعة|لم تكتمل مراجعة الجزء|لم تكتمل الإجابة|this operation was aborted|operation was aborted|high demand|service unavailable|temporarily unavailable/i.test(attemptMessage);
        // All browser-owned legal tasks use the same checkpoint recovery policy.
        // Deconstruction already demonstrated that saved inputs/checkpoints survive
        // transport interruptions; drafting must receive the identical retry path.
        // Retry only transient transport/provider failures, never auth/client errors
        // (401/403 and other permanent 4xx responses are excluded above).
        const resumableTask = ['counter-brief', 'deconstruct', 'reply', 'qualify', 'refine', 'ocr'].includes(type);
        const canResume = resumableTask && (!isOcr || hasProvidedPayload || Boolean(savedPayload)) &&
          resumableFailure && autoResumeCount < (isOcr ? 12 : 2) && !lifecycle?.signal?.aborted;
        if (!canResume) throw attemptError;

        autoResumeCount += 1;
        if (fullText.trim()) {
          requestPayload._resumePartialText = fullText;
          requestPayload._resumeStage = readTaskStage(type, userId, taskRecoveryScope) || 'drafting';
        } else {
          delete requestPayload._resumePartialText;
          requestPayload._resumeStage = 'drafting';
        }
        await new Promise((resolve) => setTimeout(resolve, 700 * autoResumeCount));
        console.warn('[AI task] automatically resuming saved drafting checkpoint', {
          attempt: autoResumeCount,
          partialCharacters: fullText.length,
          stage: requestPayload._resumeStage,
          status: attemptStatus || 'network',
        });
      }
    }
    clearLocalReference();
    lifecycle?.onStage?.('completed');
    if (isOcr) await reportOcrStatus('completed');
    return fullText;
  } catch (error: any) {
    if (isOcr) await reportOcrStatus('failed');
    if (lifecycle?.signal?.aborted) throw createOcrAbortError();
    let checkpointSaved = true;
    if (fullText) {
      try { await saveTaskPartial(type, userId, fullText, taskRecoveryScope); }
      catch (storageError) { checkpointSaved = false; error = storageError; }
    }
    if (type === 'ocr' && storageScope) updateSavedOcrJob(storageScope, userId, jobId, 'failed', String(error?.message || 'فشل OCR'));
    if (error?.statusCode === 401 || error?.statusCode === 403) throw error;
    const networkFailure = error instanceof TypeError || /failed to fetch|networkerror|network error|load failed|fetch failed|connection reset|socket hang up|econnreset|this operation was aborted|operation was aborted|aborted|تعذر استمرار الاتصال|انقطع الاتصال|انقطاع الاتصال|تعذر استمرار الاتصال بالخادم/i.test(String(error?.message || error || ''));
    const wrapped: any = networkFailure
      ? new Error(fullText
        ? 'انقطع الاتصال بالخادم أثناء التنفيذ. تم حفظ الجزء المنجز محلياً ويمكن استكمال المهمة دون فقده.'
        : 'تعذر استمرار الاتصال بالخادم أثناء تنفيذ المهمة. لم تُحذف المدخلات المحفوظة محلياً؛ أعد المحاولة بعد استقرار الاتصال.')
      : (error instanceof Error ? error : new Error(String(error || 'تعذر إكمال المهمة.')));
    if (networkFailure) wrapped.cause = error;
    wrapped.jobId = jobId;
    wrapped.savedJobPending = checkpointSaved && error?.nonResumable !== true;
    throw wrapped;
  }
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
  let payload = await readTaskPayloadAsync('counter-brief', userId, `${expectedCaseFingerprint}_${jobId}`)
    || await readDraftJobPayloadAsync(userId, expectedCaseFingerprint, jobId)
    || fallbackPayload || {};
  if (payload._draftCaseFingerprint !== expectedCaseFingerprint) throw new Error('بيانات استعادة الصياغة لا تخص ملف القضية الحالي. لم نبدأ توليداً جديداً.');
  if (typeof payload.facts === 'string' && payload.facts.trim() && !payload.effectiveWorkType) {
    payload = { ...payload, effectiveWorkType: String(payload.customJudicialWorkType || payload.judicialWorkType || payload.briefType || payload.caseContext?.selectedDocumentType || '').trim() };
  }
  const partial = await readTaskPartialAsync('counter-brief', userId, `${expectedCaseFingerprint}_${jobId}`);
  if (partial && !payload._resumePartialText) payload = { ...payload, _resumePartialText: partial };
  return requestSavedJob('counter-brief', payload, onChunk, userId, jobId, undefined, undefined, undefined, { onStage });
}


export function getSavedAiTaskJobKey(type: 'deconstruct' | 'reply' | 'qualify', userId?: string, storageScope?: string): string {
  return jobStorageKey(type, userId, storageScope);
}

export async function resumeSavedAiTask(type: 'deconstruct' | 'reply' | 'qualify', jobId: string, onChunk?: (text: string) => void, userId?: string, onStage?: (stage: 'drafting' | 'reviewing' | 'completed' | 'failed') => void, storageScope?: string): Promise<string> {
  const payload = await readTaskPayloadAsync(type, userId, storageScope) || {};
  const partial = await readTaskPartialAsync(type, userId, storageScope);
  if (partial) payload._resumePartialText = partial;
  return requestSavedJob(type, payload, onChunk, userId, jobId, storageScope, undefined, undefined, { onStage });
}

export async function runSavedPdfOcrTask(
  file: File,
  storageScope: string,
  userId?: string,
  requestedJobId?: string,
  lifecycle?: SavedOcrTaskLifecycle,
): Promise<{ text: string; jobId: string }> {
  if (file.size > 20 * 1024 * 1024) {
    throw new Error('حجم الملف يتجاوز حد المعالجة المحلية الآمنة (20 ميجابايت). قسّم الملف إلى أجزاء أصغر ثم أعد المحاولة.');
  }
  const jobId = requestedJobId || makeJobId();
  if (lifecycle?.signal?.aborted) throw Object.assign(new Error('تم إلغاء معالجة الملف.'), { name: 'AbortError' });
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length)));
  }
  const base64Data = btoa(binary);
  const text = await requestSavedJob(
    'ocr',
    { base64Data, mimeType: file.type || 'application/pdf', fileName: file.name, recoveryScope: sanitizeStoragePart(storageScope) },
    undefined, userId, undefined, storageScope,
    { fileName: file.name, mimeType: file.type || 'application/pdf' }, jobId, lifecycle,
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
): Promise<{ text: string; jobId: string }> {
  const jobId = requestedJobId || makeJobId();
  const text = await requestSavedJob(
    'ocr',
    { images: JSON.stringify(images), pageTexts: JSON.stringify(pageTexts), mimeType: 'application/pdf', fileName, recoveryScope: sanitizeStoragePart(storageScope) },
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

      // A 429 may mean the project's daily Gemini quota is exhausted.
      // Immediate retries cannot replenish that quota and only waste requests.
      const errorData = await response.json().catch(() => ({}));
      if (response.status === 429) {
        const responseError: any = new Error('توقفت المراجعة مؤقتاً لأن حصة Gemini المتاحة انتهت أو تم تجاوز حد الطلبات. تم الاحتفاظ بالمستند؛ أعد تشغيل «تدقيق شامل» لاحقاً بعد تجدد الحصة أو ضبط خطة الاستخدام.');
        responseError.status = 429;
        responseError.statusCode = 429;
        responseError.quotaExceeded = true;
        throw responseError;
      }
      if (response.status === 425 || response.status >= 500) {
        if (attempt < maxRetries - 1) {
          await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
          continue;
        }
      }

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
      if (status === 429 || err?.quotaExceeded === true) {
        throw err;
      }
      if (status >= 400 && status < 500 && status !== 408) {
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

export async function deconstructBrief( params: { taskMode?: 'deconstruct' | 'reply'; opponentBriefText: string; courtType?: string; caseNature?: string; judicialWorkType?: string; ourPosition?: string; additionalFacts?: string; requests?: string; caseContext?: LegalCaseContext; userId?: string; storageScope?: string; }, onChunk?: (text: string) => void, onStage?: (stage: 'drafting' | 'reviewing' | 'completed' | 'failed') => void ): Promise<string> {
  await throttleRequests();
  const payload = {
    taskMode: params.taskMode || 'deconstruct',
    ...(params.taskMode === 'reply' ? { _routeTaskType: 'deconstruct' } : {}),
    opponentBriefText: params.opponentBriefText,
    courtType: params.courtType || '',
    caseNature: params.caseNature || '',
    judicialWorkType: params.judicialWorkType || '',
    ourPosition: params.ourPosition || '',
    additionalFacts: params.additionalFacts || '',
    requests: params.requests || '',
    caseContext: params.caseContext ? JSON.stringify(params.caseContext) : '',
    vaultContext: '',
  };

  try {
    const jobType: SavedJobType = params.taskMode === 'reply' ? 'reply' : 'deconstruct';
    const result = await requestSavedJob(jobType, payload, onChunk, params.userId, undefined, params.storageScope, undefined, undefined, { onStage });
    return cleanDirectResponse(result);
  } catch (err: any) {
    throw new Error(err?.message || 'تعذر إتمام العملية عبر الخادم المركزي.');
  }
}

export async function draftCounterBrief(params: { courtType?: string; circuit?: string; briefType?: string; judicialWorkType?: string; customJudicialWorkType?: string; clientRole?: string; clientName?: string; opponentName?: string; caseNumber?: string; sessionDate?: string; facts: string; defenses?: string; requests?: string; customInstructions?: string; caseAnalysisContext?: string; draftingMode?: 'free' | 'deconstruction_execution'; executionPacket?: DeconstructionExecutionPacket; caseContext?: LegalCaseContext; userId?: string; }, onChunk?: (text: string) => void, onStage?: (stage: 'drafting' | 'reviewing' | 'completed' | 'failed') => void ): Promise<string> {
  await throttleRequests();
  const effectiveWorkType =
    params.customJudicialWorkType?.trim()
      ? params.customJudicialWorkType.trim()
      : params.judicialWorkType?.trim()
        ? params.judicialWorkType.trim()
        : params.briefType?.trim()
          ? params.briefType.trim()
          : String((params.draftingMode === 'deconstruction_execution' ? params.executionPacket?.documentType : '') || params.caseContext?.selectedDocumentType || '').trim();

  const isDeconstructionExecution = params.draftingMode === 'deconstruction_execution';
  const lawyerVaultContext = getLawyerStyleContext({
    courtType: params.courtType,
    briefType: params.briefType,
    judicialWorkType: effectiveWorkType,
    factsOrSubject: params.facts,
  }, params.userId);
  try {
    const { userId: _userId, caseAnalysisContext: _caseAnalysisContext, ...requestParams } = params;
    const requestPayload = {
      ...requestParams,
      _draftCaseFingerprint: getDraftCaseFingerprint(params),
      facts: isDeconstructionExecution ? String(params.executionPacket?.facts || params.facts || '') : params.facts,
      defenses: isDeconstructionExecution ? '' : params.defenses || '',
      requests: isDeconstructionExecution ? '' : params.requests || '',
      customInstructions: isDeconstructionExecution ? '' : params.customInstructions || '',
      caseContext: isDeconstructionExecution ? '' : params.caseContext ? JSON.stringify(params.caseContext) : '',
      effectiveWorkType,
      taskMode: 'drafting',
      draftingMode: isDeconstructionExecution ? 'deconstruction_execution' : 'free',
      executionPacket: isDeconstructionExecution ? params.executionPacket : undefined,
      vaultContext: lawyerVaultContext,
      caseAnalysisContext: '',
    };
    const existingPayloadLength = Object.entries(requestPayload).reduce(
      (total, [key, value]) => total + (key !== 'caseAnalysisContext' && ['string', 'number', 'boolean'].includes(typeof value) ? String(value).length : 0),
      0,
    );
    const contextBudget = Math.max(0, Math.min(150000, 1200000 - existingPayloadLength - 1024));
    if (!isDeconstructionExecution && contextBudget && params.caseAnalysisContext?.trim()) {
      requestPayload.caseAnalysisContext = params.caseAnalysisContext.trim().slice(0, contextBudget);
    }
    const result = await requestSavedJob('counter-brief', requestPayload, onChunk, params.userId, undefined, undefined, undefined, undefined, { onStage });
    return cleanDirectResponse(result);
  } catch (err: any) {
    throw new Error(err?.message || 'تعذر إتمام العملية عبر الخادم المركزي.');
  }
}

export async function qualifyLegalCase( disputeDetails: string, clientGoals?: string, onChunk?: (text: string) => void, userId?: string ): Promise<string> {
  await throttleRequests();

  try {
    // Legal qualification is an independent legal analysis; do not load or send
    // the lawyer's vault context for this task. Other drafting tasks still use it.
    const result = await requestSavedJob('qualify', {
      disputeDetails,
      clientGoals: clientGoals || '',
    }, onChunk, userId);
    return cleanDirectResponse(result);
  } catch (err: any) {
    throw new Error(err?.message || 'تعذر إتمام العملية عبر الخادم المركزي.');
  }
}

export async function refineDraftText( draftText: string, enhancementType: 'moreDecisive' | 'addPrecedents' | 'addProceduralDefenses' | 'auditCheck', onChunk?: (text: string) => void, userId?: string, caseContext?: string ): Promise<string> {
  await throttleRequests();
  const lawyerVaultContext = getLawyerStyleContext({
    factsOrSubject: draftText,
  }, userId);

  try {
    const requestPayload = {
      draftText,
      enhancementType,
      vaultContext: lawyerVaultContext,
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
