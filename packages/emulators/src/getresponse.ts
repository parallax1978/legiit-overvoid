/**
 * GetResponse API v3 emulator, built from the documented request and response shapes (apidocs.getresponse.com/v3 and
 * the API reference's OpenAPI document, read 2026-12-19; see src/providers/getresponse/adapter.ts SOURCES). It
 * implements only what the documentation states:
 * - Authentication by `X-Auth-Token: api-key <key>`; an unknown key answers 401 with code 1014.
 * - Rate limits per 10-minute time frame: every response carries X-RateLimit-Limit, X-RateLimit-Remaining and
 *   X-RateLimit-Reset ("<n> seconds"); over the limit, 429 with code 1015 and context {currentLimit, timeToReset}.
 * - Error bodies {httpStatus, code, codeDescription, message, moreInfo, context, uuid}; 404 is code 1013.
 * - POST /newsletters (required subject, fromField, campaign, content, sendSettings; name and subject 2–128
 *   characters; 201 with newsletterId and sendMetrics). Creates are not idempotent: every call queues a new newsletter.
 * - GET /newsletters (query[name], query[type], query[sendOn][from], sort[sendOn], page, perPage with TotalCount,
 *   TotalPages and CurrentPage headers), GET /newsletters/{id}, GET /newsletters/{id}/statistics.
 * - GET /campaigns and /search-contacts (query[name] contains match), GET /accounts, GET /accounts/billing (listSize),
 *   GET /contacts (TotalCount header), POST /imports, GET /imports and GET /imports/{id}.
 * - Going over the plan's list size through an import is accepted, as GetResponse does, and recorded in
 *   `billingEvents` (an upgrade or list extension fee, per the help article), so tests can prove it never happens.
 */
import { json, type EmulatedRequest, type EmulatedResponse } from "./router";

export interface GrNewsletterRecord {
  newsletterId: string;
  name: string;
  subject: string;
  type: "broadcast" | "draft";
  campaignId: string;
  fromFieldId: string;
  replyToFieldId: string | null;
  content: { html: string; plain: string };
  flags: string[];
  trackOpens: string;
  sendSettings: Record<string, unknown>;
  createdOn: string;
  sendOn: string | null;
  sendMetrics: { status: "scheduled" | "in_progress" | "finished"; sent: string; total: string; delivered: string };
  stats: { sent: number; totalOpened: number; uniqueOpened: number; totalClicked: number; uniqueClicked: number; unsubscribed: number; bounced: number; complaints: number };
}

export interface GrImportRecord {
  importId: string;
  campaignId: string;
  status: "uploaded" | "review" | "approved" | "rejected" | "finished" | "canceled" | "to_review";
  createdOn: string;
  finishedOn: string | null;
  statistics: { uploaded: number; invalid: number; updated: number; addedToList: number };
}

export interface GetResponseEmulator {
  host: string;
  handle: (req: EmulatedRequest) => EmulatedResponse;
  /** API key -> account id. */
  apiKeys: Map<string, string>;
  campaigns: Map<string, { campaignId: string; name: string; isDefault: boolean }>;
  segments: Map<string, { searchContactId: string; name: string; emails: Set<string>; lists?: string[] }>;
  fromFields: Map<string, { fromFieldId: string; email: string; name: string }>;
  contacts: Array<{ contactId: string; email: string; campaignId: string; createdOn: string }>;
  newsletters: Map<string, GrNewsletterRecord>;
  imports: Map<string, GrImportRecord>;
  billing: { listSize: string; paymentPlan: string };
  /** Plan changes the provider would have made (list over the plan's size through an import). Must stay empty. */
  billingEvents: Array<{ at: string; reason: string }>;
  /** "instant": a newsletter finishes sending at once; "queued": it stays scheduled until finishSending(). */
  sendMode: "instant" | "queued";
  /** Imports finish at once unless "queued". */
  importMode: "instant" | "queued";
  rateLimit: { perWindow: number; windowSeconds: number };
  addCampaign(name: string, opts?: { campaignId?: string; isDefault?: boolean }): string;
  addSegment(name: string, emails: string[], id?: string, lists?: string[]): string;
  addFromField(email: string, name?: string, id?: string): string;
  addContacts(campaignId: string, emails: string[]): void;
  finishSending(newsletterId: string, opts?: { delivered?: number }): void;
  setStats(newsletterId: string, stats: Partial<GrNewsletterRecord["stats"]>): void;
}

const CODE_DESC: Record<number, string> = {
  1000: "General error of validation process, more details should be in context section",
  1001: "Related resource not found",
  1013: "Resource not found",
  1014: "Problem during authentication process, check headers!",
  1015: "Too many request to API, quota reached, please wait till next quota window",
};

