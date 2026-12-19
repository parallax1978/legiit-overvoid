# BUILD_STATUS.md

Updated: 2026-12-19. Build released by Chris's standalone `BUILD LEGIIT OVERVOID` (see CLAUDE.md).

## Stage report

| Stage | Status | Evidence |
|---|---|---|
| Built and tested | In progress: core, database, engine, role harness and pipeline done; adapters, emulators, dashboard, CMO, scenarios, deploy tooling and docs remain | 115 tests passing (`pnpm test`) |
| Deployed | Pending: no authorized target yet | — |
| Activated | Pending: no grants, no model provider configured | — |
| Unattended operation verified | Pending deployment | — |
| Real delivery verified | Pending activation | — |
| Measurement | Pending activation | — |
| Adaptation verified | Pending activation | — |
| Improvement measured | Pending activation | — |

## Completed work

- Step 1, gate and records: docs/BRIEF.md (owner decisions above the verbatim brief), docs/PLAN.md, CLAUDE.md, docs/REQUIREMENTS-LEDGER.md, coverage/ledger.json, this file.
- Step 2, platform spike: Node 26, pnpm 10, Next 16 with TypeScript 7, Workflow SDK durable run, eve health, local Postgres 16 (`scripts/local-pg.sh`). Versions pinned; findings in docs/DECISIONS.md D-001 to D-008 (oxlint replaces typescript-eslint, which rejects TS 7).
- Step 3, core domain (`src/core`): seller rule with recruitment and look-alike corpus (`policy/seller-rule.ts`), approvals with overlapping requirements, exact scopes, owner-only controls and setting changes (`policy/approvals.ts`), policy engine (`policy/engine.ts`), priorities as a weighting (`priority.ts`), operating-choice registry and scheduler interval derivation (`operating-choices.ts`, `choice-seed.ts`), scoring, states, money classifier, recovery policy, measurement arithmetic (scenario 3), canonical JSON for scope and content hashes, learning statistics (`learning.ts`).
- Step 4, database (`supabase/migrations/0001` to `0007`): roles ov_app, ov_reconciler, ov_learning, ov_web, ov_monitor; RLS on every table; single-owner guard; review controls owner-only with history; immutable priorities; append-only audit; send-gate constraint on the outbox; delivery states writable only by the reconciler; independent monitor (`ov.monitor_check`) and the Supabase timer installer (pg_cron and pg_net, conditional); engine clock `ov.now()` so every database timestamp follows the engine clock (the simulation's fake clock included); job-class isolation for the usage guard; sequence columns for follow-ups.
- Step 5, engine (`src/engine`): tick, claims with SKIP LOCKED and lease fencing, job runner, in-process executor, outbox dispatch (three phases, one provider call, unknown → uncertain → reconcile), reconciler under its own role, decisions list (rule C list approvals cover follow-ups that keep the pitch unchanged), exceptions sent once, job-class isolation honoured by claims.
- Step 6, role harness (`src/roles`): `runRole()` with certificate and served-model checks, schema validation, usage counters; role specs; deterministic model test double (`packages/emulators/src/model-double.ts`).
- Pipeline (`src/engine/pipeline`): discovery (provider reads, public fetches and computed sources; tool-less extraction; intake seller gate), selection (score in code, priorities as a weighting, capacity as a ceiling, declines and missed windows recorded, row-locked so concurrent selections never plan twice), production (strategist, copywriter with targeted repair, validators, seller classifier, fresh-context reviewer, audience gate, outbox), measurement, learning (variant lessons with bounded rollout and automatic rollback, measurement periods from accrual curves, posting ceilings from results and fatigue), calibration (first operating choices per account from provider limits and own history, labelled trials where sparse), replies (sequence stops at once, classification, suppression, support routing, drafted responses held for review A), follow-up sequences (non-responders only, stop on reply), visits (each visit classed from its own evidence; campaign is attribution only), destination checks, cost collection with the usage guard, alert delivery, daily and weekly reports.
- Families (`src/families`): all 22 lead modules with sources, triggers, planning on granted operations, validators and tickets.
- Tests: 92 unit, 23 database. `tests/db/pipeline.test.ts` runs the production tick against deterministic doubles at the boundary: discovery → selection → production → dispatch → reconcile → measure → learn → later posts that apply the lesson (question hook) with `lesson_applications` recorded; no post beyond the ceiling and none sent twice; a reply asking for an article held for review A with nothing sent while original work continues; cold outreach with one follow-up to the non-responder only and the replier's sequence stopped; one campaign link bringing new, returning and unknown visitors classed separately, bot traffic filtered, Legiit Leads apart; every scheduled job class has a handler.

## Exact next task

Step 7 onward: emulators (`packages/emulators`: in-process fetch router by host with ledgers and fault injection), the Legiit public-surface emulator, then the provider adapters against first-party docs (group 1: YouTube, Search Console, GA4, Bing, Clicky; group 2: Meta Facebook/Instagram/Threads, LinkedIn, Bluesky, TikTok, Pinterest, X; group 3: GetResponse, ActiveCampaign, Gmail outreach, Discourse, blog connector, Legiit crawler and destination renderer, RSS, web page fetch, AI answer panel; group 4: Google Ads, Meta Ads, reporting-only other ad platforms). Then the simulated world and independent judge, media, paid path, dashboard with "Decisions waiting" and the owner-only controls, eve CMO, scenarios 1 to 8 and the owner-decision tests with broken variants, eval gate, deploy tooling, CI, section 10 documents and the handoff.

## Unresolved defects

None open. Fixed in this checkpoint: learning wrote a JSON array through a Postgres array parameter (now serialized); the seller-rule work-order gate retired replies and unknown-intent work because their audience values were outside the closed list (now `conversation_participants` and `general_relevant`; family 18 uses `existing_sellers`); two concurrent selections could plan the same opportunity twice (rows now locked); dispatch and sequence stepping both advanced a sequence's step, so no follow-up was ever sent (sequence stepping owns it); outreach-only accounts got no measurement period (calibration now covers every sending account); a fresh install raised a "no cadence" exception before the first calibration (discovery now waits for it); hard-coded fallbacks removed (copy length bound now only the provider's published limit; home market from Legiit's own data instead of an assumed country; tracking loss judged against the source's own event rate).

