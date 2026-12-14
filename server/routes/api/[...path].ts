import { defineHandler } from "nitro";
import { fromNodeHandler } from "nitro/h3";
import centralApiHandler from "../../../backend/centralApi.ts";

const dispatch = fromNodeHandler(async (req: any, res: any) => {
  // Nitro v3 uses a Web Request runtime on Vercel. fromNodeHandler provides
  // the Node-compatible request/response facade needed by legacy handlers.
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

  // Populate the Express-style parsed body expected by the existing API
  // handlers without requiring event.runtime.node to exist on Vercel's web
  // entry runtime.
  const method = String(req.method || "GET").toUpperCase();
  if (method === "GET" || method === "HEAD") {
    req.body = {};
  } else if (req.body === undefined) {
    const chunks: Uint8Array[] = [];
    for await (const chunk of req) {
      chunks.push(typeof chunk === "string" ? new TextEncoder().encode(chunk) : chunk);
    }
    const size = chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
    if (size > 50 * 1024 * 1024) {
      return res.status(413).json({ error: "حجم الطلب أكبر من الحد المسموح." });
    }
    const merged = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const rawBody = new TextDecoder().decode(merged);
    if (!rawBody.trim()) {
      req.body = {};
    } else {
      try {
        req.body = JSON.parse(rawBody);
      } catch {
        return res.status(400).json({ error: "Invalid JSON request body." });
      }
    }
  }

  const url = new URL(String(req.url || "/"), "http://localhost");
  req.query = {};
  for (const [key, value] of url.searchParams) {
    const current = req.query[key];
    req.query[key] = current === undefined ? value : Array.isArray(current) ? [...current, value] : [current, value];
  }

  return await centralApiHandler(req, res);
});

export default defineHandler((event) => dispatch(event));
