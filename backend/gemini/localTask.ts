import counterBriefHandler from './counter-brief.ts';
import deconstructHandler from './deconstruct.ts';
import qualifyHandler from './qualify.ts';
import refineHandler from './refine.ts';
import { reviewLegalDocument } from './legal-statute-verifier.ts';
import { requireActiveSession, enforceAiCooldown } from '../auth.ts';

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
  sendEvent({ type: 'start' });
  const heartbeat = setInterval(() => sendEvent({ type: 'keepalive' }), 5000);

  let rawText = typeof body._resumePartialText === 'string' ? body._resumePartialText : '';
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
          if (rawText.length - checkpointLength >= 600) {
            checkpointLength = rawText.length;
            sendEvent({ type: 'checkpoint', text: rawText, stage: currentStage });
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
      sendEvent({ type: 'checkpoint', text: rawText, stage: currentStage });
      const proposedDocument = isDeconstructionReport
        ? rawText.match(/\[\[AMIN_PROPOSED_DOCUMENT\]\]([\s\S]*?)\[\[\/AMIN_PROPOSED_DOCUMENT\]\]/)?.[1]?.trim() || ''
        : rawText.match(/\[\[AMIN_DOCUMENT\]\]([\s\S]*?)\[\[\/AMIN_DOCUMENT\]\]/)?.[1]?.trim() || '';
      if (proposedDocument) {
        sendEvent({ type: 'stage', stage: 'reviewing' });
        const vaultContext = String(body.vaultContext || '');
        const hasLawyerReference = vaultContext.includes('[النموذج المرجعي المختار') && vaultContext.includes('[بصمة أسلوب المحامي — مرجع فعلي');
        const review = await reviewLegalDocument(proposedDocument, lastGeminiConnection || undefined, hasLawyerReference ? vaultContext : '', Math.min(Date.now() + 90000, taskDeadlineAt - 10000));
        const reviewedDocument = String(review?.document || '').trim();
        if (!reviewedDocument) throw new Error('لم تُرجع مراجعة المستند نصاً صالحاً؛ احتُفظ بالمسودة محلياً ولم يُعتمد مستند غير مكتمل.');
        const strategy = rawText.match(/\[\[AMIN_STRATEGY\]\][\s\S]*?\[\[\/AMIN_STRATEGY\]\]/)?.[0] || '';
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
    // Always retain the latest generated text in the browser before reporting failure.
    if (rawText.trim()) sendEvent({ type: 'checkpoint', text: rawText, stage: currentStage });
    sendEvent({ type: 'error', error: message });
    return res.end();
  } finally {
    clearInterval(heartbeat);
  }
}