## External limitations

- No hosting, database, model or marketing credentials in the build environment; Chris has not yet named his hosting and APIs. Deployment, the private real-model gate and live verification stay pending.
- Local Postgres has no pg_cron or pg_net, so `0005_supabase_timer.sql` is a no-op locally; the monitor function itself is tested directly.

## Test commands

- `scripts/local-pg.sh start` (local Postgres on port 54329)
- `pnpm test:unit`, `pnpm test:db`, `pnpm test` (both projects)
- `pnpm exec tsc --noEmit -p .`, `pnpm lint`

## Resume instructions

A resumed or compacted session reads CLAUDE.md, then this file, then docs/BRIEF.md and docs/PLAN.md, before anything else. The owner decisions below control. They override any conflicting text in the brief, earlier plan versions, examples and tests.

## Owner decisions in force

These are Chris's decisions. They override any conflicting text in the original brief, earlier versions of this plan, examples and tests. The build persists this section word for word above the brief and in PLAN.md, CLAUDE.md, the requirement ledger, the acceptance tests and BUILD_STATUS.md.

**Priorities and audience**

1. **Two primary priorities.** The Legiit marketplace and Command Center come first. Effort between them and across channels follows research and actual results, with no predetermined split. Legiit Leads is a distant third. Other verified products remain eligible. Existing-seller monetization is low priority.
2. **The hierarchy governs selection and learning without making lower priorities impossible.** An easier source of clicks, a need to fill channel capacity or a posting quota never overrules it. Legiit Leads keeps being evaluated on evidence, relevance, timing and opportunity cost even when primary work is available, so a strong time-sensitive Leads opportunity can still run. There is no quota, guaranteed share or extra fixed ranking for the other products. When nothing qualifies, the system keeps searching and publishes no filler.
3. **Relevant people over volume.** Qualified human attention and visits rank above raw reach or traffic.
4. **Individual services and international opportunities** are pursued when evidence supports them. Marketing works without order or revenue data.
5. **Existing customers are actively brought back.** Returning visits are measured apart from new acquisition and from unknown traffic. A campaign's purpose is separate from a visitor's history: a campaign can target existing customers while a visitor who follows its link is new, returning or unknown. Each visit is classified from permitted first-party evidence, and the dashboard and the learning system keep the distinction.
6. **Reporting.** Legiit.com visits are reported apart from Legiit Leads and other destinations. Relevant link-free awareness stays distinct from visits, including localized campaigns that need no landing page.
7. **Accounts.** Legiit's accounts and Chris's authorized personal accounts are used under separate grants. Superstar SEO is excluded completely.
8. **Classification from evidence.** No account or channel has a default class, and no claim about Chris's YouTube traffic is assumed. Product, buyer intent, seller status and new-or-returning status are tracked separately. A seller can also be a buyer. Unknown stays unknown.

