import { createSession } from "../backend/auth.ts";
import { getWritable } from "workflow";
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
};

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
  };
}

export async function runLegalTaskWorkflow(input: LegalTaskInput) {
  "use workflow";

  let payload = input.payload;
  let lastOutcome: TaskStepResult = {};
  // A scanned PDF may need more than one function window. Each OCR step
  // checkpoints completed pages; the workflow continues the remaining pages
  // server-side without waiting for the browser to reconnect.
  const maxOcrSteps = input.taskType === "ocr" ? 100 : 1;
  for (let step = 0; step < maxOcrSteps; step += 1) {
    lastOutcome = await executeLegalTaskStep(
      input.userId,
      input.username,
      input.taskType,
      payload,
    );
    if (lastOutcome.result) return { ok: true, result: lastOutcome.result, stage: "completed" };
    const canContinueOcr = input.taskType === "ocr"
      && Boolean(lastOutcome.partial)
      && /تم حفظ صفحات PDF المنجزة/.test(String(lastOutcome.error || ""));
    if (!canContinueOcr) break;
    payload = { ...payload, _resumePartialText: lastOutcome.partial };
  }
  return {
    ok: false,
    error: lastOutcome.error || (input.taskType === "ocr" ? "تجاوز OCR الحد الآمن لمراحل الاستكمال." : "تعذر إكمال المهمة."),
    partial: lastOutcome.partial || "",
    stage: lastOutcome.stage || "drafting",
  };
}
