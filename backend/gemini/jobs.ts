import { waitUntil } from '@vercel/functions';
import { send } from '@vercel/queue';
import crypto from 'node:crypto';
import webpush from 'web-push';
import { createSession, requireActiveSession, requireSession } from '../auth.ts';
import counterBriefHandler from './counter-brief.ts';
import deconstructHandler from './deconstruct.ts';
import qualifyHandler from './qualify.ts';
import refineHandler from './refine.ts';
import chatHandler from './chat.ts';
import { reviewLegalDocument } from './legal-statute-verifier.ts';
import ocrHandler from '../ocr.ts';
import { validateBase64Payload, limitBodyString } from '../security.ts';
import { neonJobStore } from '../neonJobStore.ts';
import { get, del } from '@vercel/blob';
import { getNeonSql } from '../neon.ts';
import { GEMINI_MODELS } from '../keyRotation.ts';

const TASK_HANDLERS: Record<string, (req: any, res: any) => any> = {
  'counter-brief': counterBriefHandler,
  deconstruct: deconstructHandler,
  qualify: qualifyHandler,
  refine: refineHandler,
  'legal-chat': chatHandler,
  ocr: ocrHandler,
};

const JOB_TABLE = 'app_ai_generation_jobs';
const PUSH_TABLE = 'app_push_subscriptions';
const MAX_OCR_FILE_BYTES = 50 * 1024 * 1024;
const MAX_OCR_BATCH_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_FACTS = 900_000;
const MAX_CONTEXT = 300_000;
const JOB_STALE_TIMEOUT_MS = 5 * 60 * 1000 + 20 * 1000;
const USER_CANCELLED_OCR_MESSAGE = 'ألغى المستخدم معالجة الملف.';

