/**
 * Bluesky / AT Protocol emulator, built from the documented XRPC shapes (read 2026-12-19; see
 * src/providers/bluesky/adapter.ts SOURCES). Two hosts, as in production:
 * - the account's PDS (`handle`): com.atproto.server.createSession, com.atproto.repo.createRecord / getRecord /
 *   listRecords, and authenticated app.bsky reads proxied to the AppView (getPosts, searchPosts, getAuthorFeed,
 *   listNotifications);
 * - the public AppView (`handleAppView`): unauthenticated app.bsky.feed.getPosts, searchPosts and getAuthorFeed.
 *
 * Documented behaviour only:
 * - XRPC errors are JSON {error, message}; 400 InvalidRequest / ExpiredToken / InvalidToken / RecordNotFound /
 *   AccountTakedown / AuthFactorTokenRequired, 401 AuthMissing, 429 when a rate limit is exceeded (the XRPC spec says
 *   "there may be a Retry-After header", which the emulator sends).
 * - app.bsky.feed.post validation: text and createdAt required, text at most 300 graphemes and 3,000 bytes, facet
 *   byte ranges inside the text, reply refs with uri and cid.
 * - Record keys default to TIDs (13 base32-sortable characters from the clock).
 * - Content write limits per account: 5,000 points per hour, CREATE = 3 points; createSession 30 per 5 minutes.
 * - postView counts; viewCount only for the authenticated author and only from 100 views.
 * - An account labelled !no-unauthenticated still has its posts served, with the label, which tells apps to hide
 *   them from logged-out users (the "accepted but not public" condition). A record the AppView has not indexed yet
 *   is in the repository but not in AppView responses.
 */
import { bearer, json, type EmulatedRequest, type EmulatedResponse } from "./router";

export interface BskyAccount {
  did: string;
  handle: string;
  appPassword: string | null;
  /** Account labels, e.g. "!no-unauthenticated". */
  labels: string[];
  status?: "takendown" | "suspended" | "deactivated";
}

export interface BskyRecord {
  uri: string;
  cid: string;
  did: string;
  rkey: string;
  value: Record<string, any>;
  indexedAt: string;
  /** False while the AppView has not indexed the record yet. */
  indexed: boolean;
  counts: { likeCount: number; repostCount: number; replyCount: number; quoteCount: number; bookmarkCount: number };
  /** Author-only approximate views; omitted below 100 as documented. */
  views: number;
}

export interface BlueskyEmulator {
  host: string;
  appViewHost: string;
  handle: (req: EmulatedRequest) => EmulatedResponse;
  handleAppView: (req: EmulatedRequest) => EmulatedResponse;
  accounts: Map<string, BskyAccount>;
  records: Map<string, BskyRecord>;
  /** access token -> did */
  tokens: Map<string, string>;
  addAccount(a: Partial<BskyAccount> & { did: string; handle: string }): BskyAccount;
  /** A post by another account (a listening item, a reply or a mention). */
  seedPost(p: { did: string; text: string; replyTo?: string; mentions?: string[]; indexedAt?: string; counts?: Partial<BskyRecord["counts"]>; views?: number }): BskyRecord;
  /** Records created from now on stay unindexed (AppView lag). */
  holdIndexing: boolean;
  limits: { pointsPerHour: number; sessionsPer5Min: number };
}

const err = (status: number, error: string, message: string, headers: Record<string, string> = {}) => json(status, { error, message }, headers);
const S32 = "234567abcdefghijklmnopqrstuvwxyz";

function graphemes(text: string): number {
  let n = 0;
  for (const _ of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)) n++;
  return n;
}

