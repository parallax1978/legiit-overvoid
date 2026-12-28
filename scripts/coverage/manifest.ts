/**
 * Coverage manifest (plan section 13, scenario 2): maps every marketing family (01 to 22) and every named network to
 * its code, triggers, executable path, receipt type, metrics, next decision and tests, and reports each operation as
 * coded, proven on fixtures, accepted by a sandbox or verified live.
 *
 * Everything here is derived from the code and the tests at generation time: FAMILIES (src/families/all.ts), the
 * provider registry (src/providers/registry.ts) and the test files. The committed copy is checked against a fresh
 * build in CI (tests/unit/coverage-manifest.test.ts), so the manifest cannot drift from the code.
 *
 * Accepted by a sandbox and verified live are runtime facts: the capability registry records them per operation and
 * account (ov.capability_status), and the reconciler promotes an operation to verified live on its first confirmed
 * real delivery (src/engine/reconcile.ts). Nothing has been deployed or connected during the build, so the static
 * manifest reports none of either and says why.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { z } from "zod";
import { FAMILIES } from "../../src/families/all";
import { SOCIAL } from "../../src/families/kit";
import { ADAPTERS } from "../../src/providers/registry";
import { CHANNELS } from "../../src/core/types";
import { PIECE_FORMS } from "../../src/agents/roles";
import { FAMILY_BY_CHANNEL } from "../../src/engine/pipeline/inbound";
import type { OperationSpec, VerificationMethod } from "../../src/providers/types";

// ---------------------------------------------------------------------------------------------------------------
// Schema

const Receipt = z.object({ verification: z.enum(["public_fetch", "provider_read", "private_evidence", "none"]), what: z.string().min(1) });

const OperationEntry = z.object({
  id: z.string(),
  provider: z.string(),
  kind: z.enum(["write", "read"]),
  readKind: z.string().nullable(),
  title: z.string(),
  endpoint: z.object({ method: z.string(), url: z.string(), docs: z.string() }),
  spendEffect: z.string(),
  actionKinds: z.array(z.string()),
  receipt: Receipt,
  restriction: z.object({ automated: z.string(), summary: z.string(), alternative: z.string().nullable(), sources: z.array(z.object({ url: z.string(), readAt: z.string() })) }),
  status: z.object({ coded: z.boolean(), provenOnFixtures: z.boolean(), acceptedBySandbox: z.boolean(), verifiedLive: z.boolean() }),
  code: z.string(),
  tests: z.array(z.string()),
});

const NetworkEntry = z.object({
  channel: z.string(),
  providers: z.array(z.string()),
  operations: z.array(z.string()),
  coveredBy: z.array(z.string()),
  limitation: z.string().nullable(),
});

const FamilyEntry = z.object({
  id: z.string(),
  name: z.string(),
  code: z.string(),
  triggers: z.array(z.string()).min(1),
  successEvent: z.string().min(1),
  sources: z.array(z.object({ id: z.string(), operation: z.string().nullable(), needsAccount: z.boolean(), extraction: z.string() })),
  channels: z.array(z.string()),
  writes: z.array(z.string()),
  reads: z.array(z.string()),
  receipts: z.array(Receipt),
  metrics: z.array(z.string()),
  metricsNote: z.string().nullable(),
  nextDecision: z.string().min(1),
  executablePath: z.array(z.string()).min(1),
  acceptance: z.object({ file: z.string(), cases: z.array(z.string()).min(1), operationsExercised: z.array(z.string()) }),
});

export const ManifestSchema = z.object({
  version: z.literal(1),
  generatedBy: z.string(),
  statusKinds: z.record(z.string(), z.string()),
  executablePath: z.array(z.object({ step: z.string(), jobClass: z.string().nullable(), file: z.string(), what: z.string() })),
  sharedReads: z.array(z.object({ readKind: z.string(), jobClass: z.string(), file: z.string(), what: z.string(), operations: z.array(z.string()) })),
  families: z.array(FamilyEntry).length(22),
  networks: z.array(NetworkEntry),
  operations: z.array(OperationEntry),
  summary: z.object({
    families: z.number(),
    networks: z.number(),
    networksWithOwnOperations: z.number(),
    operations: z.object({ write: z.number(), read: z.number() }),
    coded: z.number(),
    provenOnFixtures: z.number(),
    acceptedBySandbox: z.number(),
    verifiedLive: z.number(),
  }),
});
export type Manifest = z.infer<typeof ManifestSchema>;

// ---------------------------------------------------------------------------------------------------------------
// Fixed statements (each is checked against the code or the registry by the test)

const STATUS_KINDS: Record<string, string> = {
  coded:
    "An adapter implements the operation against the provider's documented endpoint and the registry binds it; tests/unit/providers/contract.test.ts proves the binding, the documented host and that requests go only to the adapter's own hosts.",
  provenOnFixtures: "A test other than the contract test exercises the operation against emulator fixtures built from the provider's documentation.",
  acceptedBySandbox:
    "A provider sandbox accepted the operation. None: only production may call real provider hosts (environment identity, src/core/policy/engine.ts), and no provider sandbox account is connected.",
  verifiedLive:
    "A real delivery was confirmed by the reconciler, which then promotes the operation's capability to verified_live by itself (src/engine/reconcile.ts). None yet: nothing has been deployed or connected during the build.",
};

const RECEIPT_TEXT: Record<VerificationMethod, string> = {
  public_fetch: "the provider's id for the object, then a signed-out fetch of its public URL",
  provider_read: "the provider's id, then a provider read of the created object (status, privacy, processing)",
  private_evidence: "the provider's send records: message and thread ids, delivery statistics, bounce notices and replies",
  none: "none: a read",
};

const EXECUTABLE_PATH = [
  { step: "pulse", jobClass: null, file: "src/app/api/tick/route.ts", what: "The host scheduler calls the authenticated tick route at the recorded pulse interval; the database monitor calls src/app/api/recover/route.ts when the pulse is later than the deployed scheduler normally is." },
  { step: "tick", jobClass: null, file: "src/engine/tick.ts", what: "Heartbeat, pause state, expired leases back to the queue, due schedules, a future discovery job for every active source, fair claims across channels and job classes." },
  { step: "discover", jobClass: "discover", file: "src/engine/pipeline/discover.ts", what: "The family's sources are read; raw text goes to the tool-less extractor; findings carry a quote, URL and date; opportunities pass the seller gate at intake." },
  { step: "decide and make", jobClass: "agents", file: "src/agents/supervise.ts", what: "The marketing lead sets the strategy; a lead for every channel plans from it and, with its workers, researches, makes and saves the work through the seller gate and the checks on facts, links and recipients (src/agents/save.ts)." },
  { step: "produce", jobClass: "produce", file: "src/engine/pipeline/produce.ts", what: "Drafting through the role harness, code checks and the family's network validators, review in fresh context, repair, the audience gate and the send time." },
  { step: "dispatch", jobClass: "dispatch", file: "src/engine/dispatch.ts", what: "Every applicable rule rechecked on the actual action (reviews A and B, rule C, purchases, the seller send gate, grant, pause, capability); one provider call through the outbox." },
  { step: "reconcile", jobClass: "reconcile", file: "src/engine/reconcile.ts", what: "The only writer of delivery states: verified from a signed-out view or provider evidence; an unconfirmed action stays unverified and is never retried." },
  { step: "measure", jobClass: "measure", file: "src/engine/pipeline/measure.ts", what: "Results read at the ages the measurement period sets; visits by destination and by new, returning or unknown from each visit's own evidence; awareness apart from visits." },
  { step: "learn", jobClass: "learn", file: "src/engine/pipeline/learn.ts", what: "Only verified real results; lessons and playbook versions with evidence, scope and a rollback trigger, applied to later original work." },
] as const;

/** Reads the shared engine makes for every family, by read kind. */
const SHARED_READS = [
  { readKind: "history", jobClass: "calibrate", file: "src/engine/pipeline/calibrate.ts", what: "Each connected account's own history and each provider's current limits, read to record operating choices with their basis." },
  { readKind: "inbound", jobClass: "inbound_poll", file: "src/engine/pipeline/inbound.ts", what: "Replies, comments and messages: the sequence stops at once, the reply is classified, opt-outs and complaints are suppressed, and a drafted answer waits for review A." },
  { readKind: "metrics", jobClass: "measure", file: "src/engine/pipeline/measure.ts", what: "Provider results for verified actions, at the ages the measurement period sets." },
  { readKind: "visits", jobClass: "visits_collect", file: "src/engine/pipeline/visits.ts", what: "Sessions by landing page from the analytics source, split by destination and by new, returning or unknown." },
  { readKind: "contacts", jobClass: "contacts_sync", file: "src/engine/pipeline/contacts-sync.ts", what: "List members, segments, unsubscribes, bounces and complaints synced to suppression." },
] as const;

