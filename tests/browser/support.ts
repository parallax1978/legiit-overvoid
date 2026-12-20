/**
 * Starts the built app (next start) against a fresh test database seeded with invited people and waiting decisions.
 * Local sign-in is accepted only because the environment identity is "test".
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import net from "node:net";
import { freshDb, type TestDb } from "../support/db";
import { bootstrap } from "../../src/db/bootstrap";
import { holdForReview } from "../../src/engine/decisions";
import { TEST_HOST } from "../support/harness";

export interface App {
  url: string;
  t: TestDb;
  /** The server's own output so far, for diagnosing a failed check. */
  log(): string;
  stop(): Promise<void>;
}

const NOW = new Date();

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
    s.on("error", reject);
  });
}

async function hold(t: TestDb, key: string, kinds: string[], payload: Record<string, unknown>, extra: { recipients?: unknown[]; live?: unknown; account?: string } = {}) {
  const a = (await t.su.query(
    `insert into ov.actions (action_key, channel, operation, account_id, kind, content_hash, state, wake_at, payload, recipients, live_target, conversation_id)
     values ($1, 'email', $2, $3, $4, $1, 'eligible', $5, $6, $7, $8, $9) returning *`,
    [key, extra.live ? "blog.update" : "email.reply", extra.account ?? "acct-legiit", extra.live ? "modify_published" : "reply", NOW, payload, JSON.stringify(extra.recipients ?? []), extra.live ?? null, extra.live ? null : randomUuid()],
  )).rows[0];
  const c = await t.su.connect();
  try {
    return (await holdForReview(c, a, kinds as never, NOW, null)).itemId;
  } finally {
    c.release();
  }
}
const randomUuid = () => crypto.randomUUID();

