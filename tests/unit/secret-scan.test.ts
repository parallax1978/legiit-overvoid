/**
 * The secret scan (plan section 9, item 17): every tracked file is free of credential-shaped values, and the scan
 * catches each kind it claims to. Test values are assembled at run time so this file itself holds none.
 */
import { describe, expect, it } from "vitest";
import { scanRepository, scanText } from "../../scripts/secret-scan";

const j = (...p: string[]) => p.join("");
const SAMPLES: Array<[string, string]> = [
  ["private key block", j("-----BEGIN ", "RSA PRIVATE KEY-----")],
  ["AWS access key id", j("AKIA", "ABCDEFGHIJKLMNOP")],
  ["GitHub token", j("ghp_", "a".repeat(36))],
  ["Slack token", j("xoxb-", "1234567890-abcdef")],
  ["Google API key", j("AIza", "B".repeat(35))],
  ["Anthropic API key", j("sk-ant-", "api03-", "c".repeat(24))],
  ["OpenAI-style API key", j("sk-", "proj-", "D".repeat(40))],
  ["Stripe live key", j("sk_", "live_", "e".repeat(24))],
  ["signed JSON web token", j("eyJ", "hbGciOiJIUzI1NiJ9", ".eyJ", "zdWIiOiIxMjM0NTY3ODkwIn0", ".", "f".repeat(30))],
  ["connection string with a password", j("postgres://", "admin:", "hunter22", "@db.prod-host.net:5432/app")],
];

describe("secret scan", () => {
  it("finds nothing in the tracked files", () => {
    expect(scanRepository()).toEqual([]);
  });

  it.each(SAMPLES)("catches a %s and reports where, never the value", (name, value) => {
    const found = scanText("x.ts", `const a = 1;\nconst k = "${value}";\n`);
    expect(found).toEqual([`x.ts:2: ${name}`]);
    expect(found.join("")).not.toContain(value);
  });

  it("leaves local connection strings, placeholders and marked fixtures alone", () => {
    expect(scanText("a.ts", "postgres://postgres@127.0.0.1:54329/postgres")).toEqual([]);
    expect(scanText("a.ts", j("postgres://", "u:", "pw12@localhost/db"))).toEqual([]);
    expect(scanText("a.ts", "postgres://user:${PASSWORD}@db.host/app")).toEqual([]);
    expect(scanText("a.ts", `const t = "${j("ghp_", "z".repeat(36))}"; // secret-scan: fixture`)).toEqual([]);
  });
});