const NEXT_DECISION =
  "When the measurement period ends (operating choice measurement.evaluate_after_hours, per channel and account; src/engine/work-orders.ts): continue, change or stop, from verified results. A held item's next decision is the person's: approve, reject or let the draft expire.";
const NEXT_DECISION_BY_FAMILY: Partial<Record<string, string>> = {
  "11-brand-creative": "At every render: a creative that fails a validator or a claims check goes back to the designer before any send; template fatigue is decided by the layout experiment when its sample is reached (src/engine/pipeline/variants.ts).",
  "13-paid": "A proposal waits for a person with the purchase-approver role; a managed campaign is reconciled from reporting reads on every monitor run, and a reduction or pause on waste is decided there (src/engine/pipeline/paid.ts).",
  "22-operations-qa": "On every event, send and health probe: arithmetic invariants and coverage are recomputed; an anomaly opens one incident.",
};
const METRICS_NOTE_BY_FAMILY: Partial<Record<string, string>> = {
  "11-brand-creative": "Runs inside every family's production: its outputs are judged on the metrics of the work they are used in, and on validator and claims results before any send.",
  "22-operations-qa": "Computes the measurement arithmetic itself (coverage, qualified visit rate, cost per qualified visit, src/measurement) and reports coverage beside every rate.",
};