**The seller rule**

9. **Legiit Overvoid never recruits new freelancers or sellers for Legiit.** This is permanent, is not a setting, and applies to all 22 families. Nothing may encourage anyone to become a seller, find freelance work on Legiit, create a first service or move from buying to selling.
10. **Enforcement.** Application code checks before opportunity scoring, content generation, audience selection and external execution. It checks targeting, creative, calls to action and final destinations, including redirects. Recruitment offers, calls to action and redirects are blocked. A generic sitewide navigation link alone does not disqualify a legitimate buyer destination. No model, instruction, experiment, optimization, retry, fallback, account permission or advertising approval overrides the rule.
11. **No credit for recruitment.** New seller registrations, seller-recruitment leads, first service listings and registrations of unclear type are never counted as results and earn no learning credit, however much traffic they bring.
12. **Existing sellers.** Seller-only campaigns (Seller Plus, seller advertising) go only to verified existing sellers, never expand beyond them, and are skipped when verification is unavailable. Existing sellers and affiliates may send buyers to existing services. Freelancers who buy services and software are customers. Buyer campaigns such as "Hire an SEO freelancer" stay eligible.

**What runs without review, and what waits**

13. **Runs automatically within standing permissions:** ordinary original content, eligible newsletters, return campaigns, cold outreach and appropriate follow-ups to people who have not replied.
14. **Review A, conversation review, starts ON.** On any reply the outbound sequence stops at once, the reply is classified, and opt-outs and suppression are honoured. The response is drafted automatically, and a human approves each outgoing reply or requested item before it is sent. This covers email, direct messages, social and forum replies, requested articles, quotes, partner kits and even a neutral acknowledgement of a fee. Support and dispute routing stays as it is. A held reply is never turned into a post or moved to another channel.
15. **Review B, existing-content review, starts ON.** A human approves the exact before-and-after change before any published asset is modified, including one Overvoid created: blog and SEO refreshes, existing landing pages, live variants, redirects, and YouTube titles, thumbnails, descriptions and metadata. Revisions and private previews are prepared automatically. A rollback that changes published content gets the same review. Internal playbook rollback and improvements to future original work stay automatic.
16. **Only Chris can lift or restore A and B, each independently.** They stay in force regardless of elapsed time, successful reviews, model confidence, learning, restarts or silence. Turning a review off applies to future work: drafts already waiting are never released automatically and stay available for approval, rejection or expiry, with no duplicate requests. Turning a review back on immediately covers all affected unsent work, including scheduled actions and retries. Unrelated work keeps running in both cases.
17. **Rule C, speaking pitches.** Before Chris is pitched for a podcast, speaking engagement or guest appearance, he approves the exact pitch and the named recipients together. This covers any message that proposes him, including a reply, even when a staff reviewer has approved that reply or conversation review is off. He can approve a list at once. A changed pitch or an added recipient needs fresh approval. Nothing ever commits him to attend. This rule is independent of A and B.
18. **How decisions are handled.** Authorized staff may review work, change shared instructions and approve purchases within their assigned roles. Required decisions appear in the existing dashboard. The exact version, account, recipients, attachments, live target and authority are rechecked at dispatch and at retry, and a changed approval scope voids the affected approval. Only the affected action is held. Pending reviews are tracked apart from failed jobs and verified deliveries. Recovery, a fallback or the inactivity monitor never bypasses a review and never stops unrelated work.
19. **Every applicable approval is enforced.** All applicable rules are evaluated on the actual action, including overlapping cases, at dispatch and at retry. Any financial commitment independently needs its own approval. One decision satisfies several requirements only where the person has authority for each and the exact scopes are explicitly covered.

