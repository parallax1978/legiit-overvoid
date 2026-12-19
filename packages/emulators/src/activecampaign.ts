/**
 * ActiveCampaign API v3 emulator, built from the documented request and response shapes on
 * developers.activecampaign.com/reference (read 2026-12-19; see src/providers/activecampaign/adapter.ts SOURCES). It
 * implements only what the reference states:
 * - Api-Token header; an unknown token answers 403 (the errors page: "could not be authenticated or ... not authorized").
 * - 5 requests per second per account; over it, 429 with Retry-After, RateLimit-Limit and RateLimit-Remaining.
 * - POST /api/3/campaign {name, type, canSplitContent} → 200 {id, name, type, canSplitContent}; 400 {errors: [...]}.
 * - POST /api/3/messages {message: {fromname, fromemail, reply2, ...}} → 201 {message: {..., id}}; 422 on missing fields.
 * - POST /api/3/campaignMessages {campaignMessage: {campaignid, messageid}} → 201, or 200 with the existing link.
 * - GET /api/3/campaigns/{id}/campaignMessages (read only), PUT /api/3/campaigns/{id}/edit (406 on an empty body,
 *   404 when missing, no extra properties), PUT /api/3/campaigns/{id}/enable (200 {succeeded: 1|0, message}).
 * - GET /api/3/campaigns (filters[name] contains match), GET /api/3/campaigns/{id} (404 when missing),
 *   GET /api/3/campaigns/{id}/reportTotals (404 when no totals), GET /api/3/lists (filters[name]), GET /api/3/users/me.
 * Sending is simulated: an enabled campaign whose scheduled date has come sends to the contacts of its lists
 * ("instant"), stays scheduled ("queued"), or waits in ActiveCampaign's review (status 7, "review").
 */
import { json, type EmulatedRequest, type EmulatedResponse } from "./router";

export interface AcCampaignRecord {
  id: string;
  name: string;
  type: string;
  status: string; // "0".."7"
  listIds: number[];
  segmentId: string | null;
  addressId: number | null;
  scheduledDate: string | null;
  readTracking: boolean;
  linkTracking: boolean;
  replyTracking: boolean;
  gaTracking: boolean;
  publicArchive: boolean;
  messageIds: string[];
  cdate: string;
  ldate: string | null;
  totals: { sendAmt: number; totalAmt: number; uniqueOpens: number; subscriberClicks: number; uniqueLinkClicks: number; totalBounces: number; unsubscribes: number };
}

export interface ActiveCampaignEmulator {
  host: string;
  handle: (req: EmulatedRequest) => EmulatedResponse;
  tokens: Set<string>;
  lists: Map<string, { id: string; name: string; subscribers: number }>;
  campaigns: Map<string, AcCampaignRecord>;
  messages: Map<string, Record<string, unknown>>;
  sendMode: "instant" | "queued" | "review";
  rateLimit: { perSecond: number };
  addList(name: string, subscribers: number): string;
  setTotals(campaignId: string, totals: Partial<AcCampaignRecord["totals"]>): void;
}

const EDIT_FIELDS = new Set(["name", "type", "segmentId", "addressId", "listIds", "replyTrackingEnabled", "linkTrackingEnabled", "googleAnalyticsLinkTrackingEnabled", "googleAnalyticsCampaignName", "readTrackingEnabled", "sendToExistingSubscribers", "canSplitContent", "recurring", "responderDaysOffset", "responderHoursOffset", "scheduledDate", "reminderField", "reminderOffset", "reminderOffsetType", "reminderType", "rssInterval", "splitType", "splitWinnerWaitPeriod", "splitWinnerWaitPeriodType", "publicCampaignArchive"]);
const TYPES = new Set(["single", "recurring", "split", "responder", "reminder", "special", "activerss", "text"]);