function safeDiagnosticMessage(value: unknown) {
  return String(value || 'unknown')
    .replace(/(?:AIza|AQ\.)[0-9A-Za-z_.-]{20,}/g, '[REDACTED_API_KEY]')
    .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [REDACTED]')
    .replace(/\b(api[_-]?key|authorization|access[_-]?token|refresh[_-]?token|secret)\b\s*[:=]\s*["']?[^"'\s,;]+/gi, '$1=[REDACTED]')
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[REDACTED_URL]')
    .replace(/(["'`])[^\r\n]{80,}?\1/g, '$1[REDACTED_TEXT]$1')
    .replace(/[\r\n\t]+/g, ' ')
    .slice(0, 400);
}

async function downloadOcrObjectAsBase64(objectPath: string): Promise<string> { const blob=await get(objectPath,{access:'private'}); if(!blob) throw new Error('تعذر استرجاع ملف OCR من Vercel Blob.'); const bytes=Buffer.from(await new Response(blob.stream).arrayBuffer()); if(!bytes.length||bytes.length>MAX_OCR_FILE_BYTES) throw new Error('حجم ملف OCR غير صالح أو يتجاوز 50 ميجابايت.'); return bytes.toString('base64'); }
async function deleteOcrObject(objectPath:string){if(objectPath) await del(objectPath,{access:'private'});}

function configureWebPush() {
  const publicKey = (process.env.VAPID_PUBLIC_KEY || '').trim();
  const privateKey = (process.env.VAPID_PRIVATE_KEY || '').trim();
  const configuredSubject = (process.env.VAPID_SUBJECT || '').trim();
  if (!publicKey || !privateKey || !configuredSubject) return false;
  const subject = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(configuredSubject)
    ? `mailto:${configuredSubject}`
    : configuredSubject;
  if (!/^mailto:[^\s@]+@[^\s@]+\.[^\s@]+$/.test(subject) && !/^https:\/\//i.test(subject)) return false;
  try {
    webpush.setVapidDetails(subject, publicKey, privateKey);
    return true;
  } catch (error: any) {
    console.warn('Completion push notification setup failed:', safeDiagnosticMessage(error?.message || error));
    return false;
  }
}

async function savePushSubscription(userId: string, subscription: any) {
  const endpoint = String(subscription?.endpoint || '').trim();
  const p256dh = String(subscription?.keys?.p256dh || '').trim();
  const auth = String(subscription?.keys?.auth || '').trim();
  if (!/^https:\/\//i.test(endpoint) || !p256dh || !auth || endpoint.length > 3000) {
    const error: any = new Error('بيانات الاشتراك في الإشعارات غير صالحة.');
    error.statusCode = 400;
    throw error;
  }
  const response = await neonJobStore(`${PUSH_TABLE}?on_conflict=endpoint`, {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({ user_id: userId, endpoint, subscription: { endpoint, keys: { p256dh, auth } }, updated_at: new Date().toISOString() }),
  });
  if (!response.ok) throw new Error('تعذر حفظ اشتراك الإشعارات في قاعدة البيانات.');
}

async function sendCompletionPush(userId: string, jobId: string, taskType: string, status: 'completed' | 'failed', fileName = '') {
  try {
    if (!configureWebPush()) {
      console.warn('[completion-push] VAPID settings are incomplete or invalid; no notification was sent.', { jobId, taskType });
      return;
    }
    const response = await neonJobStore(`${PUSH_TABLE}?select=id,endpoint,subscription&user_id=eq.${encodeURIComponent(userId)}`);
    if (!response.ok) {
      console.warn('[completion-push] Subscription lookup failed.', { jobId, taskType, httpStatus: response.status });
      return;
    }
    const subscriptions = await response.json();
    if (!Array.isArray(subscriptions) || subscriptions.length === 0) {
      console.info('[completion-push] No active device subscriptions for this account.', { jobId, taskType });
      return;
    }
    const taskNames: Record<string, string> = {
      'counter-brief': 'توليد المذكرة', deconstruct: 'تحليل المستند', qualify: 'دراسة الموقف القانوني والبدائل قبل التقاضي', refine: 'مراجعة الصياغة', 'legal-chat': 'الدردشة القانونية', ocr: 'استخراج النص من الملف',
    };
    const title = status === 'completed' ? 'اكتملت المهمة القانونية' : 'تعذّر إكمال المهمة القانونية';
    const fileLabel = taskType === 'ocr' && fileName ? ` (${String(fileName).slice(0, 120)})` : '';
    const body = `${taskNames[taskType] || 'المهمة'}${fileLabel} ${status === 'completed' ? 'اكتملت؛ افتح التطبيق لعرض النتيجة.' : 'لم تكتمل؛ افتح التطبيق لمعرفة التفاصيل.'}`;
    await Promise.all(subscriptions.map(async (row: any) => {
      try {
        await webpush.sendNotification(row.subscription, JSON.stringify({ title, body, tag: `amin-ai-${jobId}`, url: `/?jobId=${encodeURIComponent(jobId)}` }), { TTL: 60 * 60 * 24 });
        console.info('[completion-push] Notification delivered.', { jobId, subscriptionId: row.id, status });
      } catch (error: any) {
        const statusCode = Number(error?.statusCode || error?.status || 0);
        console.warn('[completion-push] Delivery failed.', { jobId, subscriptionId: row.id, httpStatus: statusCode, error: safeDiagnosticMessage(error?.message || error) });
        if (statusCode === 404 || statusCode === 410) {
          await neonJobStore(`${PUSH_TABLE}?id=eq.${encodeURIComponent(row.id)}`, { method: 'DELETE' }).catch(() => undefined);
        }
      }
    }));
  } catch (error: any) {
    console.warn('[completion-push] Notification processing failed.', { jobId, error: safeDiagnosticMessage(error?.message || error) });
  }
}

function safePayload(input: any, taskType: string) {
  if (!TASK_HANDLERS[taskType]) {
    const error: any = new Error('نوع مهمة الذكاء الاصطناعي غير صالح.');
    error.statusCode = 400;
    throw error;
  }
  const payload: Record<string, string> = {};
  for (const [key, value] of Object.entries(input || {})) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      payload[key] = String(value);
    }
  }

  if (taskType === 'legal-chat') {
    const chatType = String(input?.taskType || '');
    if (!['deconstruct', 'qualify', 'draft'].includes(chatType)) {
      const error: any = new Error('نوع المهمة غير صالح للدردشة القانونية.');
      error.statusCode = 400;
      throw error;
    }
    if (typeof input?.originalContext !== 'string' || typeof input?.result !== 'string' || !input.result.trim()) {
      const error: any = new Error('سياق القضية أو النتيجة الأصلية غير صالحين للدردشة القانونية.');
      error.statusCode = 400;
      throw error;
    }
    limitBodyString(input.originalContext, 100000, 'سياق القضية');
    limitBodyString(input.result, 120000, 'النتيجة الأصلية');
    if (!Array.isArray(input?.messages) || input.messages.length < 1 || input.messages.length > 40) {
      const error: any = new Error('سجل المحادثة غير صالح.');
      error.statusCode = 400;
      throw error;
    }
    for (const message of input.messages) {
      if (!message || !['user', 'assistant'].includes(message.role) || typeof message.content !== 'string') {
        const error: any = new Error('رسالة محادثة غير صالحة.');
        error.statusCode = 400;
        throw error;
      }
      limitBodyString(message.content, 10000, 'رسالة المحادثة');
    }
    if (input.messages[input.messages.length - 1]?.role !== 'user') {
      const error: any = new Error('يجب أن تنتهي المحادثة بسؤال من المستخدم.');
      error.statusCode = 400;
      throw error;
    }
    payload.taskType = chatType;
    payload.originalContext = input.originalContext;
    payload.result = input.result;
    payload.messages = JSON.stringify(input.messages);
    // Some deployed database schemas constrain task_type to the original job types.
    // Persist legal-chat under the existing 'refine' type and route it explicitly in the worker.
    payload._actualTaskType = 'legal-chat';
    const chatPayloadLength = Object.values(payload).reduce((sum, value) => sum + value.length, 0);
    if (chatPayloadLength > 650000) {
      const error: any = new Error('حجم سياق الدردشة القانونية أكبر من الحد المسموح.');
      error.statusCode = 413;
      throw error;
    }
    return payload;
  }

  if (taskType === 'ocr') {
    const hasBatchImages = typeof input?.images === 'string' && input.images.length > 0;
    if (hasBatchImages) {
      limitBodyString(input.images, 28 * 1024 * 1024, 'صور صفحات PDF');
      let images: any;
      try { images = JSON.parse(input.images); } catch {
        const error: any = new Error('بيانات صور صفحات PDF غير صالحة.'); error.statusCode = 400; throw error;
      }
      const batchMime = String(input?.mimeType || '').toLowerCase();
      const batchName = String(input?.fileName || '').trim();
      if (!Array.isArray(images) || images.length < 1 || images.length > 100 || batchMime !== 'application/pdf' || !/\.pdf$/i.test(batchName)) {
        const error: any = new Error('مجموعة صور صفحات PDF غير صالحة.'); error.statusCode = 400; throw error;
      }
      let totalBytes = 0;
      const normalizedImages = images.map((image: any) => {
        const pageNumber = Number(image?.pageNumber);
        const imageMime = String(image?.mimeType || '').toLowerCase();
        if (!Number.isInteger(pageNumber) || pageNumber < 1 || !['image/jpeg', 'image/png', 'image/webp', 'image/bmp'].includes(imageMime)) {
          const error: any = new Error('بيانات إحدى صور صفحات PDF غير صالحة.'); error.statusCode = 400; throw error;
        }
        const base64 = validateBase64Payload(image?.base64Data, MAX_OCR_FILE_BYTES);
        const bytes = Math.floor(base64.length * 3 / 4) - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0);
        totalBytes += bytes;
        if (totalBytes > MAX_OCR_BATCH_IMAGE_BYTES) {
          const error: any = new Error('حجم صور صفحات PDF بعد الضغط أكبر من الحد الآمن للإرسال.'); error.statusCode = 413; throw error;
        }
        return { pageNumber, mimeType: imageMime, base64Data: base64 };
      }).sort((a: any, b: any) => a.pageNumber - b.pageNumber);
      payload.images = JSON.stringify(normalizedImages);
      limitBodyString(payload.pageTexts || '[]', 2 * 1024 * 1024, 'النصوص القابلة للتحديد في PDF');
      let pageTexts: any;
      try { pageTexts = JSON.parse(payload.pageTexts || '[]'); } catch {
        const error: any = new Error('النصوص القابلة للتحديد في PDF غير صالحة.'); error.statusCode = 400; throw error;
      }
      if (!Array.isArray(pageTexts)) {
        const error: any = new Error('قائمة صفحات النص في PDF غير صالحة.'); error.statusCode = 400; throw error;
      }
      for (const page of pageTexts) {
        if (!Number.isInteger(Number(page?.pageNumber)) || Number(page.pageNumber) < 1 || typeof page?.text !== 'string') {
          const error: any = new Error('بيانات صفحة نصية داخل PDF غير صالحة.'); error.statusCode = 400; throw error;
        }
        limitBodyString(page.text, 100000, 'نص صفحة PDF');
      }
      payload.pageTexts = JSON.stringify(pageTexts.sort((a: any, b: any) => Number(a.pageNumber) - Number(b.pageNumber)));
      delete payload.base64Data;
      delete payload.storagePath;
    } else {
      const hasStoragePath = typeof input?.storagePath === 'string' && input.storagePath.length > 0;
      if (hasStoragePath) {
        payload.storagePath = String(input.storagePath);
        if (!payload.storagePath.startsWith('ocr/') || payload.storagePath.split('/').length !== 3) {
          const error: any = new Error('مسار ملف OCR غير صالح.');
          error.statusCode = 400;
          throw error;
        }
      } else {
        payload.base64Data = validateBase64Payload(payload.base64Data, MAX_OCR_FILE_BYTES);
      }
    }
    limitBodyString(payload.fileName, 255, 'اسم الملف');
    const fileName = String(payload.fileName || '').trim();
    const mimeType = String(payload.mimeType || '').toLowerCase();
    const allowedMimeTypes = [
      'application/pdf', 'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'image/jpeg', 'image/png', 'image/webp', 'image/bmp',
    ];
    if (!fileName || !/\.(pdf|doc|docx|jpe?g|png|webp|bmp)$/i.test(fileName)) {
      const error: any = new Error('اسم الملف أو صيغته غير مدعومين.');
      error.statusCode = 400;
      throw error;
    }
    if (mimeType && !allowedMimeTypes.includes(mimeType)) {
      const error: any = new Error('نوع الملف غير مدعوم.');
      error.statusCode = 400;
      throw error;
    }
    const recoveryScope = String(payload.recoveryScope || 'general');
    payload.fileName = fileName;
    payload.recoveryScope = recoveryScope;
    return payload;
  }

  const combinedLength = Object.values(payload).reduce((sum, value) => sum + value.length, 0);
  if (combinedLength > MAX_FACTS + MAX_CONTEXT) {
    const error: any = new Error('حجم بيانات المهمة أكبر من الحد المسموح.');
    error.statusCode = 413;
    throw error;
  }
  if (taskType === 'refine' && payload.operationMode === 'editor') {
    limitBodyString(payload.editorCommand, 10000, 'أمر المحرر');
    limitBodyString(payload.selectedText, 120000, 'النص المحدد في المحرر');
    limitBodyString(payload.referenceText, 120000, 'المستند المرجعي');
    const editorPayloadLength = Object.values(payload).reduce((sum, value) => sum + value.length, 0);
    if (editorPayloadLength > MAX_FACTS + MAX_CONTEXT) {
      const error: any = new Error('حجم المستند والأمر المرجعي أكبر من الحد المسموح.');
      error.statusCode = 413;
      throw error;
    }
  }

  const requiredByType: Record<string, string> = {
    'counter-brief': 'facts',
    deconstruct: payload.taskMode === 'drafting' ? 'facts' : 'opponentBriefText',
    qualify: 'disputeDetails',
    refine: 'draftText',
  };
  if (!String(payload[requiredByType[taskType]] || '').trim()) {
    const error: any = new Error('البيانات المطلوبة لبدء المهمة غير مكتملة.');
    error.statusCode = 400;
    throw error;
  }
  // These worker-only checkpoints are never accepted from client input.
  delete payload._resumePartialText;
  delete payload._draftingReviewPending;
  delete payload._draftingPipelineStage;
  return payload;
}

async function patchJob(id: string, userId: string, values: Record<string, unknown>) {
  const res = await neonJobStore(`${JOB_TABLE}?id=eq.${encodeURIComponent(id)}&user_id=eq.${encodeURIComponent(userId)}&status=not.in.(completed,failed)`, {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ ...values, updated_at: new Date().toISOString() }),
  });
  if (!res.ok) throw new Error(`تعذر تحديث حالة المهمة (${res.status}).`);
}

// OCR only: atomically claim the terminal transition. The database condition
// makes cancellation and completion mutually exclusive, even when they race.
async function finalizeOcrJob( id: string, userId: string, values: Record<string, unknown>, ): Promise<boolean> {
  const res = await neonJobStore(
    `${JOB_TABLE}?id=eq.${encodeURIComponent(id)}&user_id=eq.${encodeURIComponent(userId)}&task_type=eq.ocr&status=not.in.(completed,failed)`,
    {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({ ...values, updated_at: new Date().toISOString() }),
    },
  );
  if (!res.ok) throw new Error(`تعذر إنهاء مهمة OCR (${res.status}).`);
  const changedRows = await res.json().catch(() => []);
  return Array.isArray(changedRows) && changedRows.length > 0;
}

async function isUserCancelledOcrJob(jobId: string, userId: string): Promise<boolean> {
  try {
    const response = await neonJobStore(
      `${JOB_TABLE}?select=status,error&id=eq.${encodeURIComponent(jobId)}&user_id=eq.${encodeURIComponent(userId)}&task_type=eq.ocr&limit=1`,
    );
    if (!response.ok) return false;
    const rows = await response.json();
    const job = Array.isArray(rows) ? rows[0] : null;
    return job?.status === 'failed' && job?.error === USER_CANCELLED_OCR_MESSAGE;
  } catch {
    return false;
  }
}

async function claimQueuedJob(jobId: string) {
  const response = await neonJobStore(
    `${JOB_TABLE}?id=eq.${encodeURIComponent(jobId)}&status=eq.queued`,
    {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({ status: 'running', updated_at: new Date().toISOString() }),
    },
  );
  if (!response.ok) throw new Error(`تعذر حجز المهمة من الطابور (${response.status}).`);
  const rows = await response.json();
  return Array.isArray(rows) ? rows[0] || null : null;
}

function internalWorkerToken() {
  const secret = String(process.env.APP_ENCRYPTION_KEY || '').trim();
  if (secret.length < 32) throw new Error('APP_ENCRYPTION_KEY غير مضبوط أو قصير على الخادم.');
  return crypto.createHmac('sha256', secret).update('amin-ai-generation-worker-v1').digest('hex');
}

function isInternalWorkerRequest(req: any) {
  try {
    const expected = internalWorkerToken();
    const received = String(req?.headers?.['x-amin-job-worker'] || '');
    return received.length === expected.length && crypto.timingSafeEqual(Buffer.from(received), Buffer.from(expected));
  } catch {
    return false;
  }
}

function isPdfOcrPayload(taskType: string, payload: Record<string, string>) {
  return taskType === 'ocr' && (
    String(payload.mimeType || '').toLowerCase() === 'application/pdf' ||
    typeof payload.storagePath === 'string' ||
    typeof payload.images === 'string'
  );
}

function scheduleBackground(task: Promise<unknown>) {
  try {
    waitUntil(task);
  } catch {
    void task;
  }
}

async function enqueueDurableAiJob(jobId: string, delaySeconds = 0): Promise<void> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await send('amin-ai-jobs', { jobId }, delaySeconds > 0 ? { delaySeconds } : undefined);
      return;
    } catch (error) {
      lastError = error;
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 300 * (attempt + 1)));
    }
  }
  const message = safeDiagnosticMessage((lastError as any)?.message || lastError);
  throw new Error(`تعذر إدخال المهمة إلى طابور المعالجة الدائم بعد ثلاث محاولات: ${message}`);
}

