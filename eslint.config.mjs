import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["node_modules", ".next", ".output", ".eve", ".pg", ".sim-out", "coverage-report", "artifacts", "next-env.d.ts"] },
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unused-vars": ["warn", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
    },
  },
  {
    // Application code may never read the judge or the simulated world: the judge must stay independent.
    files: ["src/**/*.ts", "src/**/*.tsx", "agent/**/*.ts"],
    rules: {
      "no-restricted-imports": ["error", {
        paths: [
          { name: "@overvoid/sim-judge", message: "The judge is independent of the application." },
          { name: "@overvoid/sim-world", message: "The simulated world is test-only." },
        ],
        patterns: [{ group: ["**/packages/sim-judge/**", "**/packages/sim-world/**"], message: "Test-only package." }],
      }],
    },
  },
);
