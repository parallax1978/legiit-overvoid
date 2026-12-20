/**
 * Emulator of Legiit's web push and on-site placements interface as Overvoid's contract defines it
 * (docs/contracts/placements-api.md). Host default placements.emulator.local, base path "/".
 *
 * Bearer tokens with scopes, Idempotency-Key replay (same key and body: the original object with 200; same key and
 * another body: 422 idempotency_key_reused), lookups by externalRef, segment limits enforced with 422 invalid and the
 * failing fields, destination hosts allowlisted, required end times. Tests move objects through their states with
 * `deliver` (a campaign is sent to its segment) and `goLive` (a placement is shown on surfaces), or reject them.
 */
import { bearer, json, type EmulatedRequest, type EmulatedResponse } from "./router";

export interface PushSegment {
  id: string;
  name: string;
  platform: "web" | "app" | "web_and_app";
  subscribers: number;
  intents: string[];
  sellerOnly: boolean;
  record: string | null;
  limits: { titleMaxChars: number; bodyMaxChars: number };
}

export interface PushCampaign {
  id: string;
  externalRef: string;
  segmentId: string;
  title: string;
  body: string;
  url: string;
  status: "queued" | "sending" | "sent" | "cancelled" | "failed";
  createdAt: string;
  sentAt: string | null;
  stats: { targeted: number | null; sent: number | null; delivered: number | null; clicked: number | null; failed: number | null; reportedAt: string | null };
}

export interface OnsitePlacement {
  id: string;
  externalRef: string;
  audience: { intents: string[] };
  title: string;
  body: string;
  ctaLabel: string;
  url: string;
  status: "scheduled" | "live" | "ended" | "rejected";
  reason: string | null;
  surfaces: Array<{ page: string; slot: string }>;
  startsAt: string;
  endsAt: string;
  stats: { impressions: number | null; clicks: number | null; reportedAt: string | null };
}

export interface PlacementsEmulator {
  host: string;
  handle: (req: EmulatedRequest) => EmulatedResponse;
  /** Bearer token -> scopes. */
  tokens: Map<string, string[]>;
  segments: Map<string, PushSegment>;
  campaigns: Map<string, PushCampaign>;
  placements: Map<string, OnsitePlacement>;
  /** Destination hosts Legiit allows for push and placements. */
  allowedHosts: Set<string>;
  /** Placement field limits Legiit applies (the contract leaves them to Legiit). */
  placementLimits: { titleMaxChars: number; bodyMaxChars: number; ctaMaxChars: number };
  deliver(id: string, stats?: Partial<PushCampaign["stats"]>): PushCampaign;
  goLive(id: string, surfaces?: OnsitePlacement["surfaces"], stats?: Partial<OnsitePlacement["stats"]>): OnsitePlacement;
  reject(id: string, reason: string): void;
}