function toPayload(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => ['string', 'number', 'boolean'].includes(typeof item))
      .map(([key, item]) => [key, String(item)]),
  );
}

function startClaimedJob(job: any) {
  const userId = String(job?.user_id || '');
  const jobId = String(job?.id || '');
  const storedTaskType = String(job?.task_type || '');
  const payload = toPayload(job?.payload);
  delete payload._resumePartialText;
  if (storedTaskType !== 'ocr' && typeof job?.partial_result === 'string' && job.partial_result.trim()) {
    payload._resumePartialText = job.partial_result;
  }
  // Keep the database task_type within the existing supported values while
  // routing legal-chat jobs to the dedicated chat handler in the worker.
  const taskType = payload._actualTaskType === 'legal-chat' ? 'legal-chat' : storedTaskType;
  delete payload._actualTaskType;
  if (!userId || !jobId || !TASK_HANDLERS[taskType]) {
    void patchJob(jobId, userId, { status: 'failed', error: 'بيانات المهمة المحفوظة غير صالحة.', payload: {} }).catch(() => undefined);
    return;
  }
  const token = createSession(userId, 'background-worker', 10 * 60 * 1000);
  const workerReq = {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'user-agent': 'Amin-AI-Background-Worker',
      'x-forwarded-for': `worker-${userId}`,
    },
    body: payload,
    query: {},
  };
  scheduleBackground(processJob(jobId, userId, token, taskType, payload, workerReq));
}

/** Durable Vercel Queue consumer entry: claim and await the existing job pipeline. */
export async function runDurableQueuedJob(jobId: string): Promise<void> {
  let job = await loadQueueJob(jobId);
  if (!job) return;

  // Recover a job whose previous function invocation was terminated by its
  // platform execution limit. A live worker refreshes updated_at every 30s,
  // so only a genuinely stale running record is eligible for reclamation.
  if (job.status === 'running') {
    const updatedAt = Date.parse(String(job.updated_at || ''));
    if (!Number.isFinite(updatedAt) || Date.now() - updatedAt < JOB_STALE_TIMEOUT_MS) return;
    const requeued = await neonJobStore(
      `${JOB_TABLE}?id=eq.${encodeURIComponent(jobId)}&status=eq.running&updated_at=lt.${encodeURIComponent(new Date(Date.now() - JOB_STALE_TIMEOUT_MS).toISOString())}`,
      {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({ status: 'queued', error: null, updated_at: new Date().toISOString() }),
      },
    );
    if (!requeued.ok) throw new Error(`تعذر استعادة المهمة المتوقفة (${requeued.status}).`);
    const rows = await requeued.json();
    if (!Array.isArray(rows) || !rows.length) return;
    job = rows[0];
  }
  if (job.status !== 'queued') return;
  const claimed = await claimQueuedJob(jobId);
  if (!claimed) return;
  const userId = String(claimed.user_id || '');
  const storedTaskType = String(claimed.task_type || '');
  const payload = toPayload(claimed.payload);
  delete payload._resumePartialText;
  if (storedTaskType !== 'ocr' && typeof claimed?.partial_result === 'string' && claimed.partial_result.trim()) {
    payload._resumePartialText = claimed.partial_result;
  }
  const taskType = payload._actualTaskType === 'legal-chat' ? 'legal-chat' : storedTaskType;
  delete payload._actualTaskType;
  if (!userId || !TASK_HANDLERS[taskType]) {
    await patchJob(jobId, userId, { status: 'failed', error: 'بيانات المهمة المحفوظة غير صالحة.', payload: {} });
    return;
  }
  const token = createSession(userId, 'background-worker', 10 * 60 * 1000);
  const workerReq = {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'user-agent': 'Amin-AI-Durable-Queue-Worker',
      'x-forwarded-for': `worker-${userId}`,
    },
    body: payload,
    query: {},
  };
  await processJob(jobId, userId, token, taskType, payload, workerReq);
}

async function loadQueueJob(jobId: string) {
  const response = await neonJobStore(`${JOB_TABLE}?select=id,user_id,task_type,payload,status,updated_at,partial_result&id=eq.${encodeURIComponent(jobId)}&limit=1`);
  if (!response.ok) throw new Error(`تعذر قراءة المهمة من الطابور (${response.status}).`);
  const rows = await response.json();
  return Array.isArray(rows) ? rows[0] || null : null;
}

function getWorkerBaseUrl() {
  const host = String(process.env.VERCEL_URL || process.env.VERCEL_PROJECT_PRODUCTION_URL || '').trim();
  if (!host) return '';
  return `https://${host.replace(/^https?:\/\//i, '').replace(/\/$/, '')}`;
}

async function dispatchQueuedJob(jobId: string) {
  try {
    const baseUrl = getWorkerBaseUrl();
    if (baseUrl) {
      // إرسال الطلب بشكل صريح لمسار الـ API المخصص للـ worker لتفادي العودة بصفحة HTML (non-json)
      const workerUrl = `${baseUrl}/api/gemini/jobs?action=worker&id=${encodeURIComponent(jobId)}`;
      const workerToken = internalWorkerToken();
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const response = await fetch(workerUrl, {
            method: 'GET',
            headers: { 'x-amin-job-worker': workerToken, 'cache-control': 'no-store' },
            signal: AbortSignal.timeout(8000),
          });
          const body = await response.json().catch(() => null);
          const acknowledged = response.ok && body?.jobId === jobId;
          if (acknowledged) return;
        } catch {
          // محاولة أخرى
        }
      }
    }
  } catch (error: any) {
    console.warn('Dispatch fallback triggered:', safeDiagnosticMessage(error?.message));
  }

  try {
    const claimed = await claimQueuedJob(jobId);
    if (claimed) startClaimedJob(claimed);
  } catch (error: any) {
    console.error('Queue dispatch failed:', safeDiagnosticMessage(error?.message));
  }
}

async function handleWorkerRequest(req: any, res: any) {
  // ضبط الـ Header لضمان إرجاع JSON دائماً ومنع خطأ non-json
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  
  if (!isInternalWorkerRequest(req)) {
    return res.status(401).json({ error: 'غير مصرح بتشغيل عامل المهام.' });
  }
  const jobId = String(req?.query?.id || '').trim();
  if (!/^[0-9a-f-]{36}$/i.test(jobId)) {
    return res.status(400).json({ error: 'معرّف المهمة غير صالح.' });
  }

  try {
    const job = await loadQueueJob(jobId);
    if (!job) return res.status(404).json({ error: 'لم يتم العثور على المهمة في الطابور.' });
    if (job.status !== 'queued') {
      return res.status(200).json({ jobId, status: job.status, alreadyClaimed: true });
    }

    const claimed = await claimQueuedJob(jobId);
    if (!claimed) {
      const latest = await loadQueueJob(jobId);
      return res.status(200).json({ jobId, status: latest?.status || 'queued', alreadyClaimed: true });
    }
    startClaimedJob(claimed);
    return res.status(200).json({ jobId, status: 'running' });
  } catch (error: any) {
    return res.status(503).json({ error: 'تعذر بدء عامل معالجة المهمة.' });
  }
}

async function retryTransientOcrJob(jobId: string, userId: string, payload: Record<string, string>, partialText: string, error: unknown): Promise<boolean> {
  const message = String((error as any)?.message || error || '');
  const status = Number((error as any)?.statusCode || (error as any)?.status || (message.match(/"code"\s*:\s*(\d{3})/) || [])[1] || 0);
  const retryable = [408, 429, 500, 502, 503, 504].includes(status) ||
    /deadline.?exceeded|deadline expired|timed?\s*out|temporarily unavailable|network|fetch failed|econnreset|socket hang up/i.test(message);
  const attempts = Math.max(0, Number(payload._ocrRetryCount || 0));
  if (!retryable || attempts >= 2) return false;

  const nextPayload = {
    ...payload,
    _ocrRetryCount: String(attempts + 1),
    ...(partialText.trim() ? { _resumePartialText: partialText } : {}),
  };
  const response = await neonJobStore(
    `${JOB_TABLE}?id=eq.${encodeURIComponent(jobId)}&user_id=eq.${encodeURIComponent(userId)}&task_type=eq.ocr&status=eq.running`,
    {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({
        status: 'queued',
        error: `تعذرت المحاولة مؤقتاً (HTTP ${status || 'غير محدد'}). ستُعاد معالجة الملف تلقائياً دون حذفه.`,
        payload: nextPayload,
        updated_at: new Date().toISOString(),
      }),
    },
  );
  if (!response.ok) throw new Error(`تعذر إعادة مهمة OCR إلى الطابور (${response.status}).`);
  const rows = await response.json().catch(() => []);
  if (!Array.isArray(rows) || !rows.length) return false;
  try {
    await send('amin-ai-jobs', { jobId });
  } catch (queueError: any) {
    // The job is already safely queued in the database; use the existing
    // dispatcher rather than turning a queue transport hiccup into failure.
    scheduleBackground(dispatchQueuedJob(jobId));
    console.warn('OCR retry queue delivery deferred:', safeDiagnosticMessage(queueError?.message || queueError));
  }
  return true;
}