**Evidence**

20. **Operating choices rest on evidence.** There are no unsupported defaults. Posting and newsletter frequency, outreach volume, follow-ups, cooldowns, time zones, quiet hours, experimentation share, attribution, measurement windows, proposal limits, data retention, scheduling and alert thresholds each rest on current provider requirements, credible research and first-party data, with a stated way to decide and a stated trigger for change. Sources, dates, applicability, uncertainty and rationale are recorded. Being editable does not justify a value. The scheduler interval is one of these choices: its initial value is justified from the selected host and the jobs' needs, its basis is recorded, and it is tuned from observed latency, missed opportunities and cost.
21. **No blanket preferences.** Not for link-free X posts, not against "Best X" articles, not against creators with low typical views, and not for any fixed number of concepts, channels or retests. Each case is judged on audience fit, usefulness, opportunity cost and performance. No category of Legiit service is excluded by default: eligibility comes from each platform's rules for the operation and from restrictions Chris configures.
22. **How evidence is gathered.** Targeted verification happens during implementation, and connected-account data is used when available. No source is invented and no historical benchmark is assumed to apply to Legiit. Where evidence is sparse the system runs a justified, limited, eligible trial, labels the assumption and scales only on verified outcomes. The system then tunes frequency and timing itself from results.
23. **Simulation stays isolated.** It tests software and decisions. No simulated forecast is required before a campaign. Only verified real results drive production learning.
24. **Carried forward from earlier corrections.** Proactive listening and discovery run wherever an API or public source gives access. Platform restrictions are verified per operation during implementation, in particular TikTok direct publishing and X automated AI replies, with permitted alternatives where direct automation is unavailable. Missing website analytics holds back only the decisions that depend on it. An unconfirmed action stays unverified, earns no delivery credit and is never retried automatically. Private email and outreach are verified from provider evidence.

**Providers, money and activation**

25. **Chris chooses hosting and APIs.** The proposed stack is a reference where compatible. There is no "AI Gateway only" rule and no unsupported vendor, paid-tier, mailbox or Slack requirement. Verified dependencies are documented.
26. **Configured services run automatically.** Routine metered use needs no operating budget, per-call approval or monthly reauthorization. Provider changes, billing settings, upgrades and credit purchases are Chris's alone and happen outside Overvoid: they are in no approval path that staff can use, and the system never takes an action, such as an import, that would upgrade a plan automatically. Costs are calculated from actual choices, rates and workload evidence, with estimates and unknowns labelled.
27. **Every ad campaign, paid promotion or purchase needs its own human approval.** Exact spending limits. Safe reductions or pauses on managed campaigns only. Fresh approval for restarts, increases, extensions or reallocation. Unrelated campaigns are protected.
28. **Activation.** Deployment goes only to Chris's authorized isolated target. Credentials, reachability and deployment alone grant no publishing rights. After setup, the standing account grant and successful per-operation checks start eligible work automatically, subject to A, B, C and every other applicable approval.

**Scope and release**

29. **Scope.** All 22 marketing families, continuous 24/7 execution and the complete developer handoff after implementation. No unrelated functionality, restriction or approval step is added.
30. **Release.** Plan acceptance or a generic instruction to proceed does not authorize implementation. Only the standalone release phrase does, after Chris turns Ultracode off, switches to Opus at xhigh and leaves planning mode.
