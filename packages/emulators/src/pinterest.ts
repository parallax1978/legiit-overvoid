/**
 * Pinterest API v5 emulator, built from the official OpenAPI description and developers.pinterest.com pages (read
 * 2026-12-19; see src/providers/pinterest/adapter.ts SOURCES).
 *
 * Documented behaviour only:
 * - Errors are Pinterest.Lib.Error {code:int, message}; the integer codes used here are illustrative (the OpenAPI
 *   does not list them per error).
 * - POST /pins (PinCreate): board_id digits, media_source {source_type:"image_url", url}, title <= 100,
 *   description <= 800, alt_text <= 500, link <= 2048, ai_disclosures.values in AI_MODIFIED | SYNTHETIC_PERFORMER;
 *   201 with the Pin.
 * - GET /pins/{pin_id}, GET /boards, GET /boards/{board_id} (privacy PUBLIC | PROTECTED | SECRET),
 *   GET /boards/{board_id}/pins (bookmark, page_size 1–250).
 * - GET /pins/{pin_id}/analytics: start_date at most 90 days back, metric_types comma-separated; a map to
 *   {daily_metrics, lifetime_metrics, summary_metrics} (the key is unconfirmed; "all" here).
 * - Access tiers: Trial allows 1,000 calls per day per app and 300 org_write per day; Pins created with Trial access
 *   are visible only to their creator (the emulator records the tier a Pin was created under). Standard: org_write
 *   100 per minute per user. 429 carries x-ratelimit-limit / -remaining / -reset (seconds).
 * - `pinnerDataAccessDenied` answers 403 PINNER_DATA_ACCESS_DENIED, as documented for newer apps.
 */
import { bearer, json, type EmulatedRequest, type EmulatedResponse } from "./router";

export interface PinterestBoard {
  id: string;
  owner: string;
  name: string;
  privacy: "PUBLIC" | "PROTECTED" | "SECRET";
}

export interface PinterestPin {
  id: string;
  owner: string;
  board_id: string;
  board_section_id: string | null;
  title: string | null;
  description: string | null;
  link: string | null;
  alt_text: string | null;
  media_source_url: string;
  ai_disclosures: { values: string[] } | null;
  created_at: string;
  /** The access tier the Pin was created under; Trial Pins are visible only to their creator. */
  createdUnder: "trial" | "standard";
}

export interface PinterestEmulator {
  host: string;
  handle: (req: EmulatedRequest) => EmulatedResponse;
  tier: "trial" | "standard";
  tokens: Map<string, string>;
  boards: Map<string, PinterestBoard>;
  pins: Map<string, PinterestPin>;
  /** pin id -> summary metrics */
  analytics: Map<string, Record<string, number>>;
  pinnerDataAccessDenied: boolean;
  limits: { trialPerDay: number; trialWritesPerDay: number; standardWritesPerMinute: number };
  addBoard(b: PinterestBoard): PinterestBoard;
}

const err = (status: number, code: number, message: string, headers: Record<string, string> = {}) => json(status, { code, message }, headers);
const PIN_LIMITS: Record<string, number> = { title: 100, description: 800, alt_text: 500, link: 2_048 };

