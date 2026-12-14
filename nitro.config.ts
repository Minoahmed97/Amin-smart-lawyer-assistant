import { defineConfig } from "nitro";

export default defineConfig({
  serverDir: "./server",
  modules: ["workflow/nitro"],
  workflow: {
    runtime: "nodejs22.x",
    sourcemap: "inline",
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
    config: {
      headers: [
        {
          source: "/(.*)",
          headers: [
            { key: "X-Content-Type-Options", value: "nosniff" },
            { key: "X-Frame-Options", value: "DENY" },
            { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
            { key: "Permissions-Policy", value: "camera=(), microphone=(self), geolocation=()" },
          ],
        },
      ],
    },
  },
});
