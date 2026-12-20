import { defineConfig } from "vitest/config";
import path from "node:path";

const alias = {
  "@": path.resolve(import.meta.dirname, "src"),
  "@overvoid/emulators": path.resolve(import.meta.dirname, "packages/emulators/src/index.ts"),
  "@overvoid/sim-world": path.resolve(import.meta.dirname, "packages/sim-world/src/index.ts"),
  "@overvoid/sim-judge": path.resolve(import.meta.dirname, "packages/sim-judge/src/index.ts"),
  "@overvoid/tracking-tag": path.resolve(import.meta.dirname, "packages/tracking-tag/src/index.ts"),
};

export default defineConfig({
  resolve: { alias },
  test: {
    projects: [
      {
        resolve: { alias },
        test: {
          name: "unit",
          include: ["src/**/*.test.ts", "packages/**/*.test.ts", "tests/unit/**/*.test.ts"],
          exclude: ["src/**/*.db.test.ts", "**/node_modules/**"],
          environment: "node",
          sequence: { groupOrder: 0 },
        },
      },
      {
        resolve: { alias },
        test: {
          name: "db",
          include: ["tests/db/**/*.test.ts", "tests/families/**/*.test.ts", "tests/owner-decisions/**/*.test.ts", "src/families/**/*.db.test.ts"],
          environment: "node",
          testTimeout: 600_000,
          hookTimeout: 120_000,
          fileParallelism: true,
          maxWorkers: 4,
          sequence: { groupOrder: 1 },
        },
      },
      {
        resolve: { alias },
        test: {
          // Simulated months (scenario 1 and its broken variants) and the other end-to-end scenarios: minutes each,
          // run file by file in parallel; tests inside a file run one after another.
          name: "scenarios",
          include: ["tests/scenarios/**/*.test.ts"],
          environment: "node",
          testTimeout: 900_000,
          hookTimeout: 120_000,
          fileParallelism: true,
          maxWorkers: 4,
          sequence: { groupOrder: 2 },
        },
      },
    ],
  },
});
