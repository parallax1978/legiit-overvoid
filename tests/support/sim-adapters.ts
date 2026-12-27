/**
 * Deterministic test doubles at the external boundary for the end-to-end pipeline test: an X-like network, an
 * email sender and a public web fetcher. They keep ledgers of every write so a test can check exactly what left
 * the system. They are test fixtures only and never registered outside tests.
 */
import type { DiscoveryItem, OperationSpec, ProviderAdapter } from "../../src/providers/types";

const R = { summary: "test double", automated: "allowed" as const, conditions: [], sources: [] };
const EP = (url: string) => ({ method: "GET", url, docs: "test double" });

export interface SimWorld {
  /** Listening items the X search returns on its next reads (consumed as read). */
  xSearch: DiscoveryItem[];
  /** Inbound replies and mentions on X (consumed as read). */
  xInbound: DiscoveryItem[];
  /** Inbound email (consumed as read). */
  mailInbound: DiscoveryItem[];
  /** Analytics sessions the visits read returns (consumed as read). */
  sessions: DiscoveryItem[];
  /** Public pages the web fetcher serves, by URL. */
  pages: Map<string, DiscoveryItem>;
  /** Every write that reached a provider. */
  writes: Array<{ op: string; key: string; payload: any; externalId: string }>;
  /** Engagement a delivered post earns, from what it says (the test's ground truth). */
  engagementOf: (payload: any) => number;
}

export function simWorld(): SimWorld {
  return {
    xSearch: [],
    xInbound: [],
    mailInbound: [],
    sessions: [],
    pages: new Map(),
    writes: [],
    // A question hook draws more replies and engagement than a statement in this world.
    engagementOf: (p) => (/^[^.?!]*\?/.test(String(p?.text ?? "")) ? 24 : 9),
  };
}

