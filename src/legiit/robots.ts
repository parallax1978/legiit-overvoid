/**
 * robots.txt per RFC 9309 (Robots Exclusion Protocol), read 2026-12-19 at https://www.rfc-editor.org/rfc/rfc9309.html:
 * - groups are matched by product token without regard to case; all matching groups are combined; with no
 *   matching group the "*" group applies, and with neither everything is allowed;
 * - the most specific (longest, in octets) matching rule wins; an allow and a disallow of equal length: allow;
 * - "*" matches any sequence of characters and "$" anchors the end of the pattern;
 * - /robots.txt itself is always allowed;
 * - a 4xx answer means "unavailable": any resource may be accessed; a 5xx or network failure means
 *   "unreachable": complete disallow;
 * - at least 500 KiB must be parsed (ROBOTS_MAX_BYTES); at least five consecutive redirects are followed.
 */
export const RFC9309 = "https://www.rfc-editor.org/rfc/rfc9309.html";
export const ROBOTS_MAX_BYTES = 512 * 1024;

interface Rule {
  allow: boolean;
  pattern: string;
  re: RegExp;
}
export interface RobotsRules {
  kind: "rules" | "allow_all" | "disallow_all";
  /** Why: "parsed", "unavailable (404)", "unreachable (503)", ... */
  basis: string;
  groups: Array<{ agents: string[]; rules: Rule[] }>;
  sitemaps: string[];
}

const toRegex = (pattern: string): RegExp => {
  const anchored = pattern.endsWith("$");
  const body = (anchored ? pattern.slice(0, -1) : pattern)
    .split("*")
    .map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${body}${anchored ? "$" : ""}`);
};

/** Normalise percent-encoding so "/a%2fb" and "/a%2Fb" compare equal (RFC 9309 compares octets). */
const normPath = (s: string): string => s.replace(/%[0-9a-f]{2}/gi, (m) => m.toUpperCase());

export function parseRobots(text: string): RobotsRules {
  const groups: RobotsRules["groups"] = [];
  const sitemaps: string[] = [];
  let current: { agents: string[]; rules: Rule[] } | null = null;
  let lastWasAgent = false;
  for (const rawLine of text.slice(0, ROBOTS_MAX_BYTES).split(/\r\n|\r|\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1]!.toLowerCase();
    const value = m[2]!.trim();
    if (key === "user-agent") {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (key === "sitemap") {
      sitemaps.push(value);
      continue;
    }
    if ((key === "allow" || key === "disallow") && current) {
      if (!value) continue; // an empty disallow matches nothing
      const pattern = normPath(value);
      current.rules.push({ allow: key === "allow", pattern, re: toRegex(pattern) });
    }
  }
  return { kind: "rules", basis: "parsed", groups, sitemaps };
}

/** True when `pathAndQuery` may be fetched by the crawler with product token `token`. */
export function robotsAllows(rules: RobotsRules, token: string, pathAndQuery: string): { allowed: boolean; rule: string | null } {
  if (rules.kind === "allow_all") return { allowed: true, rule: null };
  if (pathAndQuery === "/robots.txt") return { allowed: true, rule: null };
  if (rules.kind === "disallow_all") return { allowed: false, rule: `robots.txt ${rules.basis}: complete disallow` };
  const t = token.toLowerCase();
  const product = (a: string) => a.split("/")[0]!.trim();
  let applicable = rules.groups.filter((g) => g.agents.some((a) => product(a) === t));
  if (!applicable.length) applicable = rules.groups.filter((g) => g.agents.includes("*"));
  const path = normPath(pathAndQuery || "/");
  let best: Rule | null = null;
  for (const g of applicable) {
    for (const r of g.rules) {
      if (!r.re.test(path)) continue;
      if (!best || r.pattern.length > best.pattern.length || (r.pattern.length === best.pattern.length && r.allow && !best.allow)) best = r;
    }
  }
  return { allowed: !best || best.allow, rule: best ? `${best.allow ? "Allow" : "Disallow"}: ${best.pattern}` : null };
}