async function retryDeadlineDraftingJob( jobId: string, userId: string, payload: Record<string, string>, partialText: string, error: unknown, ): Promise<boolean> {
  const message = String((error as any)?.message || error || '');
  const status = Number((error as any)?.statusCode || (error as any)?.status || (message.match(/"(?:code|status)"\s*:\s*(\d{3})/i) || message.match(/(?:HTTP|statusCode|code)[^0-9]{0,8}(425|429|503|504)/i) || [])[1] || 0);
  // Persist model-scoped daily quota separately from transient provider timeouts.
  const quotaInfo = getModelScopedQuotaInfo(message);
  const isPersistedQuotaWait = /النماذج المتاحة.*مستنفدة الحصة|drafting models exhausted quota/i.test(message);
  const deadlineFailure = [425, 500, 502, 503, 504].includes(status) ||
    /deadline.?exceeded|deadline expired|انتهى الوقت المتاح|انتهت المهلة|timed?\s*out|high demand|service unavailable|temporarily unavailable|fetch failed|network|econnreset|etimedout|socket hang up|terminated|لم يصل نص|لم تكتمل الإجابة/i.test(message);
  if (!deadlineFailure && !quotaInfo && !isPersistedQuotaWait) return false;

  // The drafting handler checkpoints its chunk/reduction ledger directly in
  // the running job payload. The worker's local payload is an older snapshot;
  // rebuilding from it would overwrite the latest checkpoint on retry.
  const currentResponse = await neonJobStore(
    `${JOB_TABLE}?select=payload,partial_result&id=eq.${encodeURIComponent(jobId)}&user_id=eq.${encodeURIComponent(userId)}&task_type=eq.counter-brief&status=eq.running&limit=1`,
  );
  if (!currentResponse.ok) {
    throw new Error(`تعذر استرجاع نقطة حفظ الصياغة قبل الاستكمال (${currentResponse.status}).`);
  }
  const currentRows = await currentResponse.json().catch(() => []);
  if (!Array.isArray(currentRows) || !currentRows.length) return false;
  const latestPayload = currentRows[0]?.payload && typeof currentRows[0].payload === 'object'
    ? currentRows[0].payload as Record<string, unknown>
    : {};
  const retainedStageInput = String(currentRows[0]?.partial_result || '');
  // Prefer the database snapshot, which contains the newest _draftingState,
  // while retaining any original request fields absent from that snapshot.
  const mergedPayload: Record<string, string> = { ...payload };
  for (const [key, value] of Object.entries(latestPayload)) {
    if (typeof value === 'string') mergedPayload[key] = value;
  }
  const allModels = GEMINI_MODELS.map((model) => model.toLowerCase());
  const retryable = [425, 500, 502, 503, 504].includes(status) || Boolean(quotaInfo) || isPersistedQuotaWait ||
    /deadline.?exceeded|deadline expired|انتهى الوقت المتاح|انتهت المهلة|timed?\s*out|high demand|service unavailable|temporarily unavailable|fetch failed|network|econnreset|etimedout|socket hang up|terminated|لم يصل نص|لم تكتمل الإجابة/i.test(message);
  if (!retryable) return false;

  let quotaUntil: Record<string, number> = {};
  let previouslyExcluded: string[] = [];
  try {
    const parsed = JSON.parse(mergedPayload._draftingModelQuotaUntil || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (const [model, until] of Object.entries(parsed)) {
        if (typeof until === 'number' && Number.isFinite(until)) quotaUntil[model.toLowerCase()] = until;
      }
    }
  } catch {}
  try {
    const parsed = JSON.parse(mergedPayload._draftingExcludedModels || '[]');
    if (Array.isArray(parsed)) previouslyExcluded = parsed.filter((value: unknown): value is string => typeof value === 'string');
  } catch {}
  for (const model of previouslyExcluded) {
    const normalized = model.toLowerCase();
    if (!quotaUntil[normalized]) quotaUntil[normalized] = Date.now() + 24 * 60 * 60 * 1000;
  }
  // One project's quota must not exclude the model for every key; rotation handles it per key.

  const now = Date.now();
  const excludedModels = Object.entries(quotaUntil)
    .filter(([model, until]) => allModels.includes(model) && until > now)
    .map(([model]) => model);
  const allModelsBlocked = allModels.every((model) => excludedModels.includes(model));
  if (isPersistedQuotaWait && !allModelsBlocked) return false;

  const attempts = Math.max(0, Number(mergedPayload._draftingRetryCount || 0));
  if (attempts >= 12) return false;
  const futureResets = Object.entries(quotaUntil)
    .filter(([model, until]) => allModels.includes(model) && until > Date.now())
    .map(([, until]) => until);
  const delaySeconds = allModelsBlocked && futureResets.length
    ? Math.max(60, Math.ceil((Math.min(...futureResets) - Date.now()) / 1000) + 30)
    : 45;

  const nextPayload: Record<string, string> = {
    ...mergedPayload,
    _draftingRetryCount: String(attempts + 1),
    _draftingExcludedModels: JSON.stringify(excludedModels),
    _draftingModelQuotaUntil: JSON.stringify(quotaUntil),
    _draftingRetryAt: String(Date.now() + delaySeconds * 1000),
  };
  delete nextPayload._resumePartialText;
  const response = await neonJobStore(
    `${JOB_TABLE}?id=eq.${encodeURIComponent(jobId)}&user_id=eq.${encodeURIComponent(userId)}&task_type=eq.counter-brief&status=eq.running`,
    {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({
        status: 'queued',
        error: allModelsBlocked
          ? 'حصة نماذج الصياغة اليومية مستنفدة حالياً؛ تم حفظ المستند وسيُستكمل تلقائياً عند إعادة إتاحة أحد النماذج.'
          : 'توقفت محاولة Gemini مؤقتاً؛ حُفظت الأجزاء المكتملة ونقطة الاستكمال وستُعاد المحاولة تلقائياً.',
        payload: nextPayload,
        partial_result: partialText.trim() ? partialText : retainedStageInput,
        updated_at: new Date().toISOString(),
      }),
    },
  );
  if (!response.ok) throw new Error(`تعذر حفظ حالة استكمال الصياغة بعد انتهاء المهلة (${response.status}).`);
  const rows = await response.json().catch(() => []);
  if (!Array.isArray(rows) || !rows.length) return false;
  try {
    await enqueueDurableAiJob(jobId, delaySeconds);
  } catch (queueError: any) {
    if (delaySeconds <= 45) scheduleBackground(dispatchQueuedJob(jobId));
    console.warn('Drafting deadline retry delivery deferred:', safeDiagnosticMessage(queueError?.message || queueError));
  }
  console.info('Drafting job checkpoint retained for automatic resume:', JSON.stringify({
    jobId, retryCount: attempts + 1, savedOutputCharacters: partialText.length,
    hasLedgerCheckpoint: Boolean(nextPayload._draftingState),
    excludedModels, delaySeconds, quotaWait: allModelsBlocked,
  }));
  return true;
}

