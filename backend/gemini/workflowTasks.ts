import { getRun, start } from "workflow/api";
import { requireActiveSession } from "../auth.ts";
import { runLegalTaskWorkflow } from "../../workflows/legal-task.ts";

const ALLOWED_TASK_TYPES = new Set(["counter-brief", "deconstruct", "qualify", "refine"]);

export default async function workflowTasksHandler(req: any, res: any) {
  const route = String(req?.url || "").split("?")[0].replace(/\/+$/, "");
  if (req.method !== "POST") return res.status(405).json({ error: "Method Not Allowed" });
  const { session } = await requireActiveSession(req);

  let body = req.body;
  if (typeof body === "string") {
    try { body = JSON.parse(body); } catch { body = {}; }
  }
  body = body && typeof body === "object" ? body : {};

  if (route.endsWith("/workflow/start")) {
    const taskType = String(body.taskType || "").trim();
    const clientTaskId = String(body._clientTaskId || "").trim();
    const attempt = Math.max(0, Math.min(20, Number(body._workflowAttempt) || 0));
    const payload = body.payload && typeof body.payload === "object" ? body.payload : null;
    if (!ALLOWED_TASK_TYPES.has(taskType) || !payload || !/^[a-zA-Z0-9_-]{8,120}$/.test(clientTaskId)) {
      return res.status(400).json({ error: "بيانات بدء المهمة غير صالحة." });
    }

    const hookToken = `amin-legal-task:${session.userId}:${clientTaskId}:${attempt}`;
    try {
      const run = await start(runLegalTaskWorkflow, [{
        userId: session.userId,
        username: session.username,
        taskType,
        payload,
      }], {
        hook: { token: hookToken, minRetention: "30 days" },
      });
      return res.status(202).json({ runId: run.runId, status: "queued" });
    } catch (error: any) {
      const existingRunId = String(error?.conflictingRunId || "");
      if (existingRunId) return res.status(202).json({ runId: existingRunId, status: "existing" });
      throw error;
    }
  }

  if (route.endsWith("/workflow/status")) {
    const runId = String(body.runId || "").trim();
    if (!runId || runId.length > 200) return res.status(400).json({ error: "معرّف المهمة غير صالح." });
    const run = getRun(runId);
    if (!(await run.exists)) return res.status(404).json({ error: "لم يتم العثور على المهمة." });
    const status = await run.status;
    if (status === "completed") {
      const result = await run.returnValue;
      return res.status(200).json({ status, result });
    }
    if (status === "failed" || status === "cancelled") {
      try {
        await run.returnValue;
      } catch (error: any) {
        return res.status(200).json({
          status,
          error: String(error?.message || "تعذر إكمال المهمة على الخادم."),
        });
      }
    }
    return res.status(200).json({ status });
  }

  return res.status(404).json({ error: "مسار المهمة غير موجود." });
}
