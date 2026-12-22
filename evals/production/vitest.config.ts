/**
 * The real-model production evaluation (pnpm eval:production). It is not part of pnpm verify: it calls the configured
 * model provider and works on a copy of the local evaluation database.
 */
import { defineConfig } from "vitest/config";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../..");
export default defineConfig({
  root,
  resolve: {
    alias: {
      "@": path.resolve(root, "src"),
      "@overvoid/emulators": path.resolve(root, "packages/emulators/src/index.ts"),
      "@overvoid/sim-world": path.resolve(root, "packages/sim-world/src/index.ts"),
      "@overvoid/sim-judge": path.resolve(root, "packages/sim-judge/src/index.ts"),
      "@overvoid/tracking-tag": path.resolve(root, "packages/tracking-tag/src/index.ts"),
    },
  },
  test: {
    include: ["evals/production/**/*.live.ts"],
    environment: "node",
    testTimeout: 6 * 3600_000,
    hookTimeout: 300_000,
    fileParallelism: false,
  },
});