export function createPlacementsEmulator(opts: { now: () => Date; host?: string }): PlacementsEmulator {
  const host = opts.host ?? "placements.emulator.local";
  const tokens = new Map<string, string[]>();
  const segments = new Map<string, PushSegment>();
  const campaigns = new Map<string, PushCampaign>();
  const placements = new Map<string, OnsitePlacement>();
  const allowedHosts = new Set(["legiit.com", "www.legiit.com"]);
  const placementLimits = { titleMaxChars: 60, bodyMaxChars: 160, ctaMaxChars: 30 };
  const idem = new Map<string, { body: string; kind: "campaign" | "placement"; id: string }>();
  let seq = 0;
  const err = (status: number, code: string, message: string, extra: Record<string, unknown> = {}) => json(status, { error: { code, message, ...extra } });

  const auth = (req: EmulatedRequest, scope: string): EmulatedResponse | null => {
    const tok = bearer(req);
    const scopes = tok ? tokens.get(tok) : undefined;
    if (!scopes) return { status: 401, body: { error: { code: "unauthorized", message: "unknown token" } }, headers: { "www-authenticate": 'Bearer realm="legiit-placements"' } };
    if (!scopes.includes(scope)) return err(403, "insufficient_scope", `needs ${scope}`);
    return null;
  };

  const urlAllowed = (u: unknown): boolean => {
    if (typeof u !== "string") return false;
    try {
      const x = new URL(u);
      return x.protocol === "https:" && allowedHosts.has(x.host);
    } catch {
      return false;
    }
  };

  /** Replay an idempotent write, or refuse a reused key with another body. */
  const replay = (req: EmulatedRequest, kind: "campaign" | "placement"): EmulatedResponse | "new" => {
    const key = req.headers.get("idempotency-key");
    if (!key) return "new";
    const prior = idem.get(key);
    if (!prior) return "new";
    if (prior.body !== (req.rawBody ?? "") || prior.kind !== kind) return err(422, "idempotency_key_reused", "this key was used with another request");
    return json(200, kind === "campaign" ? { campaign: campaigns.get(prior.id) } : { placement: placements.get(prior.id) });
  };

  function postCampaign(req: EmulatedRequest): EmulatedResponse {
    const denied = auth(req, "push:send");
    if (denied) return denied;
    const again = replay(req, "campaign");
    if (again !== "new") return again;
    const b = req.body ?? {};
    if (typeof b.externalRef !== "string" || typeof b.segmentId !== "string" || typeof b.title !== "string" || typeof b.body !== "string" || typeof b.url !== "string") return err(400, "invalid_request", "externalRef, segmentId, title, body and url are required");
    const seg = segments.get(b.segmentId);
    if (!seg) return err(404, "segment_not_found", `no segment ${b.segmentId}`);
    if (!urlAllowed(b.url)) return err(422, "destination_not_allowed", "the url is not on an allowed host");
    const fields: Array<{ field: string; message: string }> = [];
    if (b.title.length > seg.limits.titleMaxChars) fields.push({ field: "title", message: `at most ${seg.limits.titleMaxChars} characters` });
    if (b.body.length > seg.limits.bodyMaxChars) fields.push({ field: "body", message: `at most ${seg.limits.bodyMaxChars} characters` });
    if (fields.length) return err(422, "invalid", "fields break the segment's limits", { fields });
    const c: PushCampaign = {
      id: `pc_${++seq}`, externalRef: b.externalRef, segmentId: seg.id, title: b.title, body: b.body, url: b.url, status: "queued", createdAt: opts.now().toISOString(), sentAt: null,
      stats: { targeted: null, sent: null, delivered: null, clicked: null, failed: null, reportedAt: null },
    };
    campaigns.set(c.id, c);
    const key = req.headers.get("idempotency-key");
    if (key) idem.set(key, { body: req.rawBody ?? "", kind: "campaign", id: c.id });
    return json(201, { campaign: c });
  }

  function postPlacement(req: EmulatedRequest): EmulatedResponse {
    const denied = auth(req, "placements:write");
    if (denied) return denied;
    const again = replay(req, "placement");
    if (again !== "new") return again;
    const b = req.body ?? {};
    const intents = Array.isArray(b.audience?.intents) ? b.audience.intents.filter((x: unknown) => typeof x === "string") : [];
    if (typeof b.externalRef !== "string" || typeof b.title !== "string" || typeof b.body !== "string" || typeof b.ctaLabel !== "string" || typeof b.url !== "string" || !intents.length || typeof b.startsAt !== "string" || typeof b.endsAt !== "string")
      return err(400, "invalid_request", "externalRef, audience.intents, title, body, ctaLabel, url, startsAt and endsAt are required");
    if (!urlAllowed(b.url)) return err(422, "destination_not_allowed", "the url is not on an allowed host");
    const fields: Array<{ field: string; message: string }> = [];
    if (Date.parse(b.endsAt) <= Date.parse(b.startsAt)) fields.push({ field: "endsAt", message: "must be after startsAt" });
    if (b.title.length > placementLimits.titleMaxChars) fields.push({ field: "title", message: `at most ${placementLimits.titleMaxChars} characters` });
    if (b.body.length > placementLimits.bodyMaxChars) fields.push({ field: "body", message: `at most ${placementLimits.bodyMaxChars} characters` });
    if (b.ctaLabel.length > placementLimits.ctaMaxChars) fields.push({ field: "ctaLabel", message: `at most ${placementLimits.ctaMaxChars} characters` });
    if (fields.length) return err(422, "invalid", "fields break Legiit's rules", { fields });
    const p: OnsitePlacement = {
      id: `pl_${++seq}`, externalRef: b.externalRef, audience: { intents }, title: b.title, body: b.body, ctaLabel: b.ctaLabel, url: b.url, status: "scheduled", reason: null, surfaces: [],
      startsAt: new Date(b.startsAt).toISOString(), endsAt: new Date(b.endsAt).toISOString(), stats: { impressions: null, clicks: null, reportedAt: null },
    };
    placements.set(p.id, p);
    const key = req.headers.get("idempotency-key");
    if (key) idem.set(key, { body: req.rawBody ?? "", kind: "placement", id: p.id });
    return json(201, { placement: p });
  }

  function handle(req: EmulatedRequest): EmulatedResponse {
    const path = req.url.pathname.replace(/\/+$/, "") || "/";
    const ref = req.url.searchParams.get("externalRef");
    if (req.method === "POST" && path === "/push/campaigns") return postCampaign(req);
    if (req.method === "POST" && path === "/placements") return postPlacement(req);
    if (req.method !== "GET") return err(405, "method_not_allowed", req.method);
    if (path === "/push/segments") return auth(req, "push:read") ?? json(200, { segments: [...segments.values()] });
    if (path === "/push/campaigns") return auth(req, "push:read") ?? json(200, { campaigns: [...campaigns.values()].filter((c) => !ref || c.externalRef === ref) });
    if (path === "/placements") return auth(req, "placements:read") ?? json(200, { placements: [...placements.values()].filter((p) => !ref || p.externalRef === ref) });
    let m = /^\/push\/campaigns\/([^/]+)$/.exec(path);
    if (m) {
      const denied = auth(req, "push:read");
      if (denied) return denied;
      const c = campaigns.get(decodeURIComponent(m[1]!));
      return c ? json(200, { campaign: c }) : err(404, "not_found", "no such campaign");
    }
    m = /^\/placements\/([^/]+)$/.exec(path);
    if (m) {
      const denied = auth(req, "placements:read");
      if (denied) return denied;
      const p = placements.get(decodeURIComponent(m[1]!));
      return p ? json(200, { placement: p }) : err(404, "not_found", "no such placement");
    }
    return err(404, "not_found", path);
  }

  return {
    host, handle, tokens, segments, campaigns, placements, allowedHosts, placementLimits,
    deliver(id, stats = {}) {
      const c = campaigns.get(id);
      if (!c) throw new Error(`no campaign ${id}`);
      const seg = segments.get(c.segmentId);
      const targeted = seg?.subscribers ?? 0;
      c.status = "sent";
      c.sentAt = opts.now().toISOString();
      c.stats = { targeted, sent: targeted, delivered: null, clicked: null, failed: null, reportedAt: opts.now().toISOString(), ...stats };
      return c;
    },
    goLive(id, surfaces = [{ page: "https://legiit.com/categories/seo", slot: "category_sidebar" }], stats = {}) {
      const p = placements.get(id);
      if (!p) throw new Error(`no placement ${id}`);
      p.status = "live";
      p.surfaces = surfaces;
      p.stats = { impressions: null, clicks: null, reportedAt: opts.now().toISOString(), ...stats };
      return p;
    },
    reject(id, reason) {
      const c = campaigns.get(id);
      if (c) {
        c.status = "cancelled";
        return;
      }
      const p = placements.get(id);
      if (!p) throw new Error(`no object ${id}`);
      p.status = "rejected";
      p.reason = reason;
    },
  };
}
