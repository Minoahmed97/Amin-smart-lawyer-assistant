import { defineHandler } from "nitro";
import centralApiHandler from "../../../backend/centralApi.ts";

export default defineHandler(async (event) => {
  const request = event.req;
  const method = request.method.toUpperCase();
  let body: any = {};

  if (method !== "GET" && method !== "HEAD") {
    const rawBody = await request.text();
    if (rawBody.trim()) {
      try {
        body = JSON.parse(rawBody);
      } catch {
        return Response.json({ error: "Invalid JSON request body." }, { status: 400 });
      }
    }
  }

  const query: Record<string, string | string[]> = {};
  for (const [key, value] of event.url.searchParams) {
    const current = query[key];
    query[key] = current === undefined ? value : Array.isArray(current) ? [...current, value] : [current, value];
  }

  const req: any = {
    method,
    url: event.url.pathname + event.url.search,
    originalUrl: event.url.pathname + event.url.search,
    headers: Object.fromEntries(request.headers.entries()),
    body,
    query,
  };

  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  let closed = false;
  let committed = false;
  let statusCode = 200;
  let resolveHeaders!: () => void;
  const headersReady = new Promise<void>((resolve) => { resolveHeaders = resolve; });
  const commitHeaders = () => {
    if (committed) return;
    committed = true;
    resolveHeaders();
  };
  const headers = new Headers({
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
  });

  const responseStream = new ReadableStream<Uint8Array>({
    start(streamController) {
      controller = streamController;
    },
    cancel() {
      closed = true;
    },
  });

  const res: any = {
    statusCode,
    headersSent: false,
    writableEnded: false,
    setHeader(name: string, value: string | number) {
      headers.set(name, String(value));
      return this;
    },
    getHeader(name: string) {
      return headers.get(name);
    },
    status(code: number) {
      statusCode = Number(code) || 200;
      this.statusCode = statusCode;
      return this;
    },
    flushHeaders() {
      this.headersSent = true;
      commitHeaders();
      return this;
    },
    write(value: string | Uint8Array) {
      if (closed || this.writableEnded) return false;
      this.headersSent = true;
      commitHeaders();
      const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
      controller?.enqueue(bytes);
      return true;
    },
    end(value?: string | Uint8Array) {
      if (closed || this.writableEnded) return this;
      if (value !== undefined) this.write(value);
      this.writableEnded = true;
      this.headersSent = true;
      commitHeaders();
      closed = true;
      controller?.close();
      return this;
    },
    json(value: unknown) {
      if (this.writableEnded) return this;
      if (!headers.has("content-type")) headers.set("Content-Type", "application/json; charset=utf-8");
      this.end(JSON.stringify(value));
      return this;
    },
  };

  void (async () => {
    try {
      await centralApiHandler(req, res);
      if (!res.writableEnded) res.end();
    } catch (error: any) {
      console.error("Nitro API dispatcher failed", method, event.url.pathname, String(error?.message || error));
      if (!res.headersSent) {
        statusCode = Number(error?.statusCode) || 500;
        res.status(statusCode).json({
          error: statusCode < 500 ? String(error?.message || "تعذر تنفيذ الطلب.") : "حدث خطأ داخلي في الخادم.",
        });
      } else {
        res.end();
      }
    }
  })();

  await headersReady;
  return new Response(responseStream, { status: statusCode, headers });
});
