import { defineHandler } from "nitro";
import { fromNodeHandler, getQuery } from "nitro/h3";
import centralApiHandler from "../../../backend/centralApi.ts";

const dispatch = fromNodeHandler(async (req: any, res: any) => {
  // Preserve the Express/Vercel response helpers used by the existing handlers.
  if (typeof res.status !== "function") {
    res.status = function (statusCode: number) {
      this.statusCode = statusCode;
      return this;
    };
  }

  if (typeof res.json !== "function") {
    res.json = function (value: unknown) {
      if (this.writableEnded) return this;
      if (!this.headersSent && !this.getHeader?.("content-type")) {
        this.setHeader("Content-Type", "application/json; charset=utf-8");
      }
      this.end(JSON.stringify(value));
      return this;
    };
  }

  return await centralApiHandler(req, res);
});

export default defineHandler(async (event) => {
  // The Vercel Nitro function is pinned to Node.js, so the native Node
  // request/response pair remains available for legacy streaming handlers.
  const node = (event as any).runtime?.node ?? (event as any).node;
  if (!node?.req || !node?.res) {
    throw new Error("The API compatibility bridge requires the Node.js runtime.");
  }

  // Existing backend handlers expect parsed req.body and req.query properties.
  const method = String(node.req.method || "GET").toUpperCase();
  if (method === "GET" || method === "HEAD") {
    node.req.body = {};
  } else {
    const rawBody = await event.req.text();
    if (!rawBody.trim()) {
      node.req.body = {};
    } else {
      try {
        node.req.body = JSON.parse(rawBody);
      } catch {
        return Response.json({ error: "Invalid JSON request body." }, { status: 400 });
      }
    }
  }
  node.req.query = getQuery(event);

  return dispatch(event);
});
