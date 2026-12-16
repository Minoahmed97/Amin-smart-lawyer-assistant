import counterBriefHandler from './counter-brief.ts';
import deconstructHandler from './deconstruct.ts';
import qualifyHandler from './qualify.ts';
import refineHandler from './refine.ts';
import { reviewLegalDocument } from './legal-statute-verifier.ts';
import { requireActiveSession, enforceAiCooldown } from '../auth.ts';

const REVIEW_CHECKPOINT_PREFIX = '__AMIN_REVIEW_CHECKPOINT_V1__';

const handlers: Record<string, (req: any, res: any) => any> = {
  'counter-brief': counterBriefHandler,
  deconstruct: deconstructHandler,
  qualify: qualifyHandler,
  refine: refineHandler,
};

function parseEventLine(line: string): any {
  const value = line.trim().startsWith('data:') ? line.trim().slice(5).trim() : line.trim();
  if (!value) return null;
  try { return JSON.parse(value); } catch { return null; }
}

/**
 * Browser-owned task execution: the browser retains payloads/checkpoints in
 * IndexedDB/localStorage. This endpoint only proxies one active request to
 * Gemini and never creates a durable job row, queue message, or file upload.
 */
export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method Not Allowed' });
  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { body = {}; }
  }
  body = body && typeof body === 'object' ? body : {};
  const taskType = String(body.taskType || '').trim();
  const taskHandler = handlers[taskType];
  if (!taskHandler) return res.status(400).json({ error: 'نوع المهمة المحلية غير مدعوم.' });
  await requireActiveSession(req);
  const resumeAtReview = body._resumeStage === 'reviewing' && ['counter-brief', 'deconstruct'].includes(taskType);
  const taskDeadlineAt = Date.now() + 200000;
  // Keep the whole browser-owned request below Vercel's 300s function ceiling.
  // Drafting receives up to 190s; the legal review stage retains a separate 90s budget.

  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const sendEvent = (event: Record<string, unknown>) => {
    if (!res.writableEnded) res.write(JSON.stringify(event) + '\n');
  };
  const sendCheckpoint = (text: string, stage: string) => {
    lastCheckpointText = text;
    sendEvent({ type: 'checkpoint', text, stage });
  };
  const makeReviewCheckpoint = (documentText: string, state: { reviewedChunks: string[]; nextIndex: number }) =>
    REVIEW_CHECKPOINT_PREFIX + JSON.stringify({ version: 1, documentText, reviewedChunks: state.reviewedChunks, nextIndex: state.nextIndex });
  const extractReviewDocument = (text: string): string => {
    const tagged = text.match(/\[\[\s*AMIN_DOCUMENT\s*\]\]([\s\S]*?)(?:\[\[\s*\/AMIN_DOCUMENT\s*\]\]|$)/i);
    if (tagged?.[1]?.trim()) return tagged[1].trim();
    // The internal completion marker is verified by generateDeepLegalResponse.
    // If the model omitted document tags, accept only the section after the
    // mandatory strategy closing tag, never an arbitrary preamble.
    const strategyEnd = /\[\[\s*\/AMIN_STRATEGY\s*\]\]/i.exec(text);
    if (strategyEnd && strategyEnd.index >= 0) {
      const candidate = text.slice(strategyEnd.index + strategyEnd[0].length)
        .replace(/^\s*\[\[\s*AMIN_DOCUMENT\s*\]\]/i, '')
        .replace(/\[\[\s*\/AMIN_DOCUMENT\s*\]\]\s*$/i, '')
        .trim();
      if (candidate.length >= 120) return candidate;
    }
    return '';
  };

  sendEvent({ type: 'start' });
  const heartbeat = setInterval(() => sendEvent({ type: 'keepalive' }), 5000);

  const incomingPartial = typeof body._resumePartialText === 'string' ? body._resumePartialText : '';
  let rawText = incomingPartial;
  let reviewResumeState: { reviewedChunks: string[]; nextIndex: number } | null = null;
  let lastCheckpointText = incomingPartial;
  if (resumeAtReview && incomingPartial.startsWith(REVIEW_CHECKPOINT_PREFIX)) {
    try {
      const saved = JSON.parse(incomingPartial.slice(REVIEW_CHECKPOINT_PREFIX.length));
      if (saved?.version === 1 && typeof saved.documentText === 'string' && Array.isArray(saved.reviewedChunks)) {
        rawText = saved.documentText;
        reviewResumeState = {
          reviewedChunks: saved.reviewedChunks.filter((item: unknown) => typeof item === 'string'),
          nextIndex: Math.max(0, Number(saved.nextIndex) || 0),
        };
      }
    } catch {
      // Preserve the raw checkpoint; normal validation below refuses an unreadable review state.
    }
  }
  let currentStage = resumeAtReview ? 'reviewing' : 'drafting';
  let handlerError = '';
  let handlerJson: any = null;
  let statusCode = 200;
  let lastGeminiConnection: { key: string; model: string } | null = null;
  let checkpointLength = rawText.length;

  const fakeRes: any = {
    statusCode: 200,
    headersSent: false,
    writableEnded: false,
    setHeader() { return this; },
    flushHeaders() { this.headersSent = true; },
    status(code: number) { this.statusCode = code; statusCode = code; return this; },
    json(value: any) {
      this.headersSent = true;
      handlerJson = value;
      if (value?.error) handlerError = String(value.error);
      this.end();
      return this;
    },
    write(value: string) {
      this.headersSent = true;
      for (const line of String(value).split(/\r?\n/).filter(Boolean)) {
        const event = parseEventLine(line);
        if (!event) continue;
        if (event.type === 'chunk' && typeof event.text === 'string') {
          rawText += event.text;
          // Persist the very first generated text immediately, then checkpoint
          // frequently. A mobile stream can disappear before 600 characters;
          // without this early checkpoint the browser would have nothing to resume.
          if (checkpointLength === 0 || rawText.length - checkpointLength >= 128) {
            checkpointLength = rawText.length;
            sendCheckpoint(rawText, currentStage);
          }
        } else if (event.type === 'error') {
          handlerError = String(event.error || 'فشلت المهمة.');
        }
      }
      return true;
    },
    end() { this.writableEnded = true; return this; },
  };

  try {
    if (!resumeAtReview) {
      const fakeReq = {
        ...req,
        // Preserve the original authenticated request headers explicitly.
        // The spread above is not a reliable way to copy IncomingMessage accessors;
        // downstream AI handlers re-check the session and consumeOperation(req).
        headers: req.headers,
        method: 'POST',
        body: {
          ...body,
          stream: true,
          _workerDeadlineAt: taskDeadlineAt,
          _onGeminiConnection: (key: string, model: string) => {
            if (key && model) lastGeminiConnection = { key, model };
          },
        },
      };
      await taskHandler(fakeReq, fakeRes);
      if (statusCode >= 400 || handlerError) throw Object.assign(new Error(handlerError || 'تعذر تنفيذ المهمة.'), { statusCode });
      if (!rawText.trim() && typeof handlerJson?.result === 'string') rawText = handlerJson.result;
    } else {
      await enforceAiCooldown(req);
    }
    if (!rawText.trim()) throw new Error('لم تُنتج المهمة نتيجة صالحة.');

    const isReply = taskType === 'deconstruct' && body.taskMode === 'reply';
    const isDeconstructionReport = taskType === 'deconstruct' && body.taskMode !== 'reply' && body.taskMode !== 'drafting';
    const shouldReview = taskType === 'counter-brief' || isReply || isDeconstructionReport;
    let finalText = rawText;

    if (shouldReview) {
      currentStage = 'reviewing';
      const initialReviewState = reviewResumeState || { reviewedChunks: [], nextIndex: 0 };
      sendCheckpoint(makeReviewCheckpoint(rawText, initialReviewState), currentStage);
      // End the drafting HTTP request before legal review. The browser starts
      // a fresh short request for each review segment, avoiding long mobile streams.
      if (!resumeAtReview) {
        sendEvent({ type: 'review-required', text: lastCheckpointText, stage: 'reviewing' });
        sendEvent({ type: 'done' });
        return res.end();
      }
      const proposedDocument = isDeconstructionReport
        ? rawText.match(/\[\[AMIN_PROPOSED_DOCUMENT\]\]([\s\S]*?)\[\[\/AMIN_PROPOSED_DOCUMENT\]\]/)?.[1]?.trim() || ''
        : extractReviewDocument(rawText);
      if (proposedDocument) {
        sendEvent({ type: 'stage', stage: 'reviewing' });
        const vaultContext = String(body.vaultContext || '');
        const hasLawyerReference = vaultContext.includes('[النموذج المرجعي المختار') && vaultContext.includes('[بصمة أسلوب المحامي — مرجع فعلي');
        const review = await reviewLegalDocument(
          proposedDocument,
          lastGeminiConnection || undefined,
          hasLawyerReference ? vaultContext : '',
          Math.min(Date.now() + 90000, taskDeadlineAt - 10000),
          {
            reviewedChunks: initialReviewState.reviewedChunks,
            nextIndex: initialReviewState.nextIndex,
            maxSegmentsPerCall: 1,
            onCheckpoint: (state) => sendCheckpoint(makeReviewCheckpoint(rawText, state), 'reviewing'),
          },
        );
        if (review?.complete === false) {
          sendEvent({ type: 'review-required', text: lastCheckpointText, stage: 'reviewing' });
          sendEvent({ type: 'done' });
          return res.end();
        }
        const reviewedDocument = String(review?.document || '').trim();
        if (!reviewedDocument) throw new Error('لم تُرجع مراجعة المستند نصاً صالحاً؛ احتُفظ بالمسودة محلياً ولم يُعتمد مستند غير مكتمل.');
        const strategy = rawText.match(/\[\[\s*AMIN_STRATEGY\s*\]\][\s\S]*?\[\[\s*\/AMIN_STRATEGY\s*\]\]/i)?.[0] || '';
        finalText = (strategy ? strategy + '\n\n' : '') + '[[AMIN_DOCUMENT]]\n' + reviewedDocument + '\n[[/AMIN_DOCUMENT]]';
      } else if (!isDeconstructionReport) {
        throw new Error('لم يُعثر على متن المستند المحدد بعلامات المراجعة؛ احتُفظ بالمسودة محلياً ولم يُعتمد نص غير مكتمل.');
      }
    }

    sendEvent({ type: 'chunk', text: finalText });
    sendEvent({ type: 'done' });
    return res.end();
  } catch (error: any) {
    const message = String(error?.message || 'تعذر إكمال المهمة.').slice(0, 900);
    // Preserve review progress as a resumable checkpoint, not just the first-pass draft.
    const checkpointToKeep = currentStage === 'reviewing' ? lastCheckpointText : rawText;
    if (checkpointToKeep.trim()) sendCheckpoint(checkpointToKeep, currentStage);
    sendEvent({ type: 'error', error: message });
    return res.end();
  } finally {
    clearInterval(heartbeat);
  }
}