let uuidSeq = 0;
const err = (httpStatus: number, code: number, message: string, context: Record<string, unknown> = {}, headers: Record<string, string> = {}): EmulatedResponse =>
  json(httpStatus, { httpStatus, code, codeDescription: CODE_DESC[code] ?? "Error", message, moreInfo: `https://apidocs.getresponse.com/en/v3/errors/${code}`, context, uuid: `00000000-0000-4000-8000-${String(++uuidSeq).padStart(12, "0")}` }, headers);

export function createGetResponseEmulator(opts: { now: () => Date; host?: string }): GetResponseEmulator {
  const host = opts.host ?? "getresponse.emulator.local";
  let seq = 1000;
  const id = (prefix: string) => `${prefix}${(++seq).toString(36)}`;
  const windows = new Map<string, { start: number; count: number }>();

  const emu: GetResponseEmulator = {
    host,
    handle: (req) => handle(req),
    apiKeys: new Map(),
    campaigns: new Map(),
    segments: new Map(),
    fromFields: new Map(),
    contacts: [],
    newsletters: new Map(),
    imports: new Map(),
    billing: { listSize: "1000", paymentPlan: "Monthly" },
    billingEvents: [],
    sendMode: "instant",
    importMode: "instant",
    rateLimit: { perWindow: 30_000, windowSeconds: 600 },
    addCampaign(name, o = {}) {
      const campaignId = o.campaignId ?? id("C");
      emu.campaigns.set(campaignId, { campaignId, name, isDefault: o.isDefault ?? false });
      return campaignId;
    },
    addSegment(name, emails, sid, lists) {
      const searchContactId = sid ?? id("S");
      emu.segments.set(searchContactId, { searchContactId, name, emails: new Set(emails.map((e) => e.toLowerCase())), lists });
      return searchContactId;
    },
    addFromField(email, name = "Sender", fid) {
      const fromFieldId = fid ?? id("F");
      emu.fromFields.set(fromFieldId, { fromFieldId, email, name });
      return fromFieldId;
    },
    addContacts(campaignId, emails) {
      for (const email of emails) emu.contacts.push({ contactId: id("k"), email: email.toLowerCase(), campaignId, createdOn: opts.now().toISOString() });
    },
    finishSending(newsletterId, o = {}) {
      const n = emu.newsletters.get(newsletterId);
      if (!n) return;
      const total = Number(n.sendMetrics.total);
      n.sendMetrics = { status: "finished", sent: String(total), total: String(total), delivered: String(o.delivered ?? total) };
      n.stats.sent = total;
    },
    setStats(newsletterId, stats) {
      const n = emu.newsletters.get(newsletterId);
      if (n) n.stats = { ...n.stats, ...stats };
    },
  };

  function limited(key: string): { res: EmulatedResponse | null; headers: Record<string, string> } {
    const now = opts.now().getTime();
    const ws = emu.rateLimit.windowSeconds * 1000;
    let w = windows.get(key);
    if (!w || now - w.start >= ws) {
      w = { start: now, count: 0 };
      windows.set(key, w);
    }
    w.count++;
    const left = Math.max(1, Math.ceil((w.start + ws - now) / 1000));
    const headers = { "x-ratelimit-limit": String(emu.rateLimit.perWindow), "x-ratelimit-remaining": String(Math.max(0, emu.rateLimit.perWindow - w.count)), "x-ratelimit-reset": `${left} seconds` };
    if (w.count <= emu.rateLimit.perWindow) return { res: null, headers };
    return { res: err(429, 1015, "You have reached your requests limit for this time window, please wait...", { currentLimit: emu.rateLimit.perWindow, timeToReset: `${left} seconds` }, headers), headers };
  }

  function page<T>(req: EmulatedRequest, rows: T[], headers: Record<string, string>): EmulatedResponse {
    const sp = req.url.searchParams;
    const perPage = Math.min(1000, Math.max(1, Number(sp.get("perPage") ?? 100) || 100));
    const p = Math.max(1, Number(sp.get("page") ?? 1) || 1);
    const totalPages = Math.max(1, Math.ceil(rows.length / perPage));
    return json(200, rows.slice((p - 1) * perPage, p * perPage), { ...headers, totalcount: String(rows.length), totalpages: String(totalPages), currentpage: String(p) });
  }

  const recipients = (n: { sendSettings: Record<string, unknown> }) => {
    const camp = new Set(((n.sendSettings.selectedCampaigns as string[] | undefined) ?? []).map(String));
    const segs = ((n.sendSettings.selectedSegments as string[] | undefined) ?? []).map((s) => emu.segments.get(String(s))).filter(Boolean);
    let pool = emu.contacts;
    if (camp.size) pool = pool.filter((c) => camp.has(c.campaignId));
    else if (!segs.length) pool = [];
    // Several parameters combine with AND logic (create-newsletter sendSettings).
    for (const s of segs) pool = pool.filter((c) => s!.emails.has(c.email));
    // selectedContacts narrows the selection with the others (AND logic, as NewNewsletter.sendSettings documents).
    const picked = n.sendSettings.selectedContacts as string[] | undefined;
    if (Array.isArray(picked)) {
      const ids = new Set(picked.map(String));
      pool = pool.filter((c) => ids.has(c.contactId));
    }
    return new Set(pool.map((c) => c.email)).size;
  };

  const render = (n: GrNewsletterRecord) => ({
    newsletterId: n.newsletterId,
    href: `https://api.getresponse.com/v3/newsletters/${n.newsletterId}`,
    name: n.name,
    type: n.type,
    status: "enabled",
    editor: "custom",
    subject: n.subject,
    fromField: { fromFieldId: n.fromFieldId },
    replyTo: n.replyToFieldId ? { fromFieldId: n.replyToFieldId } : null,
    campaign: { campaignId: n.campaignId, name: emu.campaigns.get(n.campaignId)?.name ?? null },
    sendOn: n.sendOn,
    sendSettings: n.sendSettings,
    sendMetrics: { ...n.sendMetrics },
    createdOn: n.createdOn,
    content: n.content,
    flags: n.flags,
  });

  function handle(req: EmulatedRequest): EmulatedResponse {
    const tok = /^api-key\s+(.+)$/i.exec(req.headers.get("x-auth-token") ?? "")?.[1]?.trim();
    const account = tok ? emu.apiKeys.get(tok) : undefined;
    if (!account) return err(401, 1014, "Unable to authenticate request. Check credentials or authentication method details", { authenticationType: "auth_token" });
    const rl = limited(account);
    if (rl.res) return rl.res;
    const h = rl.headers;
    const path = req.url.pathname.replace(/^\/v3(?=\/)/, "");
    const sp = req.url.searchParams;
    const nameQ = sp.get("query[name]");

    if (req.method === "GET" && path === "/accounts") return json(200, { accountId: account, email: "owner@example.test", href: "https://api.getresponse.com/v3/accounts" }, h);
    if (req.method === "GET" && path === "/accounts/billing") return json(200, { ...emu.billing }, h);
    if (req.method === "GET" && path === "/contacts") {
      const byList = req.url.searchParams.get("query[campaignId]");
      const rows = emu.contacts.filter((c) => !byList || c.campaignId === byList).sort((a, b) => (req.url.searchParams.get("sort[createdOn]")?.toUpperCase() === "DESC" ? -1 : 1) * (a.createdOn.localeCompare(b.createdOn) || a.contactId.localeCompare(b.contactId)));
      return page(req, rows.map((c) => ({ contactId: c.contactId, email: c.email, campaign: { campaignId: c.campaignId, href: `https://api.getresponse.com/v3/campaigns/${c.campaignId}` }, createdOn: c.createdOn, href: `https://api.getresponse.com/v3/contacts/${c.contactId}` })), h);
    }
    if (req.method === "GET" && path === "/campaigns") {
      const rows = [...emu.campaigns.values()].filter((c) => !nameQ || c.name.includes(nameQ)).map((c) => ({ campaignId: c.campaignId, name: c.name, isDefault: String(c.isDefault) }));
      return page(req, rows, h);
    }
    // FromField.isActive and isDefault are the strings "true" and "false"; the first address added is the default.
    if (req.method === "GET" && path === "/from-fields") {
      const active = req.url.searchParams.get("query[isActive]");
      const rows = [...emu.fromFields.values()].map((f, i) => ({ ...f, isActive: "true", isDefault: String(i === 0) })).filter((f) => !active || f.isActive === active);
      return page(req, rows, h);
    }
    if (req.method === "GET" && path === "/search-contacts") {
      const rows = [...emu.segments.values()].filter((s) => !nameQ || s.name.includes(nameQ)).map((s) => ({ searchContactId: s.searchContactId, name: s.name }));
      return page(req, rows, h);
    }

    const segOf = /^\/search-contacts\/([^/]+)$/.exec(path);
    if (req.method === "GET" && segOf) {
      const s = emu.segments.get(segOf[1]!);
      return s ? json(200, { searchContactId: s.searchContactId, name: s.name, subscribersType: ["subscribed"], sectionLogicOperator: "or", section: [{ campaignIdsList: s.lists ?? [], logicOperator: "and" }] }, h) : err(404, 1013, "Resource not found", {}, h);
    }

    // A segment's name is unique in the account (409, code 1008).
    if (req.method === "POST" && path === "/search-contacts") {
      const b = req.body ?? {};
      for (const k of ["name", "sectionLogicOperator", "section"]) if (b[k] === undefined) return err(400, 1000, `Property ${k} is required`, { property: k }, h);
      for (const s of b.section as Array<Record<string, any>>) {
        for (const k of ["campaignIdsList", "logicOperator", "subscriberCycle", "subscriptionDate"]) if (s[k] === undefined) return err(400, 1000, `Property ${k} is required`, { property: k }, h);
        for (const l of s.campaignIdsList as string[]) if (!emu.campaigns.has(String(l))) return err(400, 1001, "Related resource not found", { property: "campaignIdsList" }, h);
      }
      if ([...emu.segments.values()].some((s) => s.name === b.name)) return err(409, 1008, "Property value is already taken", { value: b.name }, h);
      const searchContactId = id("S");
      emu.segments.set(searchContactId, { searchContactId, name: String(b.name), emails: new Set(), lists: (b.section as Array<{ campaignIdsList: string[] }>).flatMap((s) => s.campaignIdsList) });
      return json(201, { searchContactId, name: b.name }, h);
    }

    if (req.method === "POST" && path === "/newsletters") {
      const b = req.body ?? {};
      for (const k of ["subject", "fromField", "campaign", "content", "sendSettings"]) if (b[k] === undefined) return err(400, 1000, `Property ${k} is required`, { property: k }, h);
      if (typeof b.subject !== "string" || b.subject.length < 2 || b.subject.length > 128) return err(400, 1000, "subject must be 2 to 128 characters", { property: "subject" }, h);
      if (b.name !== undefined && (typeof b.name !== "string" || b.name.length < 2 || b.name.length > 128)) return err(400, 1000, "name must be 2 to 128 characters", { property: "name" }, h);
      if (!emu.fromFields.has(String(b.fromField?.fromFieldId ?? ""))) return err(400, 1001, "Related resource not found", { property: "fromField.fromFieldId" }, h);
      if (!emu.campaigns.has(String(b.campaign?.campaignId ?? ""))) return err(400, 1001, "Related resource not found", { property: "campaign.campaignId" }, h);
      const html = b.content?.html ?? "";
      const plain = b.content?.plain ?? "";
      if (String(html).length > 524_288 || String(plain).length > 524_288) return err(400, 1000, "content exceeds 524288 characters", { property: "content" }, h);
      for (const c of (b.sendSettings?.selectedCampaigns ?? []) as string[]) if (!emu.campaigns.has(String(c))) return err(400, 1001, "Related resource not found", { property: "sendSettings.selectedCampaigns" }, h);
      for (const s of (b.sendSettings?.selectedSegments ?? []) as string[]) if (!emu.segments.has(String(s))) return err(400, 1001, "Related resource not found", { property: "sendSettings.selectedSegments" }, h);
      const now = opts.now().toISOString();
      const newsletterId = id("N");
      const rec: GrNewsletterRecord = {
        newsletterId, name: b.name ?? `newsletter ${newsletterId}`, subject: b.subject, type: b.type === "draft" ? "draft" : "broadcast", campaignId: String(b.campaign.campaignId),
        fromFieldId: String(b.fromField.fromFieldId), replyToFieldId: b.replyTo?.fromFieldId ?? null, content: { html, plain }, flags: Array.isArray(b.flags) ? b.flags : [], trackOpens: String(b.trackOpens ?? "true"),
        sendSettings: b.sendSettings, createdOn: now, sendOn: b.sendSettings?.sendOn?.date ?? now,
        sendMetrics: { status: "scheduled", sent: "0", total: "0", delivered: "0" },
        stats: { sent: 0, totalOpened: 0, uniqueOpened: 0, totalClicked: 0, uniqueClicked: 0, unsubscribed: 0, bounced: 0, complaints: 0 },
      };
      rec.sendMetrics.total = String(recipients(rec));
      emu.newsletters.set(newsletterId, rec);
      if (emu.sendMode === "instant" && rec.type === "broadcast") emu.finishSending(newsletterId);
      return json(201, render(rec), h);
    }
    if (req.method === "GET" && path === "/newsletters") {
      const type = sp.get("query[type]");
      const from = sp.get("query[sendOn][from]");
      let rows = [...emu.newsletters.values()].filter((n) => (!nameQ || n.name.includes(nameQ)) && (!type || n.type === type) && (!from || (n.sendOn ?? "") >= from));
      const dir = sp.get("sort[sendOn]") ?? sp.get("sort[createdOn]");
      if (dir) rows = rows.sort((a, b) => ((a.sendOn ?? a.createdOn) < (b.sendOn ?? b.createdOn) ? -1 : 1) * (dir === "DESC" ? -1 : 1));
      return page(req, rows.map(render), h);
    }
    const nl = /^\/newsletters\/([^/]+)(\/statistics)?$/.exec(path);
    if (req.method === "GET" && nl) {
      const n = emu.newsletters.get(decodeURIComponent(nl[1]!));
      if (!n) return err(404, 1013, "Resource not found", { resourceId: nl[1] }, h);
      if (!nl[2]) return json(200, render(n), h);
      if (n.sendMetrics.status === "scheduled") return json(200, [], h);
      const s = n.stats;
      return json(200, [{ timeInterval: `${n.createdOn}/P1D`, sent: s.sent, totalOpened: s.totalOpened, totalHumanOpened: s.totalOpened, uniqueOpened: s.uniqueOpened, uniqueHumanOpened: s.uniqueOpened, totalClicked: s.totalClicked, totalHumanClicked: s.totalClicked, uniqueClicked: s.uniqueClicked, uniqueHumanClicked: s.uniqueClicked, goals: 0, uniqueGoals: 0, forwarded: 0, unsubscribed: s.unsubscribed, bounced: s.bounced, complaints: s.complaints }], h);
    }

    if (req.method === "POST" && path === "/imports") {
      const b = req.body ?? {};
      for (const k of ["campaignId", "contacts", "fieldMapping"]) if (b[k] === undefined) return err(400, 1000, `Property ${k} is required`, { property: k }, h);
      if (!emu.campaigns.has(String(b.campaignId))) return err(400, 1001, "Related resource not found", { property: "campaignId" }, h);
      const mapping = (b.fieldMapping as string[]) ?? [];
      const ei = mapping.indexOf("email");
      if (ei < 0) return err(400, 1000, "fieldMapping must contain email", { property: "fieldMapping" }, h);
      const rows = (b.contacts as string[][]) ?? [];
      const before = emu.contacts.length;
      let added = 0;
      for (const row of rows) {
        const email = String(row[ei] ?? "").toLowerCase();
        if (emu.contacts.some((c) => c.email === email && c.campaignId === String(b.campaignId))) continue;
        emu.addContacts(String(b.campaignId), [email]);
        added++;
      }
      if (emu.contacts.length > Number(emu.billing.listSize) && before <= Number(emu.billing.listSize)) emu.billingEvents.push({ at: opts.now().toISOString(), reason: "list size over the plan after an API import: upgrade or list extension fee" });
      const importId = id("I");
      const rec: GrImportRecord = { importId, campaignId: String(b.campaignId), status: emu.importMode === "instant" ? "finished" : "uploaded", createdOn: opts.now().toISOString(), finishedOn: emu.importMode === "instant" ? opts.now().toISOString() : null, statistics: { uploaded: rows.length, invalid: 0, updated: rows.length - added, addedToList: added } };
      emu.imports.set(importId, rec);
      return json(201, renderImport(rec), h);
    }
    if (req.method === "GET" && path === "/imports") {
      const cid = sp.get("query[campaignId]");
      const from = sp.get("query[createdOn][from]");
      const rows = [...emu.imports.values()].filter((i) => (!cid || i.campaignId === cid) && (!from || i.createdOn >= from)).sort((a, b) => (a.createdOn < b.createdOn ? 1 : -1));
      return page(req, rows.map(renderImport), h);
    }
    const imp = /^\/imports\/([^/]+)$/.exec(path);
    if (req.method === "GET" && imp) {
      const i = emu.imports.get(decodeURIComponent(imp[1]!));
      return i ? json(200, renderImport(i), h) : err(404, 1013, "Resource not found", { resourceId: imp[1] }, h);
    }

    return err(404, 1013, `No route for ${req.method} ${path}`, {}, h);
  }

  const renderImport = (i: GrImportRecord) => ({ importId: i.importId, campaign: { campaignId: i.campaignId, name: emu.campaigns.get(i.campaignId)?.name ?? null }, status: i.status, statistics: i.statistics, createdOn: i.createdOn, finishedOn: i.finishedOn, href: `https://api.getresponse.com/v3/imports/${i.importId}` });

  return emu;
}