function getModelScopedQuotaInfo(message: string): { model: string | null; retryDelayMs: number } | null {
  const fragments: string[] = [];
  const seen = new Set<any>();
  const visit = (value: any, depth = 0): void => {
    if (value == null || depth > 8) return;
    if (typeof value === 'string') {
      const normalized = value.replace(/\\n/g, ' ').replace(/\\"/g, '"').replace(/\\_/g, '_');
      fragments.push(normalized);
      const first = normalized.indexOf('{'), last = normalized.lastIndexOf('}');
      if (first >= 0 && last > first) { try { visit(JSON.parse(normalized.slice(first, last + 1)), depth + 1); } catch {} }
      return;
    }
    if (typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) { for (const item of value) visit(item, depth + 1); return; }
    for (const key of ['message','status','code','details','error','cause','response','data','body','quotaDimensions','violations','metadata']) if (value[key] !== undefined) visit(value[key], depth + 1);
  };
  visit(message);
  const normalized = fragments.join(' ').replace(/\\n/g, ' ').replace(/\\"/g, '"').toLowerCase();
  const dailyQuota = /generaterequestsperdayperprojectpermodel|generate requests per day per project per model|requests per day per project per model/.test(normalized);
  if (!dailyQuota) return null;
  const modelMatch = normalized.match(/quota.?dimensions[\s\S]{0,500}?model["'\s:=,}]+(gemini-[a-z0-9.-]+)/i) || normalized.match(/["']key["']\s*:\s*["']model["'][\s\S]{0,160}?["']value["']\s*:\s*["'](gemini-[a-z0-9.-]+)/i) || normalized.match(/model\s*[:=]\s*["']?(gemini-[a-z0-9.-]+)/i);
  const retryDelayMatch = normalized.match(/retrydelay["']?\s*[:=]\s*["']?(\d+(?:\.\d+)?)s/i);
  const retryInMatch = normalized.match(/retry in\s+(?:(\d+)h\s*)?(?:(\d+)m\s*)?(?:(\d+)s)?/i);
  const retryMs = Math.max(retryDelayMatch ? Number(retryDelayMatch[1]) * 1000 : 0, retryInMatch ? ((Number(retryInMatch[1])||0)*3600+(Number(retryInMatch[2])||0)*60+(Number(retryInMatch[3])||0))*1000 : 0);
  return { model: modelMatch?.[1] || null, retryDelayMs: Math.min(retryMs || 24*60*60*1000, 7*24*60*60*1000) };
}


async function retryDeadlineDeconstructionJob( jobId: string, userId: string, payload: Record<string, string>, partialText: string, error: unknown, ): Promise<boolean> {
  const message = String((error as any)?.message || error || '');
  const status = Number((error as any)?.statusCode || (error as any)?.status || (message.match(/"(?:code|status)"\s*:\s*(\d{3})/i) || message.match(/(?:HTTP|statusCode|code)[^0-9]{0,8}(408|425|429|500|502|503|504)/i) || [])[1] || 0);
  const quotaInfo = getModelScopedQuotaInfo(message);
  const quotaExhaustedModel = quotaInfo?.model || null;
  const retryable = [408, 425, 429, 500, 502, 503, 504].includes(status) ||
    /deadline.?exceeded|deadline expired|انتهى الوقت المتاح|انتهت المهلة|timed?\s*out|high demand|service unavailable|temporarily unavailable|fetch failed|econnreset|socket hang up/i.test(message);
  const attempts = Math.max(0, Number(payload._deconstructRetryCount || 0));
  if (!retryable || attempts >= 8) return false;

  let previouslyExcluded: string[] = [];
  let quotaUntil: Record<string, number> = {};
  try { const parsed=JSON.parse(payload._deconstructExcludedModels||'[]'); if(Array.isArray(parsed)) previouslyExcluded=parsed.filter((v:unknown)=>typeof v==='string'); } catch {}
  try { const parsed=JSON.parse(payload._deconstructModelQuotaUntil||'{}'); if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed)) for(const [model,until] of Object.entries(parsed)) if(typeof until==='number'&&Number.isFinite(until)) quotaUntil[model]=until; } catch {}
  for(const model of previouslyExcluded) if(!quotaUntil[model]) quotaUntil[model]=Date.now()+24*60*60*1000;
  if(quotaExhaustedModel&&quotaInfo) quotaUntil[quotaExhaustedModel]=Date.now()+quotaInfo.retryDelayMs;
  const now=Date.now();
  const excludedModels=Object.entries(quotaUntil).filter(([,until])=>until>now).map(([model])=>model);
  const nextPayload: Record<string,string> = { ...payload, _deconstructRetryCount:String(attempts+1), _deconstructExcludedModels:JSON.stringify(excludedModels), _deconstructModelQuotaUntil:JSON.stringify(quotaUntil), ...(partialText.trim()?{_resumePartialText:partialText}:{}) };
  const response = await neonJobStore(
    `${JOB_TABLE}?id=eq.${encodeURIComponent(jobId)}&user_id=eq.${encodeURIComponent(userId)}&task_type=eq.deconstruct&status=eq.running`,
    {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({
        status: 'queued',
        error: 'توقف التوليد مؤقتاً قبل اكتمال التفنيد؛ تم حفظ النص وإعادة المهمة لاستكماله تلقائياً.',
        payload: nextPayload,
        partial_result: partialText,
        updated_at: new Date().toISOString(),
      }),
    },
  );
  if (!response.ok) throw new Error(`تعذر حفظ نقطة استكمال التفنيد (${response.status}).`);
  const rows = await response.json().catch(() => []);
  if (!Array.isArray(rows) || !rows.length) return false;
  let delaySeconds = 45;
  try {
    // Try remaining models quickly; if every configured model is quota-blocked, wait for the earliest reset.
    const allModelsBlocked = excludedModels.length >= 3;
    const futureResets = Object.values(quotaUntil).filter((until) => until > Date.now());
    const nextReset = futureResets.length ? Math.min(...futureResets) : 0;
    delaySeconds = allModelsBlocked && nextReset ? Math.max(60, Math.ceil((nextReset-Date.now())/1000)+30) : 45;
    nextPayload._deconstructRetryAt = String(Date.now() + delaySeconds * 1000);
    const savedRetryAt = await neonJobStore(
      `${JOB_TABLE}?id=eq.${encodeURIComponent(jobId)}&user_id=eq.${encodeURIComponent(userId)}&task_type=eq.deconstruct&status=eq.queued`,
      { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ payload: nextPayload, updated_at: new Date().toISOString() }) },
    );
    if (!savedRetryAt.ok) throw new Error(`تعذر حفظ موعد إعادة محاولة التفنيد (${savedRetryAt.status}).`);
    await enqueueDurableAiJob(jobId, delaySeconds);
  } catch (queueError: any) {
    if (delaySeconds <= 45) scheduleBackground(dispatchQueuedJob(jobId));
    console.warn('Deconstruction continuation delivery deferred:', safeDiagnosticMessage(queueError?.message || queueError));
  }
  console.info('[deconstruct-resume] checkpoint queued', {
    jobId, retryCount: attempts + 1, savedOutputCharacters: partialText.length,
  });
  return true;
}

async function requeueDraftingStage(jobId: string, userId: string, partialText: string, checkpoint: Record<string, unknown> = {}): Promise<void> {
  const currentResponse = await neonJobStore(
    `${JOB_TABLE}?select=payload,partial_result&id=eq.${encodeURIComponent(jobId)}&user_id=eq.${encodeURIComponent(userId)}&task_type=eq.counter-brief&status=eq.running&limit=1`,
  );
  if (!currentResponse.ok) throw new Error(`تعذر استرجاع نقطة حفظ مرحلة الصياغة (${currentResponse.status}).`);
  const rows = await currentResponse.json().catch(() => []);
  if (!Array.isArray(rows) || !rows.length) throw new Error('تعذر العثور على مهمة الصياغة الجارية لحفظ المرحلة التالية.');
  const latest = rows[0];
  const savedPayload = toPayload(latest.payload);
  for (const [key, value] of Object.entries(checkpoint)) {
    if (typeof value === 'string') savedPayload[key] = value;
  }
  const savedPartial = partialText || String(latest.partial_result || '');
  const updated = await neonJobStore(
    `${JOB_TABLE}?id=eq.${encodeURIComponent(jobId)}&user_id=eq.${encodeURIComponent(userId)}&task_type=eq.counter-brief&status=eq.running`,
    {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({ status: 'queued', error: null, payload: savedPayload, partial_result: savedPartial, updated_at: new Date().toISOString() }),
    },
  );
  if (!updated.ok) throw new Error(`تعذر إعادة مرحلة الصياغة إلى الطابور (${updated.status}).`);
  const changed = await updated.json().catch(() => []);
  if (!Array.isArray(changed) || !changed.length) return;
  try {
    await enqueueDurableAiJob(jobId);
  } catch (queueError: any) {
    scheduleBackground(dispatchQueuedJob(jobId));
    console.warn('Drafting stage continuation delivery deferred:', safeDiagnosticMessage(queueError?.message || queueError));
  }
  console.info('Drafting stage checkpoint queued:', JSON.stringify({
    jobId,
    savedOutputCharacters: savedPartial.length,
    hasLedgerCheckpoint: Boolean(savedPayload._draftingState),
  }));
}

async function requeueDeconstructionStage(jobId: string, userId: string, payload: Record<string, string>, checkpoint: Record<string, unknown>): Promise<void> {
  if (typeof checkpoint._deconstructPipelineState !== 'string' || !checkpoint._deconstructPipelineState.trim()) {
    throw new Error('لم تصل نقطة استكمال صالحة من مرحلة التفنيد؛ أوقفت إعادة الجدولة منعاً لتكرار المرحلة نفسها.');
  }
  const nextPayload: Record<string, string> = { ...payload };
  for (const [key, value] of Object.entries(checkpoint)) {
    if (typeof value === 'string') nextPayload[key] = value;
  }
  const updated = await neonJobStore(
    `${JOB_TABLE}?id=eq.${encodeURIComponent(jobId)}&user_id=eq.${encodeURIComponent(userId)}&task_type=eq.deconstruct&status=eq.running`,
    {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({ status: 'queued', error: null, payload: nextPayload, updated_at: new Date().toISOString() }),
    },
  );
  if (!updated.ok) throw new Error(`تعذر حفظ نقطة استكمال مرحلة التفنيد (${updated.status}).`);
  const rows = await updated.json().catch(() => []);
  if (!Array.isArray(rows) || !rows.length) return;
  try {
    await enqueueDurableAiJob(jobId);
  } catch (queueError: any) {
    scheduleBackground(dispatchQueuedJob(jobId));
    console.warn('Deconstruction stage delivery deferred:', safeDiagnosticMessage(queueError?.message || queueError));
  }
  console.info('[deconstruct-pipeline] stage checkpoint queued', {
    jobId,
    stage: (() => { try { return JSON.parse(nextPayload._deconstructPipelineState || '{}').stage || 'unknown'; } catch { return 'unknown'; } })(),
    chunkIndex: (() => { try { return JSON.parse(nextPayload._deconstructPipelineState || '{}').chunkIndex || 0; } catch { return 0; } })(),
  });
}

