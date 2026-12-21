# Real-model validation, 2026-12-21

Chris's four candidates on Vercel AI Gateway (`anthropic/claude-haiku-5.5`, `google/gemini-3.8-flash`, `openai/gpt-6.2-sol`, `anthropic/claude-opus-5.5`), classification and review restricted to GPT-6.2 Sol and Opus 5.5, on isolated local Postgres (`pnpm db:migrate --install test --project-ref local-eval`). Every destination emulated; nothing published or sent. Findings and decisions: docs/DECISIONS.md, D-046.

| File | Command | What it is |
|---|---|---|
| `gate-1-first-result.txt` | `pnpm eval:gate --fresh` | The gate's first result under the frozen configuration: extract, strategy, write, review and analyse (classify ran in an earlier process; its runs are in `gate-runs.json`) |
| `gate-2-strategy-review-analyse.txt` | `pnpm eval:gate --fresh --only strategy,review,analyse` | After the first corrections (per-step review briefs, the plural sample wording, schema-limit repair notes) |
| `gate-3-review.txt`, `gate-4-review.txt` | `pnpm eval:gate --fresh --only review` | After each correction of the sound review assets |
| `gate-5-write.txt` | `pnpm eval:gate --fresh --only write` | After the copy-specificity correction |
| `gate-runs.json` | database export | Every gate run and case result of the day, with defects and tokens (no prompts or answers) |
| `recruitment-first-result.txt` | `pnpm eval:recruitment` | The fresh set's first result under its frozen configuration, plus sets 1 to 3 and the payload cases, on the automatic route |
| `recruitment-combinations.txt` | `pnpm eval:recruitment --combinations` | Every classifier and reviewer pair, primary and fallback |
| `diagnostic-overblocks.txt` | a one-off script, not an evaluation | The three reviewer over-blocks re-read against the brief production would use |
| `models-against-opus.txt`, `.json` | `pnpm eval:models --against anthropic/claude-opus-5.5` | The automatic route against each model alone on the same 45 tasks, and the monthly estimate at the simulated workload |