export async function startApp(extraEnv: Record<string, string> = {}): Promise<App & { items: Record<string, string> }> {
  const t = await freshDb();
  const c = await t.su.connect();
  try {
    await bootstrap(c, { env: "test", projectRef: t.name, host: TEST_HOST, now: NOW });
  } finally {
    c.release();
  }
  const people: Array<[string, string[], boolean]> = [["owner", ["owner"], true], ["reviewer", ["reviewer"], false], ["approver", ["purchase_approver"], false], ["viewer", ["viewer"], false], ["operator", ["operator"], false]];
  for (const [k, roles, owner] of people) {
    const id = (await t.su.query(`insert into ov.users (email, display_name, is_owner) values ($1, $2, $3) returning id`, [`${k}@example.test`, k[0]!.toUpperCase() + k.slice(1), owner])).rows[0].id;
    for (const r of roles) await t.su.query(`insert into ov.user_roles (user_id, role) values ($1, $2)`, [id, r]);
  }
  await t.su.query(`insert into ov.accounts (id, identity, channel, provider, external_id, display_name) values
    ('acct-legiit', 'legiit', 'email', 'getresponse', 'L1', 'Legiit newsletter'), ('acct-blog', 'legiit', 'blog', 'legiit_blog', 'B1', 'Legiit blog'), ('acct-chris', 'chris_personal', 'x', 'x', 'C1', 'Chris on X')`);
  // Two sign-ins already made (Legiit and Chris personal), each with one account found and not yet bound. No tokens:
  // the dashboard only lists and binds; nothing here reaches a provider.
  for (const [identity, ext, name] of [["legiit", "UC-legiit", "Legiit on YouTube"], ["chris_personal", "UC-chris", "Chris on YouTube"]] as const) {
    const conn = (await t.su.query(`insert into ov.connections (provider, identity, status, auth_kind, products, external_user, display_name) values ('google', $1, 'connected', 'oauth2', '{youtube}', $2, $3) returning id`, [identity, `g-${identity}`, name])).rows[0].id;
    await t.su.query(`insert into ov.connection_candidates (connection_id, provider, channel, external_id, display_name) values ($1, 'youtube', 'youtube', $2, $3)`, [conn, ext, name]);
  }
  const items: Record<string, string> = {
    guest: await hold(t, "guest-reply", ["review_a", "rule_c"], { text: "Thanks for asking. Chris would be glad to join the show as a guest to talk about hiring SEO help." }, { recipients: [{ id: "c1", name: "Pat Host", address: "pat@example.test" }] }),
    refresh: await hold(t, "blog-refresh", ["review_b"], { title: "Legiit vs Fiverr for agencies", before: { title: "Legiit vs Fiverr (2024)", text: "Old intro." }, after: { title: "Legiit vs Fiverr for agencies", text: "Updated intro with verified facts." } }, { live: { assetId: "blog:legiit-vs-fiverr", stateHash: "s1", url: "https://legiit.com/blog/legiit-vs-fiverr" }, account: "acct-blog" }),
    fee: await hold(t, "fee-reply", ["review_a", "purchase"], { text: "We can go ahead with the $500 placement fee.", financial: { amountMinor: 50_000, currency: "USD" } }, { recipients: [{ id: "c2", name: "Sam Editor" }] }),
  };
  // One job that ran out of attempts, for the dead-letter list (no scheduler runs here, so a replay only queues it).
  await t.su.query(`insert into ov.jobs (key, class, payload, state, due_at, attempts, last_error) values ('produce:browser-dead', 'produce', '{"workOrderId": "wo-browser"}', 'dead', now(), 5, 'model call timed out')`);
  // One blog article for its CMS export, whose work carries an angle a spreadsheet would run as a formula, and its
  // scheduled post, for the activity export.
  const gate = (await t.su.query(`insert into ov.seller_gate_records (gate, subject_type, subject_id, subject_hash, rule_version, passed, outcome) values ('work_order', 'work_order', 'fixture', 'h', 'seller-rule/1', true, 'pass') returning id`)).rows[0].id;
  const article = (
    await t.su.query(
      `insert into ov.work_orders (family, channel, kind, audience, evidence, angle, destination_url, measurement, role, next_decision_at, state, work_order_gate_id)
       values ('06-editorial', 'blog', 'original', '{}', '{}', $1, 'https://legiit.com/categories/seo', '{}', 'copywriter', now(), 'producing', $2) returning id`,
      ['=HYPERLINK("https://evil.test","hire an SEO freelancer")', gate],
    )
  ).rows[0].id;
  const articleAsset = (await t.su.query(`insert into ov.assets (work_order_id, kind, channel) values ($1, 'article', 'blog') returning id`, [article])).rows[0].id;
  await t.su.query(`insert into ov.facts (key, value, status, sources, verified_at) values ('browser_orders_total', '"over one million orders since 2018"', 'verified', '[{"url": "https://legiit.com/about", "readAt": "2026-12-19"}]', now()) on conflict (key) do nothing`);
  const articleVersion = (
    await t.su.query(`insert into ov.asset_versions (asset_id, version, content, content_hash, quality_passed, claims) values ($1, 1, $2, 'h-article', true, '{browser_orders_total}') returning id`, [
      articleAsset,
      { title: "How to hire an SEO freelancer", text: "Start at https://legiit.com/categories/seo. Over one million orders since 2018.", altText: "A hiring checklist", hashtags: ["seo"] },
    ])
  ).rows[0].id;
  await t.su.query(`insert into ov.actions (action_key, channel, operation, account_id, kind, content_hash, state, wake_at, work_order_id) values ('k-article', 'blog', 'blog.posts.create', 'acct-blog', 'original', 'h-article', 'scheduled', $1, $2)`, [new Date(NOW.getTime() + 3600_000), article]);
  Object.assign(items, { article, articleVersion });
  const port = await freePort();
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: "production",
    PORT: String(port),
    OV_DATABASE_URL: t.url,
    OV_ENV: "test",
    OV_PROJECT_REF: t.name,
    OV_AUTH: "local",
    OV_LOCAL_AUTH_SECRET: randomBytes(32).toString("hex"),
    OV_DB_POOL_MAX: "4",
    // A placeholder client so the dashboard offers the X sign-in; the tests never follow the link to X.
    OV_OAUTH_X_CLIENT_ID: "test-client-id",
    OV_OAUTH_X_CLIENT_SECRET: "test-client-not-a-secret",
    ...extraEnv,
  };
  const proc: ChildProcess = spawn("pnpm", ["exec", "next", "start", "-p", String(port), "-H", "127.0.0.1"], { env, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  proc.stdout?.on("data", (d) => (log += d));
  proc.stderr?.on("data", (d) => (log += d));
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(`${url}/sign-in`);
      if (r.status < 500) break;
    } catch {
      /* not up yet */
    }
    if (i > 120 || proc.exitCode !== null) throw new Error(`app did not start:\n${log}`);
    await new Promise((r) => setTimeout(r, 500));
  }
  return {
    url,
    t,
    items,
    log: () => log,
    async stop() {
      proc.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 300));
      await t.drop();
    },
  };
}