export function simAdapters(w: SimWorld): ProviderAdapter[] {
  const xOps: OperationSpec[] = [
    { id: "x.search.recent", provider: "simx", channel: "x", title: "search", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "discovery", restriction: R, endpoint: EP("https://simx/search") },
    { id: "x.users.posts", provider: "simx", channel: "x", title: "own posts", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "history", restriction: R, endpoint: EP("https://simx/me/posts") },
    { id: "x.mentions.read", provider: "simx", channel: "x", title: "mentions", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "inbound", restriction: R, endpoint: EP("https://simx/mentions") },
    { id: "x.posts.create", provider: "simx", channel: "x", title: "post", spendEffect: "none", actionKinds: ["original"], verification: "public_fetch", isRead: false, restriction: R, endpoint: { method: "POST", url: "https://simx/posts", docs: "test double" }, textLimit: { maxChars: 280, source: { url: "https://simx/docs", readAt: "2026-12-19" } } },
    { id: "x.posts.reply", provider: "simx", channel: "x", title: "reply", spendEffect: "none", actionKinds: ["reply", "requested_item"], verification: "public_fetch", isRead: false, restriction: R, endpoint: { method: "POST", url: "https://simx/posts", docs: "test double" } },
  ];
  const mail: OperationSpec[] = [
    { id: "gmail.messages.send", provider: "simmail", channel: "outreach", title: "send", spendEffect: "none", actionKinds: ["cold_outreach", "follow_up", "reply", "requested_item"], verification: "private_evidence", isRead: false, restriction: R, endpoint: { method: "POST", url: "https://simmail/send", docs: "test double" } },
    { id: "getresponse.drafts.save", provider: "simmail", channel: "email", title: "save a draft", spendEffect: "none", actionKinds: ["internal"], verification: "provider_read", isRead: false, restriction: R, endpoint: { method: "POST", url: "https://simmail/send", docs: "test double" } },
    { id: "gmail.inbox.read", provider: "simmail", channel: "outreach", title: "inbox", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "inbound", restriction: R, endpoint: EP("https://simmail/inbox") },
  ];
  const analytics: OperationSpec[] = [
    { id: "ga4.sessions.read", provider: "simga", channel: "analytics", title: "sessions", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "visits", restriction: R, endpoint: EP("https://simga/sessions") },
  ];
  const web: OperationSpec[] = [
    { id: "web.page.fetch", provider: "simweb", channel: "outreach", title: "fetch", spendEffect: "none", actionKinds: [], verification: "none", isRead: true, readKind: "discovery", restriction: R, endpoint: EP("https://simweb/") },
  ];

  const write = (op: string, key: string, payload: any) => {
    const prior = w.writes.find((x) => x.key === key);
    if (prior) return prior;
    const rec = { op, key, payload, externalId: `${op.split(".")[0]}-${w.writes.length + 1}` };
    w.writes.push(rec);
    return rec;
  };
  const drain = (q: DiscoveryItem[]) => q.splice(0, q.length);

  const simx: ProviderAdapter = {
    id: "simx", hostKeys: ["simx"], operations: xOps,
    async execute(_ctx, input) {
      const r = write(input.operation, input.actionKey, input.payload);
      return { outcome: "submitted", externalId: r.externalId, publicUrl: `https://simx/p/${r.externalId}` };
    },
    async reconcile(_ctx, input) {
      const r = w.writes.find((l) => l.key === input.actionKey);
      if (!r) return { state: "not_found", evidence: {} };
      return { state: "verified", evidence: { signedOutFetch: 200 }, externalId: r.externalId, publicUrl: `https://simx/p/${r.externalId}` };
    },
    async read(_ctx, input) {
      if (input.operation === "x.search.recent") return { items: drain(w.xSearch), cursor: {}, usage: { reads: 1 } };
      if (input.operation === "x.mentions.read") return { items: drain(w.xInbound), cursor: {}, usage: { reads: 1 } };
      return { items: [], cursor: {}, usage: { reads: 1 } };
    },
    async metrics(ctx, input) {
      // Totals as of the read, at the simulated clock's time.
      const at = ctx.now().toISOString();
      return { items: input.externalIds.flatMap((id) => {
        const r = w.writes.find((l) => l.externalId === id);
        const e = r ? w.engagementOf(r.payload) : null;
        return [{ externalId: id, metric: "engagements", value: e, observedAt: at }, { externalId: id, metric: "impressions", value: e === null ? null : e * 20, observedAt: at }];
      }) };
    },
    async probe() {
      return { ok: true, detail: "ok" };
    },
  };
  const simmail: ProviderAdapter = {
    id: "simmail", hostKeys: ["simmail"], operations: mail,
    async execute(_ctx, input) {
      const r = write(input.operation, input.actionKey, input.payload);
      return { outcome: "submitted", externalId: r.externalId };
    },
    async reconcile(_ctx, input) {
      const r = w.writes.find((l) => l.key === input.actionKey);
      if (!r) return { state: "not_found", evidence: {} };
      // Private send: verified from the provider's sent-message and thread record.
      return { state: "verified", evidence: { sentRecord: true, threadId: r.payload?.threadId ?? `thread-${r.externalId}` }, externalId: r.externalId };
    },
    async read(_ctx, input) {
      if (input.operation === "gmail.inbox.read") return { items: drain(w.mailInbound), cursor: {}, usage: { reads: 1 } };
      return { items: [], cursor: {}, usage: { reads: 1 } };
    },
    async probe() {
      return { ok: true, detail: "ok" };
    },
  };
  const simweb: ProviderAdapter = {
    id: "simweb", hostKeys: ["simweb"], operations: web,
    async execute() {
      return { outcome: "failed", failure: { class: "policy_denial", message: "read-only" } };
    },
    async reconcile() {
      return { state: "unknown", evidence: {} };
    },
    async read(_ctx, input) {
      const urls = (input.params.urls as string[] | undefined) ?? [];
      return { items: urls.map((u) => w.pages.get(u)).filter((p): p is DiscoveryItem => !!p), cursor: {}, usage: { reads: urls.length } };
    },
  };
  const simga: ProviderAdapter = {
    id: "simga", hostKeys: ["simga"], operations: analytics,
    async execute() {
      return { outcome: "failed", failure: { class: "policy_denial", message: "read-only" } };
    },
    async reconcile() {
      return { state: "unknown", evidence: {} };
    },
    async read(ctx, input) {
      // Every queued session is returned: the read states it covered the time since the previous reading (the first,
      // GA4's 7-day late-data window), as the real adapter states the days it read.
      const to = ctx.now().toISOString();
      const from = typeof input.cursor?.coveredTo === "string" ? input.cursor.coveredTo : new Date(ctx.now().getTime() - 7 * 86_400_000).toISOString();
      return { items: drain(w.sessions), cursor: { coveredTo: to }, usage: { reads: 1 }, covered: { from, to } };
    },
  };
  return [simx, simmail, simweb, simga];
}