async function processJob(jobId: string, userId: string, token: string, taskType: string, payload: Record<string, string>, originalReq: any) {
  const draftingStage = String(payload._draftingPipelineStage || 'draft');
  let fullText = taskType !== 'legal-chat' && typeof payload._resumePartialText === 'string' && !(taskType === 'counter-brief' && draftingStage === 'template') ? payload._resumePartialText : '';
  let persistedLength = fullText.length;
  let pendingWrite = Promise.resolve();
  let streamError = '';
  let reviewFailed = false;
  let stageYielded = false;
  let stageCheckpoint: Record<string, unknown> = {};
  const processStartedAt = Date.now();
  let handlerJson: any = null;
  let phase = 'start';
  let lastGeminiConnection: { key: string; model: string } | null = null;
  
  const heartbeat = setInterval(() => {
    void patchJob(jobId, userId, {}).catch(() => {});
  }, 30_000);

  const fakeRes: any = {
    statusCode: 200,
    headersSent: false,
    writableEnded: false,
    setHeader() { return this; },
    flushHeaders() { this.headersSent = true; },
    status(code: number) { this.statusCode = code; return this; },
    json(body: any) {
      this.headersSent = true;
      handlerJson = body;
      if (body?.error) streamError = String(body.error);
      this.end();
      return this;
    },
    write(raw: string) {
      this.headersSent = true;
      const lines = String(raw).split(/\r?\n/).filter(Boolean);
      for (const line of lines) {
        const candidate = line.startsWith('data:') ? line.slice(5).trim() : line.trim();
        try {
          const event = JSON.parse(candidate);
          if (event.type === 'yield') {
            stageYielded = true;
            if (event.payload && typeof event.payload === 'object' && !Array.isArray(event.payload)) {
              stageCheckpoint = event.payload as Record<string, unknown>;
            }
          } else if (event.type === 'chunk' && typeof event.text === 'string') {
            fullText += event.text;
            // Persist every legal-drafting chunk immediately. Preserve the existing
            // OCR/other-task batching behavior to keep this change scoped to drafting.
            if (taskType === 'ocr' || fullText.length - persistedLength >= (taskType === 'legal-chat' ? 80 : 800)) {
              persistedLength = fullText.length;
              const snapshot = fullText;
              pendingWrite = pendingWrite.then(() => patchJob(jobId, userId, { partial_result: snapshot })).catch(() => {});
            }
          } else if (event.type === 'error') {
            streamError = String(event.error || 'فشلت المهمة.');
          }
        } catch {}
      }
      return true;
    },
    end() { this.writableEnded = true; return this; },
  };

  try {
    phase = 'mark-running';
    await patchJob(jobId, userId, { status: 'running', error: null });
    if (taskType === 'counter-brief' && draftingStage === 'review' && payload._draftingTemplateApplied !== '1') {
      const message = 'تعذر إثبات اكتمال تطبيق نموذج الخزنة؛ أوقف النظام التسليم منعاً لإظهار مسودة غير مطابقة.';
      await patchJob(jobId, userId, { status: 'failed', error: message, partial_result: fullText, payload, completed_at: new Date().toISOString() });
      await sendCompletionPush(userId, jobId, taskType, 'failed', payload.fileName || '');
      return;
    }
    if (taskType === 'ocr' && await isUserCancelledOcrJob(jobId, userId)) return;
    if (taskType === 'ocr' && payload.storagePath) {
      payload.base64Data = await downloadOcrObjectAsBase64(payload.storagePath);
    }
    const fakeReq = {
      ...originalReq,
      method: 'POST',
      headers: {
        ...(originalReq?.headers || {}),
        authorization: `Bearer ${token}`,
        ...(taskType === 'deconstruct' ? { 'x-amin-internal-job-stage': '1' } : {}),
      },
      body: {
        ...payload,
        stream: true,
        _jobId: jobId,
        _jobUserId: userId,
        _onGeminiConnection: (key: string, model: string) => {
          if (key && model) lastGeminiConnection = { key, model };
        },
      },
    };
    phase = 'run-handler';
    // Drafting review runs in its own invocation; the saved draft is not regenerated.
    const reviewOnly = taskType === 'counter-brief' && payload._draftingReviewPending === '1' && payload._draftingTemplateApplied === '1' && Boolean(fullText.trim());
    if (!reviewOnly) await TASK_HANDLERS[taskType](fakeReq, fakeRes);
    if (taskType === 'ocr' && await isUserCancelledOcrJob(jobId, userId)) return;
    phase = 'flush-partial-result';
    await pendingWrite;
    if (stageYielded && taskType === 'counter-brief') {
      const nextStage = String(stageCheckpoint._draftingPipelineStage || '');
      if (nextStage === 'review' && stageCheckpoint._draftingTemplateApplied !== '1') {
        throw new Error('مرحلة تطبيق نموذج الخزنة لم تقدم إثبات اكتمال صالحاً؛ لن تنتقل المهمة إلى المراجعة.');
      }
      phase = 'queue-next-drafting-stage';
      await requeueDraftingStage(jobId, userId, fullText, stageCheckpoint);
      console.info('[drafting-pipeline] stage checkpoint', JSON.stringify({ jobId, completedStage: draftingStage, nextStage, templateApplied: stageCheckpoint._draftingTemplateApplied === '1', templateHash: stageCheckpoint._draftingTemplateHash || undefined, templateResultHash: stageCheckpoint._draftingTemplateResultHash || undefined, checkpointCharacters: fullText.length }));
      return;
    }
    if (stageYielded && taskType === 'deconstruct') {
      phase = 'queue-next-deconstruction-stage';
      await requeueDeconstructionStage(jobId, userId, payload, stageCheckpoint);
      return;
    }
    if (taskType === 'ocr' && typeof handlerJson?.text === 'string' && handlerJson.text.trim()) {
      // Streamed OCR chunks are per-page retry checkpoints; the final handler
      // response is the clean, page-ordered document text for the user.
      fullText = handlerJson.text.trim();
    }
    // Legal chat returns a structured JSON response rather than streamed text.
    // Persist the complete response in the same durable job record for polling clients.
    if (taskType === 'legal-chat' && fakeRes.statusCode < 400 && typeof handlerJson?.result === 'string' && handlerJson.result.trim()) {
      fullText = JSON.stringify(handlerJson);
    }

    if (taskType === 'counter-brief' && !reviewOnly && fakeRes.statusCode < 400 && !streamError && fullText.trim() && !fullText.includes('[[AMIN_TEMPLATE_APPROVAL_REQUIRED]]')) {
      // Generation and review together can exceed the 300s function limit.
      phase = 'queue-drafting-review';
      await patchJob(jobId, userId, { partial_result: fullText, payload: { ...payload, _draftingReviewPending: '1' } });
      await requeueDraftingStage(jobId, userId, fullText);
      return;
    }

    // Review only the proposed court document, never the analytical report.
    // Keep the first-stage report intact and append the reviewed document separately.
    if ((taskType === 'counter-brief' || (taskType === 'deconstruct' && payload.taskMode === 'reply' && Date.now() - processStartedAt < 150_000 && fullText.includes('[[/AMIN_DOCUMENT]]'))) && fakeRes.statusCode < 400 && !streamError && fullText.trim()) {
      const reviewStartedAt = Date.now();
      const firstStageText = fullText;
      const isDeconstructionReport = taskType === 'deconstruct' && payload.taskMode !== 'reply' && payload.taskMode !== 'drafting';
      const proposedDocument = isDeconstructionReport
        ? firstStageText.match(/\[\[AMIN_PROPOSED_DOCUMENT\]\]([\s\S]*?)\[\[\/AMIN_PROPOSED_DOCUMENT\]\]/)?.[1]?.trim() || ''
        : firstStageText.match(/\[\[AMIN_DOCUMENT\]\]([\s\S]*?)\[\[\/AMIN_DOCUMENT\]\]/)?.[1]?.trim() || '';
      if (taskType === 'counter-brief') {
        const expectedTemplateHash = String(payload._draftingTemplateResultHash || '');
        const actualTemplateHash = proposedDocument ? crypto.createHash('sha256').update(proposedDocument).digest('hex') : '';
        if (payload._draftingTemplateApplied !== '1' || !expectedTemplateHash || actualTemplateHash !== expectedTemplateHash) {
          throw new Error('فشل التحقق من بصمة المستند بعد تطبيق نموذج الخزنة؛ أُوقف التسليم ولم تُعتمد المسودة.');
        }
        console.info('[drafting-pipeline] template result verified', JSON.stringify({ jobId, templateApplied: true, resultCharacters: proposedDocument.length, expectedHash: expectedTemplateHash, actualHash: actualTemplateHash, hashMatched: true }));
      }
      if (proposedDocument) {
        try {
          const vaultContext = String(payload.vaultContext || '');
          const hasLawyerReference = vaultContext.includes('[النموذج المرجعي المختار') && vaultContext.includes('[بصمة أسلوب المحامي — مرجع فعلي');
          await patchJob(jobId, userId, { error: 'legal-review' });
          await patchJob(jobId, userId, { partial_result: firstStageText });
          const originalCharacters = proposedDocument.length;
          console.info('[legal-review] started', { jobId, taskType, documentCharacters: originalCharacters, estimatedInputTokens: Math.ceil(originalCharacters / 4), preferredConnectionAvailable: Boolean(lastGeminiConnection), hasLawyerReference });
          // The template has already been applied in stage 2. Stage 3 audits the resulting document itself;
          // do not resend the full template and inflate the review prompt. Other task types retain prior behavior.
          const reviewVaultContext = taskType === 'counter-brief' ? '' : (hasLawyerReference ? vaultContext : '');
          // counter-brief stage 2 has already applied validated, in-place substitutions
          // to the original lawyer template. A generative review here would rewrite it
          // and defeat the sentence/paragraph preservation contract. Keep it byte-for-byte.
          const reviewedDocument = taskType === 'counter-brief'
            ? proposedDocument
            : (await reviewLegalDocument(proposedDocument, lastGeminiConnection || undefined, reviewVaultContext, processStartedAt + 280_000)).document.trim();
          const strategy = firstStageText.match(/\[\[AMIN_STRATEGY\]\][\s\S]*?\[\[\/AMIN_STRATEGY\]\]/)?.[0] || '';
          fullText = `${strategy ? strategy + '\n\n' : ''}[[AMIN_DOCUMENT]]\n${reviewedDocument}\n[[/AMIN_DOCUMENT]]`;
          console.info('[legal-review] completed', { jobId, taskType, durationMs: Date.now() - reviewStartedAt, originalCharacters, reviewedCharacters: reviewedDocument.length, firstStageCharacters: firstStageText.length });
          await patchJob(jobId, userId, { error: null });
        } catch (reviewError: any) {
          console.warn('[legal-review] failed', { jobId, taskType, durationMs: Date.now() - reviewStartedAt, error: safeDiagnosticMessage(reviewError?.message || reviewError) });
          reviewFailed = true;
          streamError = 'تعذر إكمال مراجعة المستند وتعديله في الجولة الثانية. احتُفظ بالتقرير والمرحلة الأولى ولم يُعتمد مستند غير مكتمل.';
        }
      } else if (!isDeconstructionReport) {
        reviewFailed = true;
        streamError = 'لم يُعثر على متن المستند المحدد بعلامات المرحلة الأولى؛ لم يُرسل التقرير أو النص المختلط إلى المراجعة الثانية.';
      }
    }

    if (fakeRes.statusCode >= 400 || streamError || !fullText.trim()) {
      const error = streamError || `تعذر إكمال المهمة (HTTP ${fakeRes.statusCode}).`;
      const durableFailureText = fullText.trim() ? fullText : (taskType === 'counter-brief' && draftingStage === 'template' ? String(payload._resumePartialText || '') : fullText);
      phase = 'persist-handler-failure';
      if (taskType === 'counter-brief' && !reviewFailed && await retryDeadlineDraftingJob(jobId, userId, payload, fullText, error)) return;
      if (taskType === 'deconstruct' && await retryDeadlineDeconstructionJob(jobId, userId, payload, fullText, error)) return;
      console.error('AI job handler returned failure:', JSON.stringify({ jobId, taskType, phase, statusCode: fakeRes.statusCode, error: safeDiagnosticMessage(error), hasPartialResult: Boolean(fullText.trim()) }));
      if (taskType === 'ocr') {
        if (await retryTransientOcrJob(jobId, userId, payload, fullText, error)) return;
        const finalized = await finalizeOcrJob(jobId, userId, {
          status: 'failed', error, partial_result: fullText, payload: {}, completed_at: new Date().toISOString(),
        });
        if (!finalized) return;
      } else {
        await patchJob(jobId, userId, { status: 'failed', error, partial_result: durableFailureText, payload: taskType === 'counter-brief' ? payload : {} });
      }
      await sendCompletionPush(userId, jobId, taskType, 'failed', payload.fileName || '');
      return;
    }
    if (taskType === 'counter-brief' && (draftingStage !== 'review' || payload._draftingTemplateApplied !== '1')) {
      const message = 'لم تكتمل مرحلة تطبيق نموذج الخزنة والتحقق منه؛ لم يُسلّم أي مستند نهائي.';
      await patchJob(jobId, userId, { status: 'failed', error: message, partial_result: fullText, payload, completed_at: new Date().toISOString() });
      await sendCompletionPush(userId, jobId, taskType, 'failed', payload.fileName || '');
      return;
    }
    phase = 'persist-success';
    const completedAt = new Date().toISOString();
    const completionValues = {
      status: 'completed',
      result: fullText,
      partial_result: fullText,
      payload: {},
      error: null,
      completed_at: completedAt,
    };
    if (taskType === 'ocr') {
      const finalized = await finalizeOcrJob(jobId, userId, completionValues);
      if (!finalized) return;
    } else {
      await patchJob(jobId, userId, completionValues);
    }
    await sendCompletionPush(userId, jobId, taskType, 'completed', payload.fileName || '');
  } catch (err: any) {
    if (taskType === 'ocr' && await isUserCancelledOcrJob(jobId, userId)) return;
    await pendingWrite.catch(() => {});
    const message = String(err?.message || 'تعذر إكمال العملية.').slice(0, 1000);
    console.error('AI job processing failed:', JSON.stringify({ jobId, taskType, phase, error: safeDiagnosticMessage(message), hasPartialResult: Boolean(fullText.trim()) }));
    try {
      phase = 'persist-caught-failure';
      if (taskType === 'counter-brief' && await retryDeadlineDraftingJob(jobId, userId, payload, fullText, message)) return;
      if (taskType === 'deconstruct' && await retryDeadlineDeconstructionJob(jobId, userId, payload, fullText, message)) return;
      if (taskType === 'ocr') {
        if (await retryTransientOcrJob(jobId, userId, payload, fullText, message)) return;
        const finalized = await finalizeOcrJob(jobId, userId, {
          status: 'failed', error: message, partial_result: fullText, payload: {}, completed_at: new Date().toISOString(),
        });
        if (!finalized) return;
      } else {
        const durableFailureText = fullText.trim() ? fullText : (taskType === 'counter-brief' && draftingStage === 'template' ? String(payload._resumePartialText || '') : fullText);
        await patchJob(jobId, userId, { status: 'failed', error: message, partial_result: durableFailureText, payload: taskType === 'counter-brief' ? payload : {} });
      }
      await sendCompletionPush(userId, jobId, taskType, 'failed', payload.fileName || '');
    } catch (persistError: any) {
      console.error('AI job failure could not be persisted:', JSON.stringify({ jobId, taskType, phase, error: safeDiagnosticMessage(persistError?.message || persistError) }));
    }
  } finally {
    clearInterval(heartbeat);
    // Advance image OCR batches on the server; this continues even after the browser closes.
    if (taskType === 'ocr' && /^[0-9a-f-]{36}$/i.test(String(payload.nextJobId || ''))) {
      try {
        const finished = await loadQueueJob(jobId);
        if (finished && ['completed', 'failed'].includes(String(finished.status))) {
          let queued = false;
          for (let attempt = 0; attempt < 4 && !queued; attempt += 1) {
            try {
              await send('amin-ai-jobs', { jobId: String(payload.nextJobId) });
              queued = true;
            } catch (queueError: any) {
              if (attempt === 3) throw queueError;
              await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
            }
          }
        }
      } catch (advanceError: any) {
        // The current OCR result is already safely stored; leave diagnostics for
        // the next status check rather than converting a completed OCR into failure.
        console.error('Could not advance the sequential OCR image queue:', safeDiagnosticMessage(advanceError?.message || advanceError));
      }
    }
    if (taskType === 'ocr' && payload.storagePath) {
      // Keep the original upload while a transient failure has re-queued this job.
      const latest = await loadQueueJob(jobId).catch(() => null);
      if (latest && ['completed', 'failed'].includes(String(latest.status))) {
        await deleteOcrObject(payload.storagePath).catch((error: any) => {
          console.warn('Temporary OCR file cleanup skipped:', safeDiagnosticMessage(error?.message || error));
        });
      }
    }
  }
}