/**
 * Work the shared engine plans for a family beyond its own plan(): a reply on a social network with no sequence is
 * family 09's (src/engine/pipeline/inbound.ts); every family that sends cold outreach also sends follow-ups to
 * non-responders (src/engine/pipeline/sequences.ts) and drafts replies and requested items (inbound.ts); the paid
 * monitor reduces or pauses waste on managed campaigns (src/engine/pipeline/paid.ts); an email is saved in GetResponse as
 * a draft for a person to send (src/engine/pipeline/email-drafts.ts).
 */
const ENGINE_KINDS: Partial<Record<string, string[]>> = { "13-paid": ["paid_reduce", "paid_pause"], "14-email": ["internal"] };
/** Family 09 answers (under review A) on every network whose inbound replies no other family owns. */
const repliesOwnedBy09 = (spec: OperationSpec) =>
  !spec.isRead && spec.actionKinds.includes("reply") && !(spec.channel in FAMILY_BY_CHANNEL) && spec.channel !== "outreach";
const AFTER_COLD_OUTREACH = ["follow_up", "reply", "requested_item"];

/** Networks the brief names that have no operations on their own channel: what serves them, or why nothing does. */
export const WITHOUT_OWN_OPERATIONS: Record<string, { coveredBy: string[]; limitation: string }> = {
  search_console: { coveredBy: ["gsc.searchanalytics.query"], limitation: "Read through Google Search Console's Search Analytics API on the analytics connection; Overvoid writes nothing to Search Console." },
  bing: { coveredBy: ["bing.querystats.read"], limitation: "Read through Bing Webmaster Tools' query statistics on the analytics connection; Overvoid writes nothing there." },
  quora: {
    coveredBy: [],
    limitation:
      "Quora publishes no public API for reading or posting (as read 2026-12-19, plan section 3). Nothing is posted there and nothing is queued for a person; a visit Quora refers is classified by measurement like any other referral.",
  },
  discord: {
    coveredBy: [],
    limitation:
      "No adapter, by Discord's own rules (D-029). Automation is allowed only as a bot that a server's admins install, and Discord's Developer Policy says \"Do not target users with advertisements or marketing\" and forbids automated messages that keep a community active (policy effective 2022-10-01 read in Discord's docs repository; the same marketing rule is indexed for the 2024-07-08 version, whose page refuses automated reads). Reading message content also needs Discord's privileged Message Content intent, granted only for an app's stated purpose. Nothing is posted on Discord and nothing is queued for a person.",
  },
  sponsorships: {
    coveredBy: [],
    limitation:
      "No buying API is used: a newsletter, podcast or creator sponsorship is a purchase proposal with exact terms that a person with the purchase-approver role approves and buys; nothing is bought by Overvoid.",
  },
  events: {
    coveredBy: ["youtube.live.upcoming", "getresponse.newsletters.send", "gmail.messages.send"],
    limitation:
      "No events platform adapter: family 20 acts on verified event records and scheduled live streams, and sends invitations, reminders and replays through the email, social and YouTube connections. Hosting or speaking is a person's decision; a speaking pitch follows rule C.",
  },
  affiliates: {
    coveredBy: ["legiit.catalog.read", "gmail.messages.send"],
    limitation:
      "Programme terms and existing-seller status come from the Legiit catalog feed (docs/contracts/catalog-feed.md, awaiting Legiit's developers); kits go to verified existing sellers through the outreach sending account (family 18). Nothing recruits sellers.",
  },
};