export function createActiveCampaignEmulator(opts: { now: () => Date; host?: string }): ActiveCampaignEmulator {
  const host = opts.host ?? "activecampaign.emulator.local";
  let seq = 100;
  const nextId = () => String(++seq);
  const second = new Map<string, { at: number; count: number }>();

  const emu: ActiveCampaignEmulator = {
    host,
    handle: (req) => handle(req),
    tokens: new Set(),
    lists: new Map(),
    campaigns: new Map(),
    messages: new Map(),
    sendMode: "instant",
    rateLimit: { perSecond: 5 },
    addList(name, subscribers) {
      const id = nextId();
      emu.lists.set(id, { id, name, subscribers });
      return id;
    },
    setTotals(campaignId, totals) {
      const c = emu.campaigns.get(campaignId);
      if (c) c.totals = { ...c.totals, ...totals };
    },
  };

  const render = (c: AcCampaignRecord) => ({
    type: c.type, name: c.name, status: c.status, segmentid: c.segmentId ?? "0", addressid: String(c.addressId ?? 0),
    cdate: c.cdate, mdate: c.cdate, sdate: c.status === "0" ? null : c.scheduledDate, ldate: c.ldate,
    send_amt: String(c.totals.sendAmt), total_amt: String(c.totals.totalAmt), uniqueopens: String(c.totals.uniqueOpens), subscriberclicks: String(c.totals.subscriberClicks),
    uniquelinkclicks: String(c.totals.uniqueLinkClicks), hardbounces: String(c.totals.totalBounces), softbounces: "0", unsubscribes: String(c.totals.unsubscribes),
    trackreads: c.readTracking ? "1" : "0", tracklinks: c.linkTracking ? "all" : "none", public: c.publicArchive ? "1" : "0", id: c.id,
  });

  function send(c: AcCampaignRecord) {
    const due = !c.scheduledDate || Date.parse(c.scheduledDate) <= opts.now().getTime();
    if (emu.sendMode === "review") {
      c.status = "7";
      return;
    }
    if (emu.sendMode === "queued" || !due) return;
    const total = c.listIds.reduce((a, id) => a + (emu.lists.get(String(id))?.subscribers ?? 0), 0);
    c.status = "5";
    c.ldate = opts.now().toISOString();
    c.totals.sendAmt = total;
    c.totals.totalAmt = total;
  }

  function handle(req: EmulatedRequest): EmulatedResponse {
    const token = req.headers.get("api-token");
    if (!token || !emu.tokens.has(token)) return json(403, { message: "Forbidden" });
    const nowMs = opts.now().getTime();
    const s = second.get(token);
    if (!s || nowMs - s.at >= 1000) second.set(token, { at: nowMs, count: 1 });
    else if (++s.count > emu.rateLimit.perSecond) return json(429, { message: "Too Many Requests" }, { "retry-after": "1", "ratelimit-limit": String(emu.rateLimit.perSecond), "ratelimit-remaining": "0" });

    const path = req.url.pathname.replace(/^\/api\/3/, "");
    const sp = req.url.searchParams;
    const b = req.body ?? {};

    if (req.method === "GET" && path === "/users/me") return json(200, { user: { id: "1", username: "owner", email: "owner@example.test" } });
    if (req.method === "GET" && path === "/lists") {
      const q = sp.get("filters[name]");
      const rows = [...emu.lists.values()].filter((l) => !q || l.name.includes(q)).map((l) => ({ id: l.id, name: l.name, active_subscribers: String(l.subscribers) }));
      return json(200, { lists: rows, meta: { total: String(rows.length) } });
    }
    if (req.method === "POST" && path === "/campaign") {
      const errors: string[] = [];
      if (typeof b.name !== "string" || !b.name) errors.push("Field name is required");
      if (typeof b.type !== "string") errors.push("Field type must be of type string");
      else if (!TYPES.has(b.type)) errors.push("Field type has an invalid value");
      if (errors.length) return json(400, { errors });
      const id = nextId();
      emu.campaigns.set(id, {
        id, name: b.name, type: b.type, status: "0", listIds: [], segmentId: null, addressId: null, scheduledDate: null, readTracking: true, linkTracking: true, replyTracking: false, gaTracking: false, publicArchive: true,
        messageIds: [], cdate: opts.now().toISOString(), ldate: null, totals: { sendAmt: 0, totalAmt: 0, uniqueOpens: 0, subscriberClicks: 0, uniqueLinkClicks: 0, totalBounces: 0, unsubscribes: 0 },
      });
      return json(200, { id: Number(id), name: b.name, type: b.type, canSplitContent: b.canSplitContent === true });
    }
    if (req.method === "GET" && path === "/campaigns") {
      const q = sp.get("filters[name]");
      const rows = [...emu.campaigns.values()].filter((c) => !q || c.name.includes(q)).map(render);
      return json(200, { campaigns: rows, meta: { total: String(rows.length) } });
    }
    if (req.method === "POST" && path === "/messages") {
      const m = b.message;
      if (!m || typeof m !== "object") return json(400, {});
      const missing = ["fromname", "fromemail", "reply2"].filter((k) => !m[k]);
      if (missing.length) return json(422, { errors: missing.map((k) => ({ title: `The message ${k} was not provided.`, source: { pointer: `/data/attributes/${k}` } })) });
      const id = nextId();
      emu.messages.set(id, { ...m, id });
      return json(201, { message: { ...m, id } });
    }
    if (req.method === "POST" && path === "/campaignMessages") {
      const cm = b.campaignMessage;
      if (!cm || cm.campaignid === undefined) return json(400, { errors: [{ title: "campaignid is required" }] });
      const c = emu.campaigns.get(String(cm.campaignid));
      if (!c) return json(403, { message: "Forbidden" });
      const mid = String(cm.messageid ?? "");
      if (c.messageIds.includes(mid)) return json(200, { campaignMessage: { campaignid: c.id, messageid: mid } });
      c.messageIds.push(mid);
      return json(201, { campaignMessage: { campaignid: c.id, messageid: mid, send_amt: "0", total_amt: "0" } });
    }

    const one = /^\/campaigns\/(\d+)(?:\/(campaignMessages|edit|enable|reportTotals))?$/.exec(path);
    if (one) {
      const c = emu.campaigns.get(one[1]!);
      const sub = one[2];
      if (req.method === "GET" && !sub) return c ? json(200, { campaign: render(c) }) : json(404, { message: `No Result found for Campaign with id ${one[1]}` });
      if (req.method === "GET" && sub === "campaignMessages") {
        if (!c) return json(404, { message: `No Result found for Campaign with id ${one[1]}` });
        return json(200, { campaignMessages: c.messageIds.map((mid) => ({ messageid: mid, campaignid: c.id, send_amt: String(c.totals.sendAmt), total_amt: String(c.totals.totalAmt), subject: String(emu.messages.get(mid)?.subject ?? "") })) });
      }
      if (req.method === "PUT" && sub === "edit") {
        if (!req.rawBody || !Object.keys(b).length) return json(406, { message: "Empty request body" });
        if (!c) return json(404, { message: "Campaign not found" });
        const extra = Object.keys(b).filter((k) => !EDIT_FIELDS.has(k));
        if (extra.length) return json(400, { message: "Validation failed", errors: extra.map((k) => `Field ${k} is not allowed`) });
        if (b.listIds !== undefined) c.listIds = (b.listIds as number[]).map(Number);
        if (b.segmentId !== undefined) c.segmentId = String(b.segmentId);
        if (b.addressId !== undefined) c.addressId = Number(b.addressId);
        if (b.scheduledDate !== undefined) c.scheduledDate = b.scheduledDate === null ? null : String(b.scheduledDate);
        if (b.readTrackingEnabled !== undefined) c.readTracking = b.readTrackingEnabled === true;
        if (b.linkTrackingEnabled !== undefined) c.linkTracking = b.linkTrackingEnabled === true;
        if (b.replyTrackingEnabled !== undefined) c.replyTracking = b.replyTrackingEnabled === true;
        if (b.googleAnalyticsLinkTrackingEnabled !== undefined) c.gaTracking = b.googleAnalyticsLinkTrackingEnabled === true;
        if (b.publicCampaignArchive !== undefined) c.publicArchive = b.publicCampaignArchive === true;
        return json(200, { id: Number(c.id), name: c.name, type: c.type, canSplitContent: false, segmentId: Number(c.segmentId ?? 0), scheduledDate: c.scheduledDate, addressId: c.addressId ?? 0, publicCampaignArchive: c.publicArchive, googleAnalyticsLinkTrackingEnabled: c.gaTracking, googleAnalyticsCampaignName: "", readTrackingEnabled: c.readTracking, linkTrackingEnabled: c.linkTracking, replyTrackingEnabled: c.replyTracking, status: Number(c.status), listIds: c.listIds.length ? c.listIds : null });
      }
      if (req.method === "PUT" && sub === "enable") {
        if (!c) return json(200, { succeeded: 0, message: "Campaign not found." });
        if (c.status !== "0" && c.status !== "6") return json(200, { succeeded: 0, message: "Campaign is neither a draft nor disabled." });
        c.status = "1";
        send(c);
        return json(200, { succeeded: 1, message: "Campaign updated." });
      }
      if (req.method === "GET" && sub === "reportTotals") {
        if (!c || c.status === "0" || c.status === "1") return json(404, { errors: [{ status: "404", detail: `No report totals found for campaign ${one[1]}.` }] });
        const t = c.totals;
        return json(200, { ldate: c.ldate, status: Number(c.status), type: c.type, messageId: c.messageIds.join(","), totalAmt: t.totalAmt, sendAmt: t.sendAmt, uniqueOpens: t.uniqueOpens, verifiedUniqueOpens: t.uniqueOpens, uniqueLinkClicks: t.uniqueLinkClicks, subscriberClicks: t.subscriberClicks, unsubscribes: t.unsubscribes, forwards: 0, uniqueForwards: 0, uniqueReplies: 0, updates: 0, totalBounces: t.totalBounces, socialShares: 0, replies: null, bounces: null, shares: null, revenue: [] });
      }
    }
    return json(404, { message: `No route for ${req.method} ${path}` });
  }

  return emu;
}
