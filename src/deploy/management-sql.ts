/**
 * The installer's database access through the Supabase Management API (D-052), in place of a direct Postgres connection:
 * `POST /v1/projects/{ref}/database/query` runs SQL as the project's `postgres` role, and one request is one transaction
 * (checked 2026-12-22 on the production project: a request whose last statement fails leaves nothing behind, with or
 * without an explicit BEGIN). The deploy command, migrations and installation use this client exactly as they use a
 * `pg` client, with these semantics:
 *
 * - Outside a transaction every statement is its own atomic request.
 * - `begin` starts recording. A statement that changes data is recorded and sent at `commit`, all of them in one
 *   request, so the transaction is applied whole or not at all. `rollback` discards the recording.
 * - Inside a transaction a read (`select`, `with … select`) runs at once, after the transaction's own `set local` and
 *   `set_config(…, true)` statements, so it runs under the same role and settings. It reads the committed state: it does
 *   not see the transaction's recorded writes. The installer's transactions were reviewed for this (bootstrap, the
 *   operating-choice writer, the role seeds, settings and the model settings): each reads only rows its own writes do
 *   not change, or rows whose value the write repeats, and every check that must see the transaction's own writes is a
 *   statement that runs at commit (bootstrap's identity assertion). Once a write is recorded, a read runs in a
 *   read-only transaction, so a statement that looks like a read but writes fails instead of committing out of order.
 *   A row lock (`for update`) or an advisory transaction lock in a read is also replayed at the head of the commit, so
 *   the commit holds the lock it relied on. A transaction made only of settings and one read (the monitor check under
 *   its role) is that read's own request.
 * - Once the deploy has verified which database it reached, every request starts with a guard that refuses to run
 *   unless the request reaches that same database (system identifier and database oid). Every write, migration and
 *   commit is therefore applied only to the verified database, as the direct connection's per-connection check did.
 * - Outside a transaction a statement with parameters is sent with them as bind parameters (the API's `parameters`),
 *   after a separate guard request. This is how secrets travel (vault writes, the owner's address): this database logs
 *   DDL statements and the text of failing statements (log_statement = ddl, log_min_error_statement = error, read
 *   2026-12-22), but never bind parameters (log_parameter_max_length_on_error = 0), so a secret is never put in SQL
 *   text. Inside a transaction, parameters are inlined as escaped literals (node-postgres's own value preparation and
 *   literal escaping), because a request of several statements cannot carry bind parameters; the installer's
 *   transactions carry no secrets.
 * - Results are shaped as node-postgres shapes them where the JSON answer allows: a top-level value in Postgres's
 *   timestamp-with-time-zone form becomes a Date.
 *
 * The token is the operator's Supabase access token. In a session whose network proxy holds it, any placeholder works.
 * It is never stored by Overvoid, never sent to the app and never logged; error bodies are reported by their message.
 */
import pgUtils from "pg/lib/utils.js";
import type { DatabaseFingerprint } from "../db/bootstrap";

const { escapeLiteral, prepareValue } = pgUtils;

export interface QueryResult {
  rows: any[];
  rowCount: number | null;
}

export interface SqlClient {
  query(text: string, params?: unknown[]): Promise<QueryResult>;
  end(): Promise<void>;
}

export const SUPABASE_API = "https://api.supabase.com";

