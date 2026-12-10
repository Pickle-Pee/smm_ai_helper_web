import { defineConfig } from "@playwright/test";

const baseURL = "http://127.0.0.1:3109";

export default defineConfig({
  testDir: "./tests/browser",
  reporter: "line",
  use: { baseURL, browserName: "chromium" },
  webServer: {
    command: "node .next/standalone/server.js",
    env: { HOSTNAME: "127.0.0.1", PORT: "3109" },
    url: baseURL + "/api/health",
  },
});
