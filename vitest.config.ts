import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        // Cloudflare と同じ実行環境（workerd）で Worker を動かす
        plugins: [cloudflareTest({ wrangler: { configPath: "./wrangler.toml" } })],
        test: { name: "worker", include: ["worker/test/**/*.test.ts"] },
      },
      { test: { name: "frontend", include: ["frontend/test/**/*.test.ts"], environment: "node" } },
    ],
  },
});
