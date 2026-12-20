/**
 * Secret scan of every tracked file (plan section 9, item 17; CLAUDE.md: no secrets in Git, logs, prompts, fixtures or
 * docs). Runs in `pnpm verify` and CI. Exits 1 and names file and line (never the value) when a tracked file holds
 * something shaped like a credential, or when an environment file other than an example is tracked.
 *
 * A line that deliberately carries a credential-shaped test value (a fake token a test proves is redacted, for
 * instance) ends with the marker `secret-scan: fixture`, which a reviewer can see in the diff.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");

export const PATTERNS: Array<{ name: string; re: RegExp }> = [
  { name: "private key block", re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----/ },
  { name: "AWS access key id", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { name: "GitHub token", re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})\b/ },
  { name: "Slack token", re: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/ },
  { name: "Google API key", re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: "Anthropic API key", re: /\bsk-ant-[A-Za-z0-9_-]{20,}/ },
  { name: "OpenAI-style API key", re: /\bsk-(?:proj-)?[A-Za-z0-9]{32,}\b/ },
  { name: "Stripe live key", re: /\b(?:sk|rk)_live_[0-9A-Za-z]{20,}\b/ },
  { name: "signed JSON web token", re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{20,}/ },
  { name: "connection string with a password", re: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^:\s/@"'`]+:(?!\$\{)[^@\s"'`]{3,}@(?!(?:localhost|127\.0\.0\.1|example\.(?:com|org)|db\.example)\b)/ },
  { name: "bearer token literal", re: /\bAuthorization["']?\s*[:=]\s*["'`]Bearer [A-Za-z0-9._~+/-]{30,}["'`]/ },
];

const MARKER = "secret-scan: fixture";
const ENV_FILE = /(?:^|\/)\.env(?:\.[^/]*)?$/;
const ENV_EXAMPLE = /(?:^|\/)\.env\.(?:example|sample|template)$/;

export function scanText(path: string, text: string): string[] {
  const out: string[] = [];
  text.split("\n").forEach((line, i) => {
    if (line.includes(MARKER)) return;
    for (const p of PATTERNS) if (p.re.test(line)) out.push(`${path}:${i + 1}: ${p.name}`);
  });
  return out;
}

export function scanRepository(root = ROOT): string[] {
  const files = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
  const out: string[] = [];
  for (const f of files) {
    if (ENV_FILE.test(f) && !ENV_EXAMPLE.test(f)) out.push(`${f}: environment file is tracked`);
    const abs = join(root, f);
    let st;
    try {
      st = statSync(abs);
    } catch {
      continue; // deleted in the working tree
    }
    if (!st.isFile() || st.size > 2_000_000) continue;
    const buf = readFileSync(abs);
    if (buf.subarray(0, 8000).includes(0)) continue; // binary
    out.push(...scanText(f, buf.toString("utf8")));
  }
  return out;
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const found = scanRepository();
  if (found.length) {
    console.error(`secret scan: ${found.length} finding(s). Remove the value and rotate it if it was real; mark a deliberate test value with "${MARKER}".`);
    for (const f of found) console.error(`  ${f}`);
    process.exit(1);
  }
  console.log("secret scan: no credential-shaped values in tracked files");
}