// ---------------------------------------------------------------------------------------------------------------
// Builder

const ROOT = join(import.meta.dirname, "..", "..");
const rel = (p: string) => relative(ROOT, p).split("\\").join("/");

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir).sort()) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(test|spec)\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const quoted = (id: string) => new RegExp(`["'\`]${escapeRe(id)}["'\`]`);

/** The text of the `// NN ---` section of src/families/all.ts that defines `const FNN`. */
function familyBlock(src: string, n: string): string {
  const headers = [...src.matchAll(/^\/\/ \d\d[^\n]*$/gm)].map((m) => m.index);
  const at = src.indexOf(`const F${n} =`);
  if (at < 0) throw new Error(`family ${n}: no const F${n} in src/families/all.ts`);
  const start = Math.max(...headers.filter((h) => h <= at));
  const end = Math.min(...headers.filter((h) => h > at), src.length);
  return src.slice(start, end);
}

/** Quoted strings inside square brackets in the text following each occurrence of `key` (up to the next option). */
function listsAfter(block: string, key: RegExp, window = 400): string[] {
  const out: string[] = [];
  for (const m of block.matchAll(key)) {
    const tail = block.slice(m.index + m[0].length, m.index + m[0].length + window);
    const stop = tail.search(/,\s*(segment|sellerOnly|meta|linkFree|onePerChannel|channels|actionKind|metrics)\s*:|\}\s*\)/);
    const seg = stop >= 0 ? tail.slice(0, stop) : tail;
    if (/\bENGAGE\b/.test(seg)) out.push("engagements", "qualified_visits");
    if (/\bSOCIAL\b/.test(seg)) out.push(...SOCIAL);
    for (const b of seg.matchAll(/\[([^\]]*)\]/g)) for (const s of (b[1] ?? "").matchAll(/"([a-z_]+)"/g)) out.push(s[1]!);
  }
  return [...new Set(out)];
}

