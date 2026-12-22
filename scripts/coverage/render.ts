/**
 * docs/COVERAGE.md, rendered from coverage/manifest.json (brief section 10: the actual autonomous coverage of every
 * network, limitations per operation, genuine manual work and the alternate action, with missing credentials,
 * provider approval, engineering work, failed tests and deliberately disabled accounts kept apart). Generated, so it
 * cannot drift from the code: `pnpm coverage:manifest` writes it and `--check` fails CI when it is stale.
 */
type Op = {
  id: string; provider: string; kind: "write" | "read"; readKind: string | null; title: string;
  endpoint: { method: string; url: string; docs: string }; spendEffect: string; actionKinds: string[];
  receipt: { verification: string; what: string };
  restriction: { automated: string; summary: string; alternative: string | null; sources: Array<{ url: string; readAt: string }> };
  status: { coded: boolean; provenOnFixtures: boolean; acceptedBySandbox: boolean; verifiedLive: boolean };
  code: string; tests: string[];
};
type Net = { channel: string; providers: string[]; operations: string[]; coveredBy: string[]; limitation: string | null };
type Fam = { id: string; name: string; channels: string[]; writes: string[]; reads: string[]; sources: Array<{ operation: string | null; needsAccount: boolean }>; acceptance: { file: string; cases: string[] } };
export interface ManifestView { networks: Net[]; operations: Op[]; families: Fam[]; summary: any }

const AUTOMATED: Record<string, string> = {
  allowed: "allowed",
  allowed_with_conditions: "allowed, with the platform's conditions",
  not_allowed: "not allowed as unattended automation, so Overvoid does not run it on its own",
  unverified: "not yet verifiable",
};

/** What stands between the operation and live use, by kind (the brief's distinctions). Derived from the manifest. */
export function needs(op: Op, publicOps: Set<string> = new Set()): { kind: string; detail: string } {
  const s = op.restriction.summary;
  if (publicOps.has(op.id)) return { kind: "nothing (public source)", detail: "a signed-out read of public pages or feeds, at a gentle rate that follows robots.txt; no account, credential or grant" };
  if (op.provider === "site") return { kind: "DNS record and grant", detail: "the marketing host's DNS record (a Legiit-side request) and OV_SITE_ORIGIN, then the owner's grant; Overvoid serves the site itself" };
  if (s.startsWith("Legiit has no ")) return { kind: "Legiit engineering", detail: "Legiit's developers implement the contract it names (docs/LEGIIT-OVERVOID-DEVELOPER-HANDOFF.md); until then it reads and sends nothing" };
  if (op.restriction.automated === "unverified") return { kind: "provider rules unverified", detail: "the platform's current rules could not be read; the operation stays out of live use until they are verified" };
  if (op.restriction.automated === "not_allowed") return { kind: "provider rules", detail: op.restriction.alternative ? `alternative: ${op.restriction.alternative}` : "nothing is posted" };
  if (/\b(audit|App Review|review|approval|approved|Standard access|developer token|vetted|access level|Community Management)\b/i.test(s)) return { kind: "credentials, grant and provider approval", detail: "the provider's own access review named in the rule, then a connection and an account grant" };
  return { kind: "credentials and grant", detail: "a connection for the account, then the owner's grant on the dashboard" };
}

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n+/g, " ");
const statusText = (st: Op["status"]) => (st.verifiedLive ? "verified live" : st.acceptedBySandbox ? "accepted by a sandbox" : st.provenOnFixtures ? "proven on fixtures" : st.coded ? "coded" : "not built");

