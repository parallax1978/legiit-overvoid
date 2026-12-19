/**
 * Short-link codes and targets (pure; the redirect route and the link service share them).
 *
 * Code design and collision analysis
 * - Alphabet: Crockford base32 in lower case (digits and letters without i, l, o, u), 5 bits per character. Codes
 *   survive being read aloud or typed from print: lookups accept upper case and read i and l as 1, o as 0.
 * - Expected volume: one link per linked placement, asset or variant. Links are created by production steps, and
 *   each dispatched action carries at most one; the scheduler claims at most `scheduler.claim_batch_size` jobs per
 *   pulse (seeded at 25 per 300 seconds, 7,200 a day), so no more than about 2.6 million linked actions a year can
 *   reach the outbox. The design ceiling is ten years at that rate: LINK_VOLUME_CEILING = 26.3 million links.
 * - Length: the shortest code whose chance of colliding with an existing code on any one draw stays below one in
 *   ten thousand at the ceiling (TARGET_PER_DRAW_COLLISION), so retries stay negligible: 32^L ≥ ceiling / 1e-4 gives
 *   L = 8 (32^8 ≈ 1.1 × 10^12). At the ceiling a draw collides with probability ≈ 2.4 × 10^-5, the expected number
 *   of retries over the ceiling's whole life is about 300 (n² / 2N), and creation fails only if all MAX_DRAWS draws
 *   collide (≈ 10^-23). Codes are random, so a link reveals nothing about others (one guess in ~40,000 hits a code
 *   at the ceiling, and every target is a public page anyway).
 * - Change trigger: the link count passing a tenth of the ceiling, or a claim batch or pulse change that raises the
 *   yearly bound, recomputes the length with codeLengthFor(); existing codes keep working only if lookups accept
 *   both lengths, so a longer length is added beside the current one, never instead of it.
 */
import { randomBytes } from "node:crypto";
import { isRecruitmentUrl } from "../core/policy/seller-rule";

export const CODE_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
export const LINK_VOLUME_CEILING = 26_300_000;
export const TARGET_PER_DRAW_COLLISION = 1e-4;
export const CODE_LENGTH = codeLengthFor(LINK_VOLUME_CEILING, TARGET_PER_DRAW_COLLISION);
export const MAX_DRAWS = 5;

/** Smallest length whose code space keeps one draw's collision chance below `target` with `n` codes in use. */
export function codeLengthFor(n: number, target: number): number {
  let length = 1;
  while (n / CODE_ALPHABET.length ** length >= target) length++;
  return length;
}

/** Chance that one new random code equals one of `n` existing codes. */
export function perDrawCollision(n: number, length = CODE_LENGTH): number {
  return n / CODE_ALPHABET.length ** length;
}

/** Expected number of colliding draws while creating `n` codes (birthday approximation n² / 2N). */
export function expectedCollisions(n: number, length = CODE_LENGTH): number {
  return (n * n) / (2 * CODE_ALPHABET.length ** length);
}

export function generateCode(random: (n: number) => Uint8Array = randomBytes): string {
  const bytes = random(CODE_LENGTH);
  let s = "";
  // 256 is a multiple of 32, so the low five bits of a uniform byte are uniform over the alphabet.
  for (let i = 0; i < CODE_LENGTH; i++) s += CODE_ALPHABET[bytes[i]! & 31];
  return s;
}

const CODE_RE = new RegExp(`^[${CODE_ALPHABET}]{${CODE_LENGTH}}$`);

/** Canonical form of a code as typed or scanned; null when it cannot be one. */
export function normalizeCode(raw: string): string | null {
  const s = raw.trim().toLowerCase().replace(/[il]/g, "1").replace(/o/g, "0");
  return CODE_RE.test(s) ? s : null;
}

/** Base URL short links are served from (OV_SHORT_LINK_BASE, else OV_PUBLIC_URL), without a trailing slash. */
export function shortLinkBase(env: Record<string, string | undefined> = process.env): string | null {
  const raw = (env.OV_SHORT_LINK_BASE || env.OV_PUBLIC_URL || "").trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    return u.href.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

export function shortLinkUrl(base: string, code: string): string {
  return `${base.replace(/\/+$/, "")}/r/${code}`;
}

export class LinkRefused extends Error {}

/** A short link's target: an absolute https URL with no credentials that does not point back at the short-link host. */
export function checkTarget(target: string, base: string | null): string | null {
  let u: URL;
  try {
    u = new URL(target);
  } catch {
    return "target is not an absolute URL";
  }
  if (u.protocol !== "https:") return "target must use https";
  if (u.username || u.password) return "target must not carry credentials";
  if (base) {
    try {
      if (new URL(base).host === u.host && u.pathname.startsWith("/r/")) return "target points back at a short link (tracking loop)";
    } catch {
      /* no usable base: nothing to compare */
    }
  }
  // A short link is a redirect; the seller rule checks redirects like any other destination (OD-10).
  if (isRecruitmentUrl(target)) return "target is a seller-recruitment destination (seller rule)";
  return null;
}