function caseTitles(text: string): string[] {
  return [...text.matchAll(/\b(?:it|test)(?:\.each\([\s\S]*?\))?\(\s*(["'`])((?:\\.|(?!\1).)*)\1/g)].map((m) => m[2]!);
}

export function buildManifest(): Manifest {
  const allSrc = readFileSync(join(ROOT, "src/families/all.ts"), "utf8");
  const testFiles = [...walk(join(ROOT, "tests")), ...walk(join(ROOT, "src"))].map((p) => ({ path: rel(p), text: readFileSync(p, "utf8") }));
  const fixtureTests = testFiles.filter((t) => t.path !== "tests/unit/providers/contract.test.ts");

  for (const s of [...EXECUTABLE_PATH, ...SHARED_READS]) if (!existsSync(join(ROOT, s.file))) throw new Error(`executable path: ${s.file} is missing`);

  const specs: Array<{ spec: OperationSpec; adapter: string }> = ADAPTERS.flatMap((a) => a.operations.map((spec) => ({ spec, adapter: a.id })));
  specs.sort((x, y) => x.spec.id.localeCompare(y.spec.id));
  const byId = new Map(specs.map((s) => [s.spec.id, s.spec]));

  const operations = specs.map(({ spec, adapter }) => {
    const tests = fixtureTests.filter((t) => quoted(spec.id).test(t.text)).map((t) => t.path);
    const dir = adapter === "ai_answers" ? "ai-answers" : adapter;
    return {
      id: spec.id,
      provider: spec.provider,
      kind: spec.isRead ? ("read" as const) : ("write" as const),
      readKind: spec.readKind ?? null,
      title: spec.title,
      endpoint: { method: spec.endpoint.method, url: spec.endpoint.url, docs: spec.endpoint.docs },
      spendEffect: spec.spendEffect,
      actionKinds: [...spec.actionKinds],
      receipt: { verification: spec.verification, what: RECEIPT_TEXT[spec.verification] },
      restriction: { automated: spec.restriction.automated, summary: spec.restriction.summary, alternative: spec.restriction.alternative ?? null, sources: spec.restriction.sources.map((s) => ({ url: s.url, readAt: s.readAt })) },
      status: { coded: true, provenOnFixtures: tests.length > 0, acceptedBySandbox: false, verifiedLive: false },
      code: existsSync(join(ROOT, "src/providers", dir)) ? `src/providers/${dir}` : `src/providers (${adapter})`,
      tests,
    };
  });

  const networks = CHANNELS.map((channel) => {
    const own = specs.filter((s) => s.spec.channel === channel);
    const without = own.length ? null : WITHOUT_OWN_OPERATIONS[channel];
    return {
      channel,
      providers: [...new Set(own.map((s) => s.spec.provider))].sort(),
      operations: own.map((s) => s.spec.id),
      coveredBy: without?.coveredBy ?? [],
      limitation: own.length ? (WITHOUT_OWN_OPERATIONS[channel]?.limitation ?? null) : (without?.limitation ?? null),
    };
  });

  const families = FAMILIES.map((f) => {
    const n = f.id.slice(0, 2);
    const block = familyBlock(allSrc, n);
    const channels = new Set(listsAfter(block, /\bchannels\s*[:=]/g, 160));
    if (/\bonSite\(/.test(block)) channels.add("overvoid_site");
    if (/\bplanChange\(/.test(block) && channels.size === 0) throw new Error(`family ${n}: planChange without channels`);
    const kinds = new Set<string>();
    for (const m of block.matchAll(/actionKind:\s*([^,}]*?(?:\?[^,}]*?:[^,}]*?)?)(?=,|\s*\})/g)) for (const s of (m[1] ?? "").matchAll(/"([a-z_]+)"/g)) kinds.add(s[1]!);
    if (/\bplanChange\(/.test(block)) kinds.add("modify_published");
    for (const k of ENGINE_KINDS[f.id] ?? []) kinds.add(k);
    if (kinds.has("cold_outreach")) for (const k of AFTER_COLD_OUTREACH) kinds.add(k);
    const literalOps = specs.filter((s) => quoted(s.spec.id).test(block)).map((s) => s.spec.id);
    const writes = new Set([
      ...specs.filter((s) => !s.spec.isRead && channels.has(s.spec.channel) && s.spec.actionKinds.some((k) => kinds.has(k))).map((s) => s.spec.id),
      ...literalOps.filter((id) => !byId.get(id)!.isRead),
      ...(f.id === "09-organic-social" ? specs.filter((s) => repliesOwnedBy09(s.spec)).map((s) => s.spec.id) : []),
    ]);
    const reads = new Set([...f.sourceKinds.map((s) => s.operation).filter((o): o is string => !!o && byId.has(o)), ...literalOps.filter((id) => byId.get(id)!.isRead)]);
    // What decides and makes this family's work is the agents' engine, and its check is theirs.
    for (const form of PIECE_FORMS.filter((x) => x.family === f.id && byId.has(x.operation))) (byId.get(form.operation)!.isRead ? reads : writes).add(form.operation);
    const text = readFileSync(join(ROOT, "tests/db/agents.test.ts"), "utf8");
    const exercised = specs.filter((s) => writes.has(s.spec.id) && quoted(s.spec.id).test(text)).map((s) => s.spec.id);
    const writeList = [...writes].sort();
    // The family's results and conversations are read by the shared steps on the networks it writes to.
    const writeChannels = new Set(writeList.map((id) => byId.get(id)!.channel));
    const replyChannels = new Set(writeList.filter((id) => byId.get(id)!.actionKinds.some((k) => k === "reply" || k === "requested_item")).map((id) => byId.get(id)!.channel));
    for (const { spec } of specs) {
      if (spec.readKind === "metrics" && (writeChannels.has(spec.channel) || (f.id === "13-paid" && spec.channel.endsWith("_ads")))) reads.add(spec.id);
      if (spec.readKind === "inbound" && replyChannels.has(spec.channel)) reads.add(spec.id);
    }
    const receipts = [...new Set(writeList.map((id) => byId.get(id)!.verification))].sort().map((v) => ({ verification: v, what: RECEIPT_TEXT[v] }));
    const metrics = listsAfter(block, /\bmetrics\s*:/g);
    return {
      id: f.id,
      name: f.name,
      code: `src/families/all.ts (F${n})`,
      triggers: [...f.triggers],
      successEvent: f.successEvent,
      sources: f.sourceKinds.map((s) => ({ id: s.id, operation: s.operation, needsAccount: s.needsAccount, extraction: s.extraction })),
      channels: [...channels].sort(),
      writes: writeList,
      reads: [...reads].sort(),
      receipts,
      metrics,
      metricsNote: metrics.length ? null : (METRICS_NOTE_BY_FAMILY[f.id] ?? null),
      nextDecision: NEXT_DECISION_BY_FAMILY[f.id] ?? NEXT_DECISION,
      executablePath: EXECUTABLE_PATH.map((s) => s.step),
      acceptance: { file: "tests/db/agents.test.ts", cases: caseTitles(text), operationsExercised: exercised },
    };
  });

  const writeOps = operations.filter((o) => o.kind === "write");
  const manifest: Manifest = {
    version: 1,
    generatedBy: "pnpm coverage:manifest (scripts/coverage-manifest.ts); checked in CI by tests/unit/coverage-manifest.test.ts",
    statusKinds: STATUS_KINDS,
    executablePath: EXECUTABLE_PATH.map((s) => ({ ...s })),
    sharedReads: SHARED_READS.map((r) => ({ ...r, operations: specs.filter((s) => s.spec.readKind === r.readKind).map((s) => s.spec.id) })),
    families,
    networks,
    operations,
    summary: {
      families: families.length,
      networks: networks.length,
      networksWithOwnOperations: networks.filter((n) => n.operations.length > 0).length,
      operations: { write: writeOps.length, read: operations.length - writeOps.length },
      coded: operations.filter((o) => o.status.coded).length,
      provenOnFixtures: operations.filter((o) => o.status.provenOnFixtures).length,
      acceptedBySandbox: operations.filter((o) => o.status.acceptedBySandbox).length,
      verifiedLive: operations.filter((o) => o.status.verifiedLive).length,
    },
  };
  return ManifestSchema.parse(manifest);
}

export function manifestJsonSchema(): unknown {
  return z.toJSONSchema(ManifestSchema, { target: "draft-2020-12" });
}

export const MANIFEST_PATH = join(ROOT, "coverage/manifest.json");
export const SCHEMA_PATH = join(ROOT, "coverage/manifest.schema.json");
export const serialize = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;