export function renderCoverage(m: ManifestView): string {
  const byId = new Map(m.operations.map((o) => [o.id, o]));
  // Operations a family reads as a source without an account (public pages and feeds).
  const publicOps = new Set(m.families.flatMap((f) => f.sources.filter((x) => x.operation && !x.needsAccount).map((x) => x.operation!)));
  const famFor = (opId: string) => m.families.filter((f) => f.writes.includes(opId) || f.reads.includes(opId)).map((f) => f.id.slice(0, 2));
  const lines: string[] = [
    "# Coverage",
    "",
    "Generated from `coverage/manifest.json` by `pnpm coverage:manifest`; do not edit by hand. The manifest is built from the code (provider operation registry, family modules, acceptance cases) and validated by `coverage/manifest.schema.json`; `pnpm coverage:manifest --check` fails CI when either is stale.",
    "",
    "## What this says and what it does not",
    "",
    `- **No write operation is live yet.** Overvoid is deployed, and no account is connected to it, so no operation that needs one has been verified live (BUILD_STATUS.md has the current stages, and the evidence for the public reads and the web search). Every status below is at most "proven on fixtures", meaning the real client code ran against an emulator built from the provider's published documentation. An operation becomes "verified live" automatically, on the deployed system, the first time a real action is confirmed by the independent checker.`,
    "- **Last successful run of every test named below:** the last full `pnpm verify` recorded in BUILD_STATUS.md, with its date and counts. A failing test fails CI, so a committed manifest never names a test that was failing when it was generated.",
    "- **Kinds of blocker are kept apart:** *credentials and grant* (an authorized person connects the account and grants it on the dashboard; docs/OWNER-CONNECTIONS.md), *provider approval* (the platform's own review, audit or access tier), *Legiit engineering* (a Legiit-side interface that does not exist yet; docs/LEGIIT-OVERVOID-DEVELOPER-HANDOFF.md), *provider rules unverified* (the platform's current rules could not be read, so the operation stays out of live use), and *deliberately not built* (the platform's rules exclude marketing automation). No account is disabled by default.",
    "- **Every operation is held to the same checks at send:** the standing grant, the seller rule, reviews A and B, rule C, purchase approval where money is involved, and verification by an independent checker. A reply or a change to published content waits for review whatever its channel (OD-14, OD-15).",
    "",
    "## Summary",
    "",
    `${m.summary.families} families; ${m.summary.networks} networks and surfaces (${m.summary.networksWithOwnOperations} with their own provider operations); ${m.summary.operations.write} write and ${m.summary.operations.read} read operations. Coded: ${m.summary.coded}. Proven on fixtures: ${m.summary.provenOnFixtures}. Accepted by a sandbox: ${m.summary.acceptedBySandbox}. Verified live: ${m.summary.verifiedLive}.`,
    "",
    "| Network | Operations | Needs before live use | Limitation or alternative |",
    "|---|---|---|---|",
  ];
  for (const n of m.networks) {
    const ops = n.operations.map((id) => byId.get(id)!).filter(Boolean);
    const kinds = [...new Set(ops.map((o) => needs(o, publicOps).kind))];
    const lim = n.limitation ?? [...new Set(ops.map((o) => o.restriction.alternative).filter(Boolean))].join(" ");
    lines.push(`| ${n.channel} | ${ops.length ? ops.length : `none of its own (uses ${n.coveredBy.join(", ") || "—"})`} | ${kinds.join("; ") || (n.coveredBy.length ? "as the operations it uses" : "deliberately not built")} | ${cell(lim || "—")} |`);
  }
  lines.push("", "## By network and operation", "");
  for (const n of m.networks) {
    lines.push(`### ${n.channel}`, "");
    if (n.limitation) lines.push(n.limitation, "");
    if (!n.operations.length) {
      lines.push(n.coveredBy.length ? `No operations of its own; it runs through ${n.coveredBy.map((c) => `\`${c}\``).join(", ")}.` : "No operations: deliberately not built.", "");
      continue;
    }
    lines.push("| Operation | Kind | Automation | Status | Needs | Receipt | Families | Tests |", "|---|---|---|---|---|---|---|---|");
    for (const id of n.operations) {
      const o = byId.get(id);
      if (!o) continue;
      const nd = needs(o, publicOps);
      lines.push(
        `| \`${o.id}\` ${cell(o.title)} | ${o.kind}${o.readKind ? ` (${o.readKind})` : ""}${o.spendEffect !== "none" ? `; spend: ${o.spendEffect}` : ""} | ${AUTOMATED[o.restriction.automated] ?? o.restriction.automated}: ${cell(o.restriction.summary)}${o.restriction.alternative ? ` **Permitted alternative (done by a person, never counted as an automated delivery):** ${cell(o.restriction.alternative)}` : ""} (rules read ${[...new Set(o.restriction.sources.map((s) => s.readAt))].join(", ")}) | ${statusText(o.status)} | ${nd.kind}: ${cell(nd.detail)} | ${o.receipt.verification}: ${cell(o.receipt.what)} | ${famFor(o.id).join(", ") || "—"} | ${o.tests.map((t) => `\`${t}\``).join("<br>")} |`,
      );
    }
    lines.push("");
  }
  lines.push("## Families and their acceptance cases", "", "| Family | Channels | Acceptance case | What it proves |", "|---|---|---|---|");
  for (const f of m.families) lines.push(`| ${f.id} ${cell(f.name)} | ${f.channels.join(", ") || "—"} | \`${f.acceptance.file}\` | ${cell(f.acceptance.cases.join("; "))} |`);
  lines.push("");
  return lines.join("\n");
}
