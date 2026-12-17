import { createSession } from "../backend/auth.ts";
import { getWritable, sleep } from "workflow";
import localTaskHandler from "../backend/gemini/localTask.ts";

type LegalTaskInput = {
  userId: string;
  username: string;
  taskType: string;
  payload: Record<string, any>;
};

type TaskStepResult = {
  result?: string;
  partial?: string;
  stage?: string;
  error?: string;
  statusCode?: number;
};

const MAX_PROVIDER_ATTEMPTS = 3;

function getFailureStatus(error: string, statusCode?: number): number {
  if (Number.isInteger(statusCode) && Number(statusCode) >= 400) return Number(statusCode);
  const match = String(error || "").match(/(?:HTTP|status|code|\()\s*(401|403|408|429|500|502|503|504)\b/i);
  return match ? Number(match[1]) : 0;
}

function isRetryableProviderFailure(outcome: TaskStepResult): boolean {
  const message = String(outcome.error || "").toLowerCase();
  const status = getFailureStatus(message, outcome.statusCode);
  if (status === 401 || status === 403) return false;
  if ([408, 429, 500, 502, 503, 504].includes(status)) return true;
  return /network error|failed to fetch|fetch failed|econnreset|econnrefused|socket hang up|timed out|timeout|temporarily unavailable|high demand|service unavailable|deadline expired|انتهت المهلة|تعذر الاتصال بنماذج|انقطع الاتصال/i.test(message);
}

async function executeLegalTaskStep(
  userId: string,
  username: string,
  taskType: string,
  payload: Record<string, any>,
): Promise<TaskStepResult> {
  "use step";

  const token = createSession(userId, username, 10 * 60 * 1000);
  const req: any = {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body: { ...payload, taskType, stream: true },
  };
  const events: any[] = [];
  const progressWriter = getWritable<any>({ namespace: "progress" }).getWriter();
  let progressWrites = Promise.resolve();
  const publishProgress = (event: any) => {
    progressWrites = progressWrites.then(() => progressWriter.write(event));
  };
  const closeProgress = async () => {
    await progressWrites;
    await progressWriter.close();
    progressWriter.releaseLock();
  };
  let statusCode = 200;
  const res: any = {
    statusCode: 200,
    headersSent: false,
    writableEnded: false,
    setHeader() { return this; },
    flushHeaders() { this.headersSent = true; return this; },
    status(code: number) { statusCode = code; this.statusCode = code; return this; },
    write(value: string) {
      for (const line of String(value).split(/\r?\n/).filter(Boolean)) {
        try {
          const event = JSON.parse(line);
          events.push(event);
          if (event?.type === "checkpoint" && typeof event.text === "string") {
            publishProgress({ type: "checkpoint", text: event.text, stage: String(event.stage || "drafting") });
          }
        } catch {}
      }
      return true;
    },
    json(value: any) { events.push({ type: "json", value }); this.end(); return this; },
    end() { this.writableEnded = true; return this; },
  };

  try {
    await localTaskHandler(req, res);
    await progressWrites;
  } catch (error: any) {
    await progressWrites.catch(() => undefined);
    await progressWriter.close().catch(() => undefined);
    progressWriter.releaseLock();
    return {
      error: String(error?.message || "تعذر تنفيذ المهمة."),
      partial: String(events.filter((event) => event.type === "checkpoint").at(-1)?.text || ""),
      stage: "drafting",
      statusCode: Number(error?.statusCode || error?.status || statusCode) || undefined,
    };
  }

  const checkpoint = [...events].reverse().find((event) => event.type === "checkpoint");
  const finalChunk = [...events].reverse().find((event) => event.type === "chunk" && typeof event.text === "string");
  const failure = [...events].reverse().find((event) => event.type === "error");
  if (failure) {
    await closeProgress();
    return {
      error: String(failure.error || "تعذر إكمال المهمة."),
      partial: String(checkpoint?.text || ""),
      stage: String(checkpoint?.stage || "drafting"),
      statusCode: Number(failure.statusCode || statusCode) || undefined,
    };
  }
  if (finalChunk?.text) {
    publishProgress({ type: "checkpoint", text: String(finalChunk.text), stage: "completed" });
    await closeProgress();
    return { result: String(finalChunk.text), stage: "completed" };
  }
  const jsonResult = [...events].reverse().find((event) => event.type === "json")?.value?.result;
  if (typeof jsonResult === "string" && jsonResult.trim()) {
    publishProgress({ type: "checkpoint", text: jsonResult, stage: "completed" });
    await closeProgress();
    return { result: jsonResult, stage: "completed" };
  }
  await closeProgress();
  return {
    error: statusCode >= 400 ? `تعذر تنفيذ المهمة (${statusCode}).` : "لم تُرجع المهمة نتيجة مكتملة.",
    partial: String(checkpoint?.text || ""),
    stage: String(checkpoint?.stage || "drafting"),
    statusCode: statusCode >= 400 ? statusCode : undefined,
  };
}

export async function runLegalTaskWorkflow(input: LegalTaskInput) {
  "use workflow";

  let payload = input.payload;
  let lastOutcome: TaskStepResult = {};
  // Provider retries are orchestrated by the durable workflow, never by the browser.
  // Each attempt is a separate persisted step; sleep suspends without holding compute.
  const maxOcrSteps = input.taskType === "ocr" ? 100 : 1;

  for (let step = 0; step < maxOcrSteps; step += 1) {
    let attempt = 0;
    while (attempt < MAX_PROVIDER_ATTEMPTS) {
      attempt += 1;
      lastOutcome = await executeLegalTaskStep(
        input.userId,
        input.username,
        input.taskType,
        payload,
      );
      if (lastOutcome.result) {
        return { ok: true, result: lastOutcome.result, stage: "completed" };
      }

      const canContinueOcr = input.taskType === "ocr"
        && Boolean(lastOutcome.partial)
        && (/تم حفظ صفحات PDF المنجزة/.test(String(lastOutcome.error || "")) || isRetryableProviderFailure(lastOutcome));
      if (canContinueOcr) {
        payload = { ...payload, _resumePartialText: lastOutcome.partial };
        break;
      }

      if (!isRetryableProviderFailure(lastOutcome) || attempt >= MAX_PROVIDER_ATTEMPTS) break;
      // Durable backoff: 10s before attempt 2, then 25s before attempt 3.
      await sleep(attempt === 1 ? "10s" : "25s");
    }

    const canContinueOcr = input.taskType === "ocr"
      && Boolean(lastOutcome.partial)
      && (/تم حفظ صفحات PDF المنجزة/.test(String(lastOutcome.error || "")) || isRetryableProviderFailure(lastOutcome));
    if (!canContinueOcr) break;
  }

  return {
    ok: false,
    error: lastOutcome.error || (input.taskType === "ocr" ? "تجاوز OCR الحد الآمن لمراحل الاستكمال." : "تعذر إكمال المهمة."),
    partial: lastOutcome.partial || "",
    stage: lastOutcome.stage || "drafting",
  };
}