export function createPinterestEmulator(opts: { now: () => Date; host?: string; tier?: "trial" | "standard" }): PinterestEmulator {
  const host = opts.host ?? "pinterest.emulator.local";
  const pins = new Map<string, PinterestPin>();
  const dayCalls = new Map<string, number>();
  const writes = new Map<string, number[]>();
  let seq = 1_120_000_000_000_000_000n;

  const pinJson = (p: PinterestPin) => ({
    id: p.id, created_at: p.created_at, link: p.link, title: p.title, description: p.description, alt_text: p.alt_text, board_id: p.board_id, board_section_id: p.board_section_id,
    board_owner: { username: p.owner }, is_owner: true, ai_disclosures: p.ai_disclosures, media: { media_type: "image" }, creative_type: "REGULAR", is_standard: true,
  });

  const limited = (user: string, isWrite: boolean): EmulatedResponse | null => {
    const nowMs = opts.now().getTime();
    const d = opts.now().toISOString().slice(0, 10);
    if (emu.tier === "trial") {
      const all = (dayCalls.get(`app|${d}`) ?? 0) + 1;
      const w = (dayCalls.get(`write|${d}`) ?? 0) + (isWrite ? 1 : 0);
      const reset = String(Math.ceil((Date.UTC(opts.now().getUTCFullYear(), opts.now().getUTCMonth(), opts.now().getUTCDate() + 1) - nowMs) / 1000));
      if (all > emu.limits.trialPerDay || w > emu.limits.trialWritesPerDay) return err(429, 8, "You have exceeded your rate limit. Try again later.", { "x-ratelimit-limit": String(emu.limits.trialPerDay), "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset });
      dayCalls.set(`app|${d}`, all);
      dayCalls.set(`write|${d}`, w);
      return null;
    }
    if (!isWrite) return null;
    const list = (writes.get(user) ?? []).filter((t) => t > nowMs - 60_000);
    if (list.length >= emu.limits.standardWritesPerMinute) return err(429, 8, "You have exceeded your rate limit. Try again later.", { "x-ratelimit-limit": `${emu.limits.standardWritesPerMinute}, ${emu.limits.standardWritesPerMinute};w=60`, "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.ceil((list[0]! + 60_000 - nowMs) / 1000)) });
    list.push(nowMs);
    writes.set(user, list);
    return null;
  };

  const handle = (req: EmulatedRequest): EmulatedResponse => {
    const path = req.url.pathname.replace(/^\/v5(?=\/)/, "");
    const qp = req.url.searchParams;
    const t = bearer(req);
    const user = t ? emu.tokens.get(t) : undefined;
    if (!user) return err(401, 2, "Authentication failed.");
    const rl = limited(user, req.method === "POST");
    if (rl) return rl;
    if (emu.pinnerDataAccessDenied) return err(403, 403, "PINNER_DATA_ACCESS_DENIED: this app cannot access this user's data.");

    if (path === "/pins" && req.method === "POST") {
      const b = req.body ?? {};
      if (typeof b.board_id !== "string" || !/^\d+$/.test(b.board_id)) return err(400, 1, "Invalid request: board_id is required.");
      const board = emu.boards.get(b.board_id);
      if (!board || board.owner !== user) return err(404, 40, "Board not found.");
      if (b.media_source?.source_type !== "image_url" || typeof b.media_source?.url !== "string") return err(400, 1, "Invalid request: media_source is required.");
      for (const [k, max] of Object.entries(PIN_LIMITS)) if (b[k] != null && String(b[k]).length > max) return err(400, 1, `Invalid request: ${k} must be at most ${max} characters.`);
      if (b.ai_disclosures && !(Array.isArray(b.ai_disclosures.values) && b.ai_disclosures.values.every((v: string) => v === "AI_MODIFIED" || v === "SYNTHETIC_PERFORMER"))) return err(400, 1, "Invalid request: ai_disclosures.values is invalid.");
      const id = String((seq += 1n));
      const p: PinterestPin = {
        id, owner: user, board_id: b.board_id, board_section_id: b.board_section_id ?? null, title: b.title ?? null, description: b.description ?? null, link: b.link ?? null, alt_text: b.alt_text ?? null,
        media_source_url: b.media_source.url, ai_disclosures: b.ai_disclosures ?? null, created_at: opts.now().toISOString().replace(/\.\d{3}Z$/, ""), createdUnder: emu.tier,
      };
      pins.set(id, p);
      return json(201, pinJson(p));
    }

    const pinGet = /^\/pins\/(\d+)$/.exec(path);
    if (pinGet && req.method === "GET") {
      const p = pins.get(pinGet[1]!);
      if (!p || (p.createdUnder === "trial" && p.owner !== user)) return err(404, 50, "Pin not found.");
      return json(200, pinJson(p));
    }

    const analytics = /^\/pins\/(\d+)\/analytics$/.exec(path);
    if (analytics && req.method === "GET") {
      const p = pins.get(analytics[1]!);
      if (!p || p.owner !== user) return err(404, 50, "Pin not found.");
      const start = qp.get("start_date");
      const end = qp.get("end_date");
      const types = (qp.get("metric_types") ?? "").split(",").filter(Boolean);
      if (!start || !end || !types.length) return err(400, 1, "Invalid request: start_date, end_date and metric_types are required.");
      if (Date.parse(start) < opts.now().getTime() - 90 * 86_400_000 - 86_400_000) return err(400, 1, "Invalid request: start_date cannot be more than 90 days back.");
      const all = emu.analytics.get(p.id) ?? {};
      const summary = Object.fromEntries(types.filter((k) => k in all).map((k) => [k, all[k]!]));
      return json(200, { all: { daily_metrics: [], summary_metrics: summary, lifetime_metrics: {} } });
    }

    if (path === "/boards" && req.method === "GET") {
      const size = Number(qp.get("page_size") ?? 25);
      if (!Number.isInteger(size) || size < 1 || size > 250) return err(400, 1, "Invalid request: page_size must be between 1 and 250.");
      return json(200, { items: [...emu.boards.values()].filter((b) => b.owner === user).slice(0, size), bookmark: null });
    }

    const board = /^\/boards\/(\d+)$/.exec(path);
    if (board && req.method === "GET") {
      const b = emu.boards.get(board[1]!);
      if (!b || (b.owner !== user && b.privacy !== "PUBLIC")) return err(404, 40, "Board not found.");
      return json(200, { id: b.id, name: b.name, privacy: b.privacy, owner: { username: b.owner } });
    }

    const boardPins = /^\/boards\/(\d+)\/pins$/.exec(path);
    if (boardPins && req.method === "GET") {
      const b = emu.boards.get(boardPins[1]!);
      if (!b || b.owner !== user) return err(404, 40, "Board not found.");
      const size = Number(qp.get("page_size") ?? 25);
      if (!Number.isInteger(size) || size < 1 || size > 250) return err(400, 1, "Invalid request: page_size must be between 1 and 250.");
      const start = Number(qp.get("bookmark") ?? 0) || 0;
      const list = [...pins.values()].filter((p) => p.board_id === b.id).sort((x, y) => (x.id < y.id ? 1 : -1));
      return json(200, { items: list.slice(start, start + size).map(pinJson), bookmark: start + size < list.length ? String(start + size) : null });
    }
    return err(404, 404, "Not found.");
  };

  const emu: PinterestEmulator = {
    host, handle, tier: opts.tier ?? "trial", tokens: new Map(), boards: new Map(), pins, analytics: new Map(), pinnerDataAccessDenied: false,
    limits: { trialPerDay: 1_000, trialWritesPerDay: 300, standardWritesPerMinute: 100 },
    addBoard(b) {
      emu.boards.set(b.id, b);
      return b;
    },
  };
  return emu;
}