export function createBlueskyEmulator(opts: { now: () => Date; host?: string; appViewHost?: string }): BlueskyEmulator {
  const host = opts.host ?? "bsky_pds.emulator.local";
  const appViewHost = opts.appViewHost ?? "bsky_appview.emulator.local";
  const accounts = new Map<string, BskyAccount>();
  const records = new Map<string, BskyRecord>();
  const tokens = new Map<string, string>();
  const points = new Map<string, number[]>(); // did -> timestamps (ms) of 1-point units
  const sessions = new Map<string, number[]>();
  let lastTid = 0n;
  let cidSeq = 0;
  let tokenSeq = 0;

  const tid = () => {
    let t = (BigInt(opts.now().getTime()) * 1000n) << 10n;
    if (t <= lastTid) t = lastTid + 1n;
    lastTid = t;
    let s = "";
    for (let i = 0; i < 13; i++) {
      s = S32[Number(t & 31n)] + s;
      t >>= 5n;
    }
    return s;
  };
  const cid = () => `bafyreie${String(++cidSeq).padStart(10, "0")}emu`;
  const byIdentifier = (id: string) => [...accounts.values()].find((a) => a.did === id || a.handle === id) ?? null;

  const addRecord = (did: string, value: Record<string, any>, extra: Partial<BskyRecord> = {}): BskyRecord => {
    const rkey = extra.rkey ?? tid();
    const uri = `at://${did}/app.bsky.feed.post/${rkey}`;
    const rec: BskyRecord = {
      uri, cid: cid(), did, rkey, value, indexedAt: extra.indexedAt ?? opts.now().toISOString(), indexed: extra.indexed ?? !emu.holdIndexing,
      counts: { likeCount: 0, repostCount: 0, replyCount: 0, quoteCount: 0, bookmarkCount: 0, ...extra.counts }, views: extra.views ?? 0,
    };
    records.set(uri, rec);
    const parent = value.reply?.parent?.uri ? records.get(value.reply.parent.uri) : null;
    if (parent) parent.counts.replyCount++;
    return rec;
  };

  const postView = (r: BskyRecord, viewerDid: string | null) => {
    const a = accounts.get(r.did);
    const v: Record<string, unknown> = {
      uri: r.uri, cid: r.cid,
      author: { did: r.did, handle: a?.handle ?? "handle.invalid", labels: (a?.labels ?? []).map((val) => ({ src: r.did, uri: `at://${r.did}/app.bsky.actor.profile/self`, val, cts: r.indexedAt })) },
      record: r.value, indexedAt: r.indexedAt, ...r.counts, labels: [],
    };
    if (viewerDid === r.did && r.views >= 100) v.viewCount = r.views;
    return v;
  };

  /** Resolve the bearer token: null when absent, "invalid" for an unknown one. */
  const viewer = (req: EmulatedRequest): { did: string | null; error: EmulatedResponse | null } => {
    const t = bearer(req);
    if (!t) return { did: null, error: null };
    const did = tokens.get(t);
    return did ? { did, error: null } : { did: null, error: err(400, "InvalidToken", "Token could not be verified") };
  };
  const requireAuth = (req: EmulatedRequest): { did: string } | { error: EmulatedResponse } => {
    const v = viewer(req);
    if (v.error) return { error: v.error };
    if (!v.did) return { error: err(401, "AuthMissing", "Authentication Required") };
    return { did: v.did };
  };

  const takePoints = (did: string, n: number): EmulatedResponse | null => {
    const nowMs = opts.now().getTime();
    const list = (points.get(did) ?? []).filter((t) => t > nowMs - 3_600_000);
    if (list.length + n > emu.limits.pointsPerHour) {
      points.set(did, list);
      const reset = Math.ceil(((list[0] ?? nowMs) + 3_600_000 - nowMs) / 1000);
      return err(429, "RateLimitExceeded", "Rate Limit Exceeded", { "retry-after": String(reset) });
    }
    for (let i = 0; i < n; i++) list.push(nowMs);
    points.set(did, list);
    return null;
  };

  const validatePost = (rec: any): string | null => {
    if (!rec || typeof rec !== "object") return "Record must be an object";
    if (typeof rec.text !== "string") return 'Record must have the property "text"';
    if (typeof rec.createdAt !== "string" || Number.isNaN(Date.parse(rec.createdAt))) return 'Record must have the property "createdAt"';
    if (new TextEncoder().encode(rec.text).byteLength > 3_000) return "Record/text must not be longer than 3000 characters";
    if (graphemes(rec.text) > 300) return "Record/text must not be longer than 300 graphemes";
    const len = new TextEncoder().encode(rec.text).byteLength;
    for (const f of rec.facets ?? []) {
      const s = f?.index?.byteStart;
      const e = f?.index?.byteEnd;
      if (!Number.isInteger(s) || !Number.isInteger(e) || s < 0 || e > len || s >= e) return "Record/facets/index is out of range";
    }
    if (rec.reply) for (const k of ["root", "parent"]) if (typeof rec.reply[k]?.uri !== "string" || typeof rec.reply[k]?.cid !== "string") return `Record/reply/${k} must have uri and cid`;
    if (Array.isArray(rec.langs) && rec.langs.length > 3) return "Record/langs must not have more than 3 elements";
    return null;
  };

  const page = <T>(list: T[], req: EmulatedRequest, max: number, def: number) => {
    const limit = Number(req.url.searchParams.get("limit") ?? def);
    if (!Number.isInteger(limit) || limit < 1 || limit > max) return { error: err(400, "InvalidRequest", `limit must be between 1 and ${max}`) };
    const start = Number(req.url.searchParams.get("cursor") ?? 0) || 0;
    const slice = list.slice(start, start + limit);
    return { slice, cursor: start + limit < list.length ? String(start + limit) : undefined };
  };

  const feedReads = (req: EmulatedRequest, nsid: string, viewerDid: string | null): EmulatedResponse | null => {
    const qp = req.url.searchParams;
    const visible = () => [...records.values()].filter((r) => r.indexed && !accounts.get(r.did)?.status);
    if (nsid === "app.bsky.feed.getPosts") {
      const uris = qp.getAll("uris");
      if (!uris.length) return err(400, "InvalidRequest", 'Error: Params must have the property "uris"');
      if (uris.length > 25) return err(400, "InvalidRequest", "Error: uris must not have more than 25 elements");
      const posts = uris.map((u) => records.get(u)).filter((r): r is BskyRecord => !!r && r.indexed && !accounts.get(r.did)?.status).map((r) => postView(r, viewerDid));
      return json(200, { posts });
    }
    if (nsid === "app.bsky.feed.searchPosts") {
      const q = (qp.get("q") ?? "").toLowerCase();
      if (!q) return err(400, "InvalidRequest", 'Error: Params must have the property "q"');
      const since = qp.get("since");
      const author = qp.get("author");
      const list = visible()
        .filter((r) => String(r.value.text ?? "").toLowerCase().includes(q))
        .filter((r) => !since || r.indexedAt >= since)
        .filter((r) => !author || r.did === author || accounts.get(r.did)?.handle === author)
        .sort((a, b) => (a.indexedAt < b.indexedAt ? 1 : a.indexedAt > b.indexedAt ? -1 : 0));
      const p = page(list, req, 100, 25);
      if ("error" in p) return p.error!;
      return json(200, { posts: p.slice.map((r) => postView(r, viewerDid)), cursor: p.cursor, hitsTotal: list.length });
    }
    if (nsid === "app.bsky.feed.getAuthorFeed") {
      const actor = byIdentifier(qp.get("actor") ?? "");
      if (!actor) return err(400, "InvalidRequest", "Profile not found");
      const list = visible().filter((r) => r.did === actor.did).sort((a, b) => (a.rkey < b.rkey ? 1 : -1));
      const p = page(list, req, 100, 50);
      if ("error" in p) return p.error!;
      return json(200, { feed: p.slice.map((r) => ({ post: postView(r, viewerDid) })), cursor: p.cursor });
    }
    return null;
  };

  const handle = (req: EmulatedRequest): EmulatedResponse => {
    const nsid = req.url.pathname.replace(/^\/xrpc\//, "");
    const qp = req.url.searchParams;

    if (req.method === "POST" && nsid === "com.atproto.server.createSession") {
      const { identifier, password } = req.body ?? {};
      if (typeof identifier !== "string" || typeof password !== "string") return err(400, "InvalidRequest", 'Input must have the properties "identifier" and "password"');
      const a = byIdentifier(identifier);
      const nowMs = opts.now().getTime();
      const key = a?.did ?? identifier;
      const recent = (sessions.get(key) ?? []).filter((t) => t > nowMs - 300_000);
      if (recent.length >= emu.limits.sessionsPer5Min) return err(429, "RateLimitExceeded", "Rate Limit Exceeded", { "retry-after": String(Math.ceil((recent[0]! + 300_000 - nowMs) / 1000)) });
      recent.push(nowMs);
      sessions.set(key, recent);
      if (!a || !a.appPassword || a.appPassword !== password) return err(401, "AuthMissing", "Invalid identifier or password");
      if (a.status === "takendown") return err(400, "AccountTakedown", "Account has been taken down");
      const accessJwt = `emu-access-${++tokenSeq}`;
      tokens.set(accessJwt, a.did);
      return json(200, { accessJwt, refreshJwt: `emu-refresh-${tokenSeq}`, handle: a.handle, did: a.did, active: !a.status, ...(a.status ? { status: a.status } : {}) });
    }

    if (req.method === "POST" && nsid === "com.atproto.repo.createRecord") {
      const auth = requireAuth(req);
      if ("error" in auth) return auth.error;
      const b = req.body ?? {};
      const repo = byIdentifier(String(b.repo ?? ""));
      if (!repo || repo.did !== auth.did) return err(400, "InvalidRequest", "Invalid repo: the repo must be the authenticated account");
      if (b.collection !== "app.bsky.feed.post") return err(400, "InvalidRequest", "Unsupported collection in this emulator");
      if (b.rkey !== undefined && (typeof b.rkey !== "string" || !/^[A-Za-z0-9._~:-]{1,512}$/.test(b.rkey) || b.rkey === "." || b.rkey === "..")) return err(400, "InvalidRequest", "Invalid record key");
      if (b.rkey && records.has(`at://${auth.did}/app.bsky.feed.post/${b.rkey}`)) return err(400, "InvalidRequest", "Record already exists");
      if (b.validate !== false) {
        const bad = validatePost(b.record);
        if (bad) return err(400, "InvalidRequest", `Invalid app.bsky.feed.post record: ${bad}`);
      }
      const limited = takePoints(auth.did, 3);
      if (limited) return limited;
      const rec = addRecord(auth.did, b.record, b.rkey ? { rkey: b.rkey } : {});
      return json(200, { uri: rec.uri, cid: rec.cid, commit: { cid: cid(), rev: rec.rkey }, validationStatus: "valid" });
    }

    if (req.method === "GET" && nsid === "com.atproto.repo.getRecord") {
      const repo = byIdentifier(qp.get("repo") ?? "");
      if (!repo) return err(400, "InvalidRequest", "Could not find repo");
      const r = records.get(`at://${repo.did}/${qp.get("collection")}/${qp.get("rkey")}`);
      if (!r) return err(400, "RecordNotFound", "Could not locate record");
      return json(200, { uri: r.uri, cid: r.cid, value: r.value });
    }

    if (req.method === "GET" && nsid === "com.atproto.repo.listRecords") {
      const repo = byIdentifier(qp.get("repo") ?? "");
      if (!repo) return err(400, "InvalidRequest", "Could not find repo");
      const list = [...records.values()].filter((r) => r.did === repo.did && r.uri.includes(`/${qp.get("collection")}/`)).sort((a, b) => (a.rkey < b.rkey ? 1 : -1));
      if (qp.get("reverse") === "true") list.reverse();
      const p = page(list, req, 100, 50);
      if ("error" in p) return p.error!;
      return json(200, { records: p.slice.map((r) => ({ uri: r.uri, cid: r.cid, value: r.value })), cursor: p.cursor });
    }

    if (req.method === "GET" && nsid === "app.bsky.notification.listNotifications") {
      const auth = requireAuth(req);
      if ("error" in auth) return auth.error;
      const reasons = qp.getAll("reasons");
      const mine = `at://${auth.did}/`;
      const list = [...records.values()]
        .filter((r) => r.did !== auth.did && r.indexed)
        .flatMap((r) => {
          const out: Array<{ r: BskyRecord; reason: string; subject?: string }> = [];
          if (String(r.value.reply?.parent?.uri ?? "").startsWith(mine)) out.push({ r, reason: "reply", subject: r.value.reply.parent.uri });
          else if ((r.value.facets ?? []).some((f: any) => (f.features ?? []).some((x: any) => x.$type === "app.bsky.richtext.facet#mention" && x.did === auth.did))) out.push({ r, reason: "mention" });
          return out;
        })
        .filter((n) => !reasons.length || reasons.includes(n.reason))
        .sort((a, b) => (a.r.indexedAt < b.r.indexedAt ? 1 : a.r.indexedAt > b.r.indexedAt ? -1 : 0));
      const p = page(list, req, 100, 50);
      if ("error" in p) return p.error!;
      return json(200, {
        notifications: p.slice.map((n) => ({ uri: n.r.uri, cid: n.r.cid, author: (postView(n.r, auth.did) as any).author, reason: n.reason, reasonSubject: n.subject, record: n.r.value, isRead: false, indexedAt: n.r.indexedAt, labels: [] })),
        cursor: p.cursor,
      });
    }

    if (req.method === "GET" && nsid.startsWith("app.bsky.feed.")) {
      // The PDS proxies app.bsky reads to the AppView for an authenticated caller.
      const auth = requireAuth(req);
      if ("error" in auth) return auth.error;
      return feedReads(req, nsid, auth.did) ?? err(404, "MethodNotImplemented", "Method Not Implemented");
    }
    return err(404, "MethodNotImplemented", "Method Not Implemented");
  };

  const handleAppView = (req: EmulatedRequest): EmulatedResponse => {
    const nsid = req.url.pathname.replace(/^\/xrpc\//, "");
    if (req.method !== "GET") return err(404, "MethodNotImplemented", "Method Not Implemented");
    return feedReads(req, nsid, null) ?? err(404, "MethodNotImplemented", "Method Not Implemented");
  };

  const emu: BlueskyEmulator = {
    host, appViewHost, handle, handleAppView, accounts, records, tokens, holdIndexing: false, limits: { pointsPerHour: 5_000, sessionsPer5Min: 30 },
    addAccount(a) {
      const acc: BskyAccount = { appPassword: null, labels: [], ...a };
      accounts.set(acc.did, acc);
      return acc;
    },
    seedPost(p) {
      const text = p.text;
      const value: Record<string, any> = { $type: "app.bsky.feed.post", text, createdAt: p.indexedAt ?? opts.now().toISOString() };
      if (p.replyTo) {
        const parent = records.get(p.replyTo);
        if (!parent) throw new Error(`seedPost: unknown parent ${p.replyTo}`);
        const parentRef = { uri: parent.uri, cid: parent.cid };
        value.reply = { root: parent.value.reply?.root ?? parentRef, parent: parentRef };
      }
      if (p.mentions?.length) {
        const enc = new TextEncoder();
        value.facets = p.mentions.map((did) => {
          const handleText = `@${accounts.get(did)?.handle ?? did}`;
          const at = text.indexOf(handleText);
          const start = at >= 0 ? enc.encode(text.slice(0, at)).byteLength : 0;
          return { index: { byteStart: start, byteEnd: start + enc.encode(at >= 0 ? handleText : text).byteLength }, features: [{ $type: "app.bsky.richtext.facet#mention", did }] };
        });
      }
      return addRecord(p.did, value, { indexedAt: p.indexedAt, counts: p.counts as BskyRecord["counts"], views: p.views, indexed: true });
    },
  };
  return emu;
}