/** Replace `$n` placeholders outside quotes, quoted identifiers, dollar-quoted bodies and comments with literals. */
export function inlineParams(text: string, params: unknown[] = []): string {
  if (!params.length) return text;
  const lit = (i: number): string => {
    if (i < 1 || i > params.length) throw new Error(`parameter $${i} has no value`);
    const v = prepareValue(params[i - 1]);
    return v === null || v === undefined ? "NULL" : escapeLiteral(Buffer.isBuffer(v) ? `\\x${v.toString("hex")}` : String(v));
  };
  let out = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    const next = text[i + 1];
    if (ch === "'" || ch === '"') {
      const end = text.indexOf(ch, i + 1);
      // A doubled quote inside is just two adjacent quoted runs; copying each run as it is keeps them intact.
      const j = end < 0 ? text.length : end + 1;
      out += text.slice(i, j);
      i = j;
    } else if (ch === "-" && next === "-") {
      const end = text.indexOf("\n", i);
      const j = end < 0 ? text.length : end;
      out += text.slice(i, j);
      i = j;
    } else if (ch === "/" && next === "*") {
      const end = text.indexOf("*/", i + 2);
      const j = end < 0 ? text.length : end + 2;
      out += text.slice(i, j);
      i = j;
    } else if (ch === "$") {
      const num = /^\$(\d+)/.exec(text.slice(i));
      const tag = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(text.slice(i));
      if (num && !/[A-Za-z0-9_]/.test(text[i - 1] ?? "")) {
        out += lit(Number(num[1]));
        i += num[0].length;
      } else if (tag) {
        const end = text.indexOf(tag[0], i + tag[0].length);
        const j = end < 0 ? text.length : end + tag[0].length;
        out += text.slice(i, j);
        i = j;
      } else {
        out += ch;
        i++;
      }
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

const strip = (sql: string) => sql.replace(/^(\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)+/, "").toLowerCase();
const isRead = (sql: string) => {
  const s = strip(sql);
  return (s.startsWith("select") || s.startsWith("with") || s.startsWith("show")) && !/\b(insert|update|delete|merge)\b\s/.test(s.startsWith("with") ? s : "");
};
/** Statements that set the transaction's role or settings; reads inside the transaction run after them. */
const isTxSetting = (sql: string) => {
  const s = strip(sql);
  return s.startsWith("set local ") || (s.startsWith("select set_config(") && /,\s*true\s*\)\s*;?\s*$/.test(s));
};
const locks = (sql: string) => /\bfor\s+(update|no\s+key\s+update|share)\b/i.test(sql) || /pg_advisory_xact_lock/i.test(sql);
const terminated = (sql: string) => (/;\s*$/.test(sql.replace(/--[^\n]*$/g, "")) ? `${sql}\n` : `${sql};\n`);

/** The guard that refuses a request reaching any database but the verified one. */
export function guardSql(db: DatabaseFingerprint): string {
  return `do $ov_guard$ begin
  if (select system_identifier::text from pg_control_system()) is distinct from ${escapeLiteral(db.systemId)}
     or (select oid::bigint::text from pg_database where datname = current_database()) is distinct from ${escapeLiteral(String(db.oid))}
     or current_database() is distinct from ${escapeLiteral(db.name)} then
    raise exception 'this request reached another database than the one the deploy verified; nothing was changed';
  end if;
end $ov_guard$;\n`;
}

export interface SupabaseSqlOptions {
  ref: string;
  token: string;
  fetch?: typeof fetch;
  api?: string;
  /** Waits between throttled attempts (tests pass a no-op). */
  sleep?: (ms: number) => Promise<void>;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class SupabaseSql implements SqlClient {
  private readonly f: typeof fetch;
  private guard: DatabaseFingerprint | null = null;
  private recording: string[] | null = null;
  private settings: string[] = [];
  private lockReplays: string[] = [];
  /** Requests sent, for the report and the tests (never their text). */
  requests = 0;

  constructor(private readonly o: SupabaseSqlOptions) {
    this.f = o.fetch ?? fetch;
  }

  /** From now on every request first checks that it reaches this database. */
  verify(db: DatabaseFingerprint): void {
    this.guard = db;
  }

  async end(): Promise<void> {
    if (this.recording) throw new Error("a transaction was left open; nothing in it was applied");
  }

  async query(text: string, params: unknown[] = []): Promise<QueryResult> {
    const sql = inlineParams(text, params);
    const word = strip(sql).replace(/;\s*$/, "").trim();
    if (word === "begin" || word === "start transaction") {
      if (this.recording) throw new Error("nested transaction");
      this.recording = [];
      this.settings = [];
      this.lockReplays = [];
      return { rows: [], rowCount: null };
    }
    if (word === "commit") {
      const recorded = this.recording;
      this.recording = null;
      if (!recorded) throw new Error("commit without a transaction");
      // Only settings: nothing to apply.
      if (recorded.every((s) => isTxSetting(s))) return { rows: [], rowCount: null };
      await this.send([...this.lockReplays, ...recorded].map(terminated).join(""));
      return { rows: [], rowCount: null };
    }
    if (word === "rollback") {
      this.recording = null;
      return { rows: [], rowCount: null };
    }
    if (!this.recording) {
      if (params.length) {
        if (this.guard) await this.send(guardSql(this.guard), [], false);
        const rows = await this.send(text, params, false);
        return { rows, rowCount: rows.length };
      }
      const rows = await this.send(terminated(sql));
      return { rows, rowCount: rows.length };
    }
    if (isTxSetting(sql)) {
      this.settings.push(sql);
      this.recording.push(sql);
      return { rows: [], rowCount: null };
    }
    if (isRead(sql)) {
      const locking = locks(sql);
      if (locking) this.lockReplays.push(sql);
      const wrote = this.recording.some((s) => !isTxSetting(s));
      const head = wrote && !locking ? ["set transaction read only"] : [];
      const rows = await this.send([...head, ...this.settings, sql].map(terminated).join(""));
      return { rows, rowCount: rows.length };
    }
    this.recording.push(sql);
    // A recorded write's effect is known only at commit; callers in a transaction must not depend on its row count.
    return { rows: [], rowCount: null };
  }

  private async send(body: string, parameters: unknown[] = [], guarded = true): Promise<any[]> {
    const query = guarded && this.guard ? guardSql(this.guard) + body : body;
    this.requests++;
    const send = () =>
      this.f(`${this.o.api ?? SUPABASE_API}/v1/projects/${encodeURIComponent(this.o.ref)}/database/query`, {
        method: "POST",
        headers: { authorization: `Bearer ${this.o.token}`, "content-type": "application/json" },
        body: JSON.stringify(parameters.length ? { query, parameters: parameters.map(bindValue) } : { query }),
      });
    // The API limits requests per minute and answers 429 before the request reaches the database, so a throttled
    // request is sent again after the wait the API names (Retry-After), else after a growing wait, for up to ~4 minutes.
    let res = await send();
    for (let attempt = 0; res.status === 429 && attempt < 8; attempt++) {
      await res.body?.cancel().catch(() => undefined);
      const after = Number(res.headers.get("retry-after"));
      await (this.o.sleep ?? sleep)(Number.isFinite(after) && after > 0 ? Math.min(after, 60) * 1000 : Math.min(2 ** attempt * 2000, 60_000));
      res = await send();
    }
    const textBody = await res.text();
    if (!res.ok) {
      let message = `status ${res.status}`;
      try {
        message = String(JSON.parse(textBody)?.message ?? message);
      } catch {
        /* not JSON */
      }
      if (res.status === 401 || res.status === 403) throw new Error(`the Supabase Management API refused the credential (status ${res.status}): set SUPABASE_ACCESS_TOKEN, or run where the network proxy supplies it`);
      throw new Error(`database (Management API): ${message.replace(/^Failed to run sql query:\s*/, "").trim()}`);
    }
    const parsed = textBody ? JSON.parse(textBody) : [];
    return Array.isArray(parsed) ? parsed.map(shapeRow) : [];
  }
}

/** A bind parameter as node-postgres would send it: objects as JSON, dates as timestamps, null as null. */
function bindValue(v: unknown): unknown {
  if (v === undefined || v === null) return null;
  const p = prepareValue(v);
  return Buffer.isBuffer(p) ? `\\x${p.toString("hex")}` : p;
}

/** Postgres's text form ("2026-12-22 09:18:40.137+00", as the API answers) or ISO 8601 ("…T…Z"). */
const TIMESTAMPTZ = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2}(?:\.\d+)?)(Z|[+-]\d{2}(?::?\d{2})?)$/;
export function timestampOf(v: string): Date | null {
  const m = TIMESTAMPTZ.exec(v);
  if (!m) return null;
  const zone = m[3] === "Z" ? "Z" : /^[+-]\d{2}$/.test(m[3]!) ? `${m[3]}:00` : m[3]!.replace(/^([+-]\d{2})(\d{2})$/, "$1:$2");
  const d = new Date(`${m[1]}T${m[2]}${zone}`);
  return Number.isNaN(d.getTime()) ? null : d;
}
function shapeRow(row: unknown): unknown {
  if (!row || typeof row !== "object" || Array.isArray(row)) return row;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) out[k] = typeof v === "string" ? (timestampOf(v) ?? v) : v;
  return out;
}
