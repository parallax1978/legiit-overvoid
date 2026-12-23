/**
 * What the measurement routes (/api/events, /r/[code]) need: the database, the clock and their settings.
 * Production resolves them through runtime(); tests and the simulation provide their own (an installed test database
 * and a fake clock) through provideMeasurementPort, so the exported route handlers run unchanged against them.
 *
 * Settings (entered on the dashboard, or in the host's environment; src/connections/settings.ts):
 * - OV_EVENT_ORIGINS: comma-separated exact origins allowed to send tag events, e.g. https://legiit.com. No wildcard.
 * - OV_SHORT_LINK_BASE: base URL short links are served from; falls back to OV_PUBLIC_URL.
 */
import type { Db } from "../db/pool";
import { runtime } from "../runtime/wiring";
import { shortLinkBase } from "./codes";

export interface MeasurementConfig {
  /** Exact origins (scheme, host and port) allowed to send events. Empty: no browser origin is accepted. */
  eventOrigins: ReadonlySet<string>;
  /** Base URL short links and QR codes point at, without a trailing slash; null when not configured. */
  shortLinkBase: string | null;
}

export interface MeasurementPort {
  db: Db;
  now(): Date;
  config: MeasurementConfig;
}

/** Normalise an origin; refuses wildcards, paths and anything that is not an http(s) origin. */
export function normalizeOrigin(s: string): string | null {
  const t = s.trim();
  if (!t || t.includes("*")) return null;
  try {
    const u = new URL(t);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    if ((u.pathname !== "/" && u.pathname !== "") || u.search || u.hash || u.username || u.password) return null;
    return u.origin;
  } catch {
    return null;
  }
}

export function readMeasurementConfig(env: Record<string, string | undefined> = process.env): MeasurementConfig {
  const origins = new Set<string>();
  for (const part of (env.OV_EVENT_ORIGINS ?? "").split(",")) {
    const o = normalizeOrigin(part);
    if (o) origins.add(o);
  }
  return { eventOrigins: origins, shortLinkBase: shortLinkBase(env) };
}

let provided: (() => Promise<MeasurementPort>) | null = null;

/** Tests and the simulation supply their own database and clock here; null restores the production runtime. */
export function provideMeasurementPort(f: (() => Promise<MeasurementPort>) | null): void {
  provided = f;
}

export async function measurementPort(): Promise<MeasurementPort> {
  if (provided) return provided();
  const deps = await runtime();
  return { db: deps.db, now: () => deps.clock.now(), config: readMeasurementConfig(deps.settings ?? process.env) };
}

/** Settings alone: the allowed origins and the short-link base, from the dashboard or the host. */
export async function measurementConfig(): Promise<MeasurementConfig> {
  if (provided) return (await provided()).config;
  return (await measurementPort()).config;
}
