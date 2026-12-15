import { defineConfig } from "nitro";

export default defineConfig({
  serverDir: "./server",
  modules: ["workflow/nitro"],
  routeRules: {
    "/**": {
      headers: {
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "Referrer-Policy": "strict-origin-when-cross-origin",
        "Permissions-Policy": "camera=(), microphone=(self), geolocation=()",
      },
    },
  },
  vercel: {
    functions: {
      runtime: "nodejs22.x",
    },
    functionRules: {
      "/api/**": {
        maxDuration: 300,
      },
    },
  },
});
