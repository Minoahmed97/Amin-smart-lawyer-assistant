import counterBriefHandler from './counter-brief.ts';
import deconstructHandler from './deconstruct.ts';
import qualifyHandler from './qualify.ts';
import refineHandler from './refine.ts';
import ocrHandler from '../ocr.ts';
import { requireActiveSession } from '../auth.ts';

const handlers: Record<string, (req: any, res: any) => any> = {
  'counter-brief': counterBriefHandler,
  deconstruct: deconstructHandler,
  qualify: qualifyHandler,
  refine: refineHandler,
  ocr: ocrHandler,
};

function parseEventLine(line: string): any {
  const value = line.trim().startsWith('data:') ? line.trim().slice(5).trim() : line.trim();
  if (!value) return null;
  try { return JSON.parse(value); } catch { return null; }
}

/**
 * Workflow-owned task execution: Vercel Workflow retains the temporary run
 * state and progress while the app mirrors inputs/checkpoints/results locally.
 * This handler performs one bounded step and creates no Supabase rows/files.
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
  const taskDeadlineAt = Date.now() + 270000;
  // Keep each Workflow step below Vercel's 300s function ceiling while giving
  // long legal drafting up to 255s. This test bypasses the separate review gate.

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
  sendEvent({ type: 'start' });
  const heartbeat = setInterval(() => sendEvent({ type: 'keepalive' }), 5000);

  const incomingPartial = typeof body._resumePartialText === 'string' ? body._resumePartialText : '';
  let rawText = incomingPartial;
  let lastCheckpointText = incomingPartial;
  let currentStage = 'drafting';
  let handlerError = '';
  let handlerJson: any = null;
  let statusCode = 200;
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
      },
    };
    await taskHandler(fakeReq, fakeRes);
    if (statusCode >= 400 || handlerError) throw Object.assign(new Error(handlerError || 'تعذر تنفيذ المهمة.'), { statusCode });
    if (!rawText.trim() && typeof handlerJson?.text === 'string') rawText = handlerJson.text;
    if (!rawText.trim() && typeof handlerJson?.result === 'string') rawText = handlerJson.result;
    if (!rawText.trim()) throw new Error('لم تُنتج المهمة نتيجة صالحة.');

    // Test mode: expose the generated text directly. No reference matching,
    // document-tag extraction, or separate legal-review stage can block it.
    const finalText = typeof handlerJson?.text === 'string' && handlerJson.text.trim() ? handlerJson.text.trim() : rawText;
    sendEvent({ type: 'chunk', text: finalText });
    sendEvent({ type: 'done' });
    return res.end();
  } catch (error: any) {
    const message = String(error?.message || 'تعذر إكمال المهمة.').slice(0, 900);
    if (rawText.trim()) sendCheckpoint(rawText, 'drafting');
    sendEvent({ type: 'error', error: message, statusCode: Number(error?.statusCode || error?.status || statusCode) || undefined });
    return res.end();
  } finally {
    clearInterval(heartbeat);
  }
}