export default async function handler(req: any, res: any) {
  try {
    if (req.method === 'GET' && String(req?.query?.action || '') === 'worker') {
      return await handleWorkerRequest(req, res);
    }

    if (req.method === 'POST') {
      const requestBody = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
      if (requestBody?.action === 'subscribe-push') {
        const session = requireSession(req);
        await savePushSubscription(session.userId, requestBody.subscription);
        return res.status(200).json({ subscribed: true });
      }
      const { session } = await requireActiveSession(req);
      if (requestBody?.action === 'enqueue-ocr-batch') {
        const rawIds = Array.isArray(requestBody?.jobIds) ? requestBody.jobIds : [];
        const jobIds = rawIds.map((value: unknown) => String(value || '').trim());
        if (!jobIds.length || jobIds.length > 100 || jobIds.some((id: string) => !/^[0-9a-f-]{36}$/i.test(id)) || new Set(jobIds).size !== jobIds.length) {
          return res.status(400).json({ error: 'قائمة مهام الصور غير صالحة.' });
        }

        const jobs: any[] = [];
        const missingJobIds: string[] = [];
        for (const id of jobIds) {
          const job = await loadQueueJob(id);
          // A local IndexedDB record can outlive a server insert that never
          // committed. Let the client restore the original blob and recreate
          // this same idempotent job instead of aborting the entire image batch.
          if (!job) {
            missingJobIds.push(id);
            continue;
          }
          if (job.user_id !== session.userId || job.task_type !== 'ocr') {
            return res.status(404).json({ error: 'إحدى مهام الصور لا تخص هذا الحساب أو ليست مهمة OCR.' });
          }
          if (job.status === 'failed' || job.status === 'completed') continue;
          if (!['queued', 'running'].includes(String(job.status))) {
            return res.status(409).json({ error: 'إحدى مهام الصور ليست جاهزة للتشغيل.' });
          }
          jobs.push(job);
        }

        // A running first job already owns the batch chain written before its
        // first delivery. Do not dispatch later images concurrently on refresh.
        if (jobs.some((job) => job.status === 'running')) {
          return res.status(202).json({ queued: true, alreadyRunning: true, count: jobIds.length });
        }

        const queuedJobs = jobs.filter((job) => job.status === 'queued');
        for (let index = 0; index < queuedJobs.length; index += 1) {
          const payload = toPayload(queuedJobs[index].payload);
          const nextJobId = queuedJobs[index + 1]?.id;
          if (nextJobId) payload.nextJobId = nextJobId;
          else delete payload.nextJobId;
          const updated = await neonJobStore(
            `${JOB_TABLE}?id=eq.${encodeURIComponent(queuedJobs[index].id)}&user_id=eq.${encodeURIComponent(session.userId)}&task_type=eq.ocr&status=eq.queued`,
            {
              method: 'PATCH',
              headers: { Prefer: 'return=minimal' },
              body: JSON.stringify({ payload, updated_at: new Date().toISOString() }),
            },
          );
          if (!updated.ok) throw new Error('تعذر ربط مهام الصور بالتتابع على الخادم.');
        }

        if (queuedJobs.length) {
          await send('amin-ai-jobs', { jobId: queuedJobs[0].id });
        }
        return res.status(202).json({
          queued: true,
          count: jobIds.length,
          started: queuedJobs.length > 0,
          missingJobIds,
        });
      }
      if (requestBody?.action === 'cancel-ocr') {
        const jobId = String(requestBody?.jobId || '').trim();
        if (!/^[0-9a-f-]{36}$/i.test(jobId)) return res.status(400).json({ error: 'معرّف المهمة غير صالح.' });
        const cancelled = await neonJobStore(
          `${JOB_TABLE}?id=eq.${encodeURIComponent(jobId)}&user_id=eq.${encodeURIComponent(session.userId)}&task_type=eq.ocr&status=not.in.(completed,failed)`,
          {
            method: 'PATCH',
            headers: { Prefer: 'return=representation' },
            body: JSON.stringify({
              status: 'failed',
              error: USER_CANCELLED_OCR_MESSAGE,
              payload: {},
              updated_at: new Date().toISOString(),
              completed_at: new Date().toISOString(),
            }),
          },
        );
        if (!cancelled.ok) return res.status(503).json({ error: 'تعذر إلغاء مهمة OCR على الخادم.' });
        const changedRows = await cancelled.json().catch(() => []);
        if (Array.isArray(changedRows) && changedRows.length) return res.status(200).json({ cancelled: true });
        const existingResponse = await neonJobStore(
          `${JOB_TABLE}?select=status,error&id=eq.${encodeURIComponent(jobId)}&user_id=eq.${encodeURIComponent(session.userId)}&task_type=eq.ocr&limit=1`,
        );
        if (!existingResponse.ok) return res.status(503).json({ error: 'تعذر التحقق من حالة مهمة OCR.' });
        const existingRows = await existingResponse.json();
        const existing = Array.isArray(existingRows) ? existingRows[0] : null;
        if (!existing) return res.status(404).json({ error: 'لم يتم العثور على مهمة OCR لهذا الحساب.' });
        return res.status(200).json({
          cancelled: existing.status === 'failed' && existing.error === USER_CANCELLED_OCR_MESSAGE,
          status: existing.status,
        });
      }
      const taskType = String(requestBody?.taskType || 'counter-brief');
      const incomingPayload = requestBody?.payload || requestBody;
      // A missing draft row can be recreated after a browser/network interruption.
      // Seed the new durable row with the already-generated text so resuming the
      // same job never discards the partial Gemini output.
      const initialPartialResult = taskType !== 'ocr' && typeof incomingPayload?._resumePartialText === 'string'
        ? incomingPayload._resumePartialText
        : '';
      if (initialPartialResult) limitBodyString(initialPartialResult, MAX_FACTS, 'النص الجزئي المحفوظ');
      const safeInput = incomingPayload && typeof incomingPayload === 'object' ? { ...incomingPayload } : incomingPayload;
      if (safeInput && typeof safeInput === 'object') delete safeInput._resumePartialText;
      const payload = safePayload(safeInput, taskType);
      
      scheduleBackground((async () => {
        try {
          await neonJobStore(`${JOB_TABLE}?task_type=neq.ocr&status=in.(completed,failed)&created_at=lt.${encodeURIComponent(new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString())}`, { method: 'DELETE' });
        } catch {}
      })());

      const requestedId = String(requestBody?.jobId || '').trim();
      const id = /^[0-9a-f-]{36}$/i.test(requestedId) ? requestedId : crypto.randomUUID();
      if (taskType === 'ocr' && payload.storagePath && !payload.storagePath.startsWith(`ocr/${id}/`)) {
        return res.status(403).json({ error: 'ملف OCR لا يخص جلسة الحساب الحالية.' });
      }
      // Keep the stored task_type compatible with existing production DB constraints.
      // The actual handler for legal chat is recorded in payload._actualTaskType.
      const storedTaskType = taskType === 'legal-chat' ? 'refine' : taskType;
      const insert = await neonJobStore(JOB_TABLE, {
        method: 'POST',
        headers: { Prefer: 'return=minimal' },
        signal: AbortSignal.timeout(taskType === 'ocr' ? 60_000 : 10_000),
        body: JSON.stringify({
          id,
          user_id: session.userId,
          task_type: storedTaskType,
          status: 'queued',
          payload,
          partial_result: initialPartialResult,
          result: '',
          error: null,
        }),
      });
      if (taskType === 'ocr' && payload.storagePath) { const sql=getNeonSql(); await sql`UPDATE app_private_files SET job_id=${id},updated_at=now() WHERE owner_id=${session.userId} AND blob_pathname=${payload.storagePath}`; }
      if (!insert.ok) {
        const existingRes = await neonJobStore(`${JOB_TABLE}?select=id,status&id=eq.${encodeURIComponent(id)}&user_id=eq.${encodeURIComponent(session.userId)}&limit=1`);
        if (existingRes.ok) {
          const existingRows = await existingRes.json();
          const existing = Array.isArray(existingRows) ? existingRows[0] : null;
          if (existing?.id) {
            if (existing.status === 'queued' && requestBody?.deferQueue !== true) {
              await enqueueDurableAiJob(existing.id);
            }
            return res.status(202).json({ jobId: existing.id, status: existing.status || 'queued' });
          }
        }
        return res.status(503).json({ error: 'تعذر حفظ مهمة الصياغة على الخادم.' });
      }

      try {
        if (requestBody?.deferQueue !== true) {
          // Every saved task, including image and PDF OCR, enters the same durable queue.
          await enqueueDurableAiJob(id);
        }
      } catch (queueError: any) {
        const queueMessage = String((queueError as any)?.message || 'تعذر إدخال المهمة إلى الطابور الدائم.').slice(0, 500);
        await patchJob(id, session.userId, {
          status: 'failed',
          error: queueMessage,
          payload: {},
          completed_at: new Date().toISOString(),
        });
        throw new Error(queueMessage);
      }
      return res.status(202).json({ jobId: id, status: 'queued' });
    }

    if (req.method === 'GET') {
      const session = requireSession(req);
      if (String(req?.query?.action || '') === 'push-public-key') {
        const publicKey = (process.env.VAPID_PUBLIC_KEY || '').trim();
        // A public key alone is not enough: the server must also be able to send.
        if (!publicKey || !configureWebPush()) {
          return res.status(503).json({ error: 'إعدادات إرسال الإشعارات غير مكتملة أو غير صالحة على الخادم (VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT).' });
        }
        return res.status(200).json({ publicKey });
      }
      const id = String(req?.query?.id || '').trim();
      if (!/^[0-9a-f-]{36}$/i.test(id)) return res.status(400).json({ error: 'معرّف المهمة غير صالح.' });
      const jobPath = `${JOB_TABLE}?select=id,status,payload,partial_result,result,error,created_at,updated_at,completed_at&id=eq.${encodeURIComponent(id)}&user_id=eq.${encodeURIComponent(session.userId)}&limit=1`;
      const result = await neonJobStore(jobPath);
      if (!result.ok) return res.status(503).json({ error: 'تعذر استرجاع حالة المهمة.' });
      const rows = await result.json();
      let job = Array.isArray(rows) ? rows[0] : null;
      if (!job) return res.status(404).json({ error: 'لم يتم العثور على المهمة.' });

      const lastActivityAt = Date.parse(String(job.updated_at || job.created_at || ''));

      // A queued row can outlive a lost/undelivered queue message. Re-publish it
      // after 60 seconds using a conditional timestamp claim, so polling can
      // repair a stalled queue without creating a second generation job.
      const queuedPayload = job.payload && typeof job.payload === 'object' ? job.payload : {};
      const deconstructRetryAt = Number(queuedPayload._deconstructRetryAt || 0);
      const draftingRetryAt = Number(queuedPayload._draftingRetryAt || 0);
      const waitingForDeconstructionQuotaReset = job.task_type === 'deconstruct' && Number.isFinite(deconstructRetryAt) && deconstructRetryAt > Date.now();
      const waitingForDraftingQuotaReset = job.task_type === 'counter-brief' && Number.isFinite(draftingRetryAt) && draftingRetryAt > Date.now();
      if (job.status === 'queued' && !waitingForDeconstructionQuotaReset && !waitingForDraftingQuotaReset && Number.isFinite(lastActivityAt) && Date.now() - lastActivityAt >= 60_000) {
        const queuedAgain = await neonJobStore(
          `${JOB_TABLE}?id=eq.${encodeURIComponent(id)}&user_id=eq.${encodeURIComponent(session.userId)}&status=eq.queued&updated_at=lt.${encodeURIComponent(new Date(Date.now() - 60_000).toISOString())}`,
          {
            method: 'PATCH',
            headers: { Prefer: 'return=representation' },
            body: JSON.stringify({ updated_at: new Date().toISOString() }),
          },
        );
        if (queuedAgain.ok) {
          const changedRows = await queuedAgain.json().catch(() => []);
          if (Array.isArray(changedRows) && changedRows.length) {
            await enqueueDurableAiJob(id).catch((error) => {
              console.warn('Queued AI job redelivery deferred:', safeDiagnosticMessage((error as any)?.message || error));
            });
          }
        }
      }

      if (job.status === 'running' && Number.isFinite(lastActivityAt) && Date.now() - lastActivityAt >= JOB_STALE_TIMEOUT_MS) {
        // Do not convert an interrupted background task into a terminal failure.
        // Return it to the durable queue so the same stored payload can resume.
        try {
          const requeued = await neonJobStore(
            `${JOB_TABLE}?id=eq.${encodeURIComponent(id)}&user_id=eq.${encodeURIComponent(session.userId)}&status=eq.running&updated_at=lt.${encodeURIComponent(new Date(Date.now() - JOB_STALE_TIMEOUT_MS).toISOString())}`,
            {
              method: 'PATCH',
              headers: { Prefer: 'return=representation' },
              body: JSON.stringify({ status: 'queued', error: null, updated_at: new Date().toISOString() }),
            },
          );
          const changedRows = requeued.ok ? await requeued.json() : [];
          if (Array.isArray(changedRows) && changedRows.length) {
            await enqueueDurableAiJob(id);
          }
          const refreshed = await neonJobStore(jobPath);
          const refreshedRows = await refreshed.json();
          job = Array.isArray(refreshedRows) ? refreshedRows[0] : job;
        } catch (recoveryError: any) {
          console.warn('Stale AI job recovery deferred:', safeDiagnosticMessage(recoveryError?.message || recoveryError));
        }
      }
      const counterBriefStage = String(job?.payload?._draftingPipelineStage || 'draft');
      const canExposeCounterBriefPartial = job.task_type !== 'counter-brief' || counterBriefStage === 'review';
      return res.status(200).json({
        jobId: job.id,
        status: job.status,
        stage: job.status === 'running' && job.error === 'legal-review' ? 'reviewing' : (job.status === 'running' ? 'drafting' : job.status),
        // Never expose the free-draft checkpoint as a user-facing counter-brief result.
        // The partial document becomes visible only after the vault stage has completed.
        partialResult: canExposeCounterBriefPartial ? (job.partial_result || '') : '',
        result: job.result || '',
        error: job.error || null,
        updatedAt: job.updated_at || null,
        completedAt: job.completed_at || null,
      });
    }

    return res.status(405).json({ error: 'Method Not Allowed' });
  } catch (err: any) {
    const statusCode = Number(err?.statusCode);
    const status = Number.isInteger(statusCode) && statusCode >= 400 && statusCode < 600 ? statusCode : 500;
    return res.status(status).json({ error: err?.message || 'تعذر معالجة الطلب.' });
  }
}
