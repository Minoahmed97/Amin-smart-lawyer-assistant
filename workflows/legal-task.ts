import { createSession } from "../backend/auth.ts";
import localTaskHandler from "../backend/gemini/localTask.ts";

type LegalTaskInput = {
  userId: string;
  username: string;
  taskType: string;
  payload: Record<string, any>;
};

type TaskStepResult = {
  result?: string;
  reviewRequired?: string;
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
        try { events.push(JSON.parse(line)); } catch {}
      }
      return true;
    },
    json(value: any) { events.push({ type: "json", value }); this.end(); return this; },
    end() { this.writableEnded = true; return this; },
  };

  try {
    await localTaskHandler(req, res);
  } catch (error: any) {
    return {
      error: String(error?.message || "تعذر تنفيذ المهمة."),
      partial: String(events.filter((event) => event.type === "checkpoint").at(-1)?.text || ""),
      stage: "drafting",
    };
  }

  const checkpoint = [...events].reverse().find((event) => event.type === "checkpoint");
  const review = [...events].reverse().find((event) => event.type === "review-required");
  const finalChunk = [...events].reverse().find((event) => event.type === "chunk" && typeof event.text === "string");
  const failure = [...events].reverse().find((event) => event.type === "error");
  if (failure) {
    return {
      error: String(failure.error || "تعذر إكمال المهمة."),
      partial: String(checkpoint?.text || review?.text || ""),
      stage: String(checkpoint?.stage || review?.stage || "drafting"),
    };
  }
  if (review) {
    return {
      reviewRequired: String(review.text || ""),
      partial: String(review.text || ""),
      stage: "reviewing",
    };
  }
  if (finalChunk?.text) return { result: String(finalChunk.text), stage: "completed" };
  const jsonResult = [...events].reverse().find((event) => event.type === "json")?.value?.result;
  if (typeof jsonResult === "string" && jsonResult.trim()) return { result: jsonResult, stage: "completed" };
  return {
    error: statusCode >= 400 ? `تعذر تنفيذ المهمة (${statusCode}).` : "لم تُرجع المهمة نتيجة مكتملة.",
    partial: String(checkpoint?.text || ""),
    stage: String(checkpoint?.stage || "drafting"),
  };
}

export async function runLegalTaskWorkflow(input: LegalTaskInput) {
  "use workflow";

  let payload = input.payload;
  for (let segment = 0; segment < 80; segment += 1) {
    const outcome = await executeLegalTaskStep(
      input.userId,
      input.username,
      input.taskType,
      payload,
    );
    if (outcome.result) return { ok: true, result: outcome.result, stage: "completed" };
    if (outcome.reviewRequired) {
      payload = {
        ...payload,
        _resumePartialText: outcome.reviewRequired,
        _resumeStage: "reviewing",
      };
      continue;
    }
    return {
      ok: false,
      error: outcome.error || "تعذر إكمال المهمة.",
      partial: outcome.partial || "",
      stage: outcome.stage || "drafting",
    };
  }
  return {
    ok: false,
    error: "تجاوزت المراجعة عدد مراحل الاستكمال الآمن؛ احتُفظ بآخر نقطة مراجعة.",
    partial: String(payload._resumePartialText || ""),
    stage: "reviewing",
  };
}
