import type { ReactNode } from "react";
import { notFound, redirect } from "next/navigation";
import { can, context, integrationsNow, mayChange, origin } from "../../../_lib/data";
import { bindAction, stepAction } from "../../../actions";
import { scopesFor, SIGN_INS } from "../../../../connections/catalog";
import { GROUPS, integration, type SetupStep } from "../../../../connections/integrations";
import { MANAGED_SETTINGS } from "../../../../connections/settings";
import { emailLists, emailSegments } from "../../../../providers/getresponse/adapter";
import { runtime } from "../../../../runtime/wiring";
import { STATUS, type IntegrationView } from "../../../../web/dashboard/integrations";
import { Copy, Form, OpenTarget, Submit } from "../../../_ui/client";
import { AccountKeyForm, APP_NAME, AppKeyForm, appNames, BUTTON, CheckNow, ConnectButtons, ConnectionRow, ContactImport, PermissionForm, SettingsForm, StatusBadge, who } from "../../../_ui/integration";
import { Icon, ProviderIcon } from "../../../_ui/icons";
import { At, Badge, Card, Fold, More, PageHead, Rich } from "../../../_ui/kit";

interface Step {
  id: string;
  title: string;
  done: boolean;
  /** Not needed for the integration to work. */
  optional?: boolean;
  /** Done at the provider: ticked by hand, so setup can be left and resumed. */
  byHand?: boolean;
  /** Ticked by a person, as opposed to shown by later evidence. */
  ticked?: boolean;
  /** The provider's last check refused what this step sets up, so it is open again whatever was ticked. */
  reopened?: boolean;
  body: ReactNode;
}

export async function generateMetadata({ params }: { params: Promise<{ integration: string }> }) {
  return { title: integration((await params).integration)?.title ?? "Accounts" };
}

/** Guided setup and management of one integration: what it needs, step by step, down to a working permission. */
export default async function IntegrationPage({ params }: { params: Promise<{ integration: string }> }) {
  const { integration: id } = await params;
  const i = integration(id);
  if (!i) notFound();
  if (i.id === "gateway") redirect("/accounts/ai");
  const { s, now, zone } = await context();
  const { facts: f, views } = await integrationsNow();
  const v = views.find((x) => x.spec.id === i.id)!;
  const base = await origin();
  const operator = can(s, "operator");
  const owner = s.isOwner;
  const live = v.connections.filter((k) => k.status === "connected");
  const granted = v.accounts.filter((a) => a.grant);
  // GetResponse's own lists, to pick from by name. Where they cannot be read, the page still opens without them.
  const lists = new Map<string, Array<{ id: string; name: string }>>();
  const segments = new Map<string, Array<{ id: string; name: string }>>();
  if (i.id === "getresponse" && operator && live.length) {
    const deps = await runtime();
    const read = (a: string, into: typeof lists, from: typeof emailLists) =>
      Promise.race([from(deps.providerCtx, a), new Promise<null>((r) => setTimeout(() => r(null), 8_000))]).then((l) => void (l && into.set(a, l)), (e: unknown) => deps.log("email_lists.unread", { accountId: a, failure: (e as { failure?: { class?: string } }).failure?.class ?? (e instanceof Error ? e.name : "unknown") }));
    await Promise.all(v.accounts.flatMap((a) => [read(a.id, lists, emailLists), read(a.id, segments, emailSegments)]));
  }
  const needsAccount = !!(i.signIn || i.keyProvider);
  const values: Record<string, { label: string; value: string }> = {
    callback: { label: "callback address", value: `${base}/api/connect/${i.signIn}/callback` },
    origin: { label: "address of this dashboard", value: base },
    data_deletion: { label: "data deletion address", value: base },
    deauthorize: { label: "deauthorize address", value: base },
  };
  const isSet = (n: string) => ["dashboard", "host"].includes(f.settings.get(n)?.source ?? "none");
  const ticked = f.steps.get(i.id) ?? new Set<string>();

  const formDone = (st: SetupStep): boolean => {
    if (st.form === "app") return v.appReady;
    if (st.form === "key") return v.connections.length > 0;
    if (st.form === "app_key") return (i.appKeys ?? []).every((k) => f.appKeys.has(k.key));
    if (st.form === "settings") return (i.settings ?? []).some((x) => x.required) ? (i.settings ?? []).filter((x) => x.required).every((x) => isSet(x.name)) : (i.settings ?? []).some((x) => isSet(x.name));
    return false;
  };
  // Settings most people never need, which no step of their own asks for.
  const spare = i.steps.some((st) => st.form === "settings") ? [] : (i.settings ?? []);
  // A key the provider has stopped asking for: no step mentions it, but one saved earlier can still be replaced or removed.
  const looseKeys = !!i.appKeys?.length && !i.steps.some((st) => st.form === "app_key");
  const optional = (st: SetupStep) => (st.form === "app_key" && (i.appKeys ?? []).every((k) => !k.required)) || (st.form === "settings" && (i.settings ?? []).every((x) => !x.required));
  const evidence = i.steps.map((st) => !!st.form && !optional(st) && formDone(st));
  const steps: Step[] = i.steps.map((st, n) => {
    // Something entered later shows that the provider's own steps before it were done.
    const later = evidence.some((e, m) => e && m > n) || live.length > 0;
    // What the provider refused at its last check outranks a tick: the step is open until a check passes.
    const refusal = st.reopenedBy ? v.capabilities.find((c) => c.failure === st.reopenedBy) : undefined;
    const done = !refusal && (st.form ? formDone(st) : ticked.has(st.id) || later);
    return {
      id: st.id, title: st.title, done, optional: optional(st), byHand: !st.form, ticked: ticked.has(st.id), reopened: !!refusal,
      body: (
        <>
          {st.body.length > 0 && (st.body.length === 1 ? <p><Rich text={st.body[0]!} /></p> : <ol className="bullets numbered">{st.body.map((b) => <li key={b}><Rich text={b} /></li>)}</ol>)}
          {st.links && st.links.length > 0 && (
            <p className="row">
              {st.links.map((l) => l.url.startsWith("/") ? <More key={l.url} href={l.url}>{l.label}</More> : <a key={l.url} className="btn btn-sm" href={l.url} target="_blank" rel="noreferrer">{l.label} <Icon name="external" size={15} /></a>)}
            </p>
          )}
          {(st.copy ?? []).map((c) => <Copy key={c} label={values[c]!.label.replace(/^./, (x) => x.toUpperCase())} value={values[c]!.value} />)}
          {st.scopes && i.signIn && <Copy label="Permissions to allow" value={scopesFor(SIGN_INS[i.signIn], i.products ?? []).join("\n")} />}
          {st.form === "app" && i.signIn && <SettingsForm i={i} names={appNames(i.signIn)} signIn={i.signIn} f={f} owner={owner} now={now} zone={zone} button={`Save the ${APP_NAME[i.signIn]} app`} />}
          {st.form === "app" && looseKeys && (
            <Fold summary={`${i.appKeys![0]!.label} (no longer needed)`}>
              <AppKeyForm i={i} f={f} owner={owner} now={now} zone={zone} />
            </Fold>
          )}
          {st.form === "settings" && <SettingsForm i={i} names={i.settings ?? []} f={f} owner={owner} now={now} zone={zone} button={i.id === "alerts" ? "Save and send a test" : "Save"} />}
          {st.form === "app_key" && <AppKeyForm i={i} f={f} owner={owner} now={now} zone={zone} />}
          {st.form === "key" && <AccountKeyForm i={i} owner={owner} operator={operator} existing={v.connections} />}
          {st.form === "key" && spare.length > 0 && (
            <Fold summary={i.id === "getresponse" ? "I use GetResponse MAX" : `Use a different ${MANAGED_SETTINGS.get(spare[0]!.name)!.label.toLowerCase()}`}>
              <SettingsForm i={i} names={spare} f={f} owner={owner} now={now} zone={zone} button="Save" />
            </Fold>
          )}
        </>
      ),
    };
  });
  // The provider's sign-in comes as soon as the app details are in; what only adds to it can follow.
  if (i.signIn) {
    const at = i.steps.findIndex((st) => st.form === "app") + 1;
    const button = BUTTON[i.signIn];
    steps.splice(at, 0, {
      id: "connect", title: button, done: live.length > 0,
      body: !v.appReady ? <p className="muted">Save the {APP_NAME[i.signIn]} app details first. Then one button takes you to {APP_NAME[i.signIn]} and brings you back here.</p> : !operator ? <p className="notice">Connecting an account needs the operator role. Ask the owner.</p> : (
        <>
          <p>Sign in with the account that manages Legiit&apos;s {i.title} and leave every permission ticked. You come straight back here. If you cancel, nothing changes and you can start again.</p>
          <ConnectButtons i={i} owner={owner} reconnect={v.connections.length > 0} primary={live.length === 0} />
          <p className="hint" style={{ textAlign: "center" }}>This step cannot authorize {["social", "outreach"].includes(i.group) ? "posting" : "anything"}.</p>
        </>
      ),
    });
  }
  if (needsAccount) {
    steps.push({
      id: "choose", title: "Confirm the account", done: v.accounts.length > 0,
      body: v.accounts.length ? <p>{v.accounts.map((a) => a.name).join(", ")}</p> : v.connections.length ? <p><a href="#account">Choose the account below.</a></p> : <p className="muted">Overvoid shows what it found, and you choose which account it uses.</p>,
    });
    steps.push({ id: "allow", title: "Choose permissions", done: granted.length > 0, body: v.accounts.length ? <p><a href="#permissions">Choose what Overvoid may do.</a></p> : <p className="muted">Decide what Overvoid may do with the account. Until then it does nothing.</p> });
    const allowed = v.capabilities.filter((c) => granted.some((a) => a.grant!.operations.includes(c.id)));
    const refused = allowed.find((c) => c.failure);
    steps.push({
      id: "ready", title: "Check readiness", done: granted.length > 0 && allowed.every((c) => c.state === "ready"),
      body: !granted.length ? <p className="muted">Each permission is tested without posting anything. Work starts by itself once its test passes.</p> : allowed.every((c) => c.state === "ready") ? <p>Every check passed. Overvoid uses this account by itself, under your reviews.</p> : refused ? (
        <>
          <p>{refused.detail}</p>
          {operator && <CheckNow i={i} />}
        </>
      ) : <p>Overvoid is checking each permission. This takes a few minutes.</p>,
    });
  }
  const current = steps.find((x) => !x.done && !x.optional)?.id ?? null;
  // Someone who already has the key or the app details can enter them without ticking off the steps before.
  const entry = steps.find((x) => !x.done && !x.optional && i.steps.some((st) => st.id === x.id && st.form))?.id ?? null;
  const progress = steps.filter((x) => !x.optional);
  const complete = current === null;
  const setup = steps.length > 0 && (
    <Card title={complete ? "Setup" : "Set it up"} id="setup" action={<span className="muted small num">{progress.filter((x) => x.done).length} of {progress.length} steps done</span>}>
      <ol className="steps">
        {steps.map((x) => (
          <li key={x.id} className={`step${x.done ? " step-done" : x.id === current ? " step-now" : ""}`}>
            <details className="step-box" open={x.id === current || x.id === entry || undefined} id={`step-${x.id}`}>
              <summary>
                <h3>{x.title}</h3>
                {x.optional && !x.done && <span className="muted small">Optional</span>}
                {x.done && <span className="visually-hidden">, done</span>}
              </summary>
              <div className="stack-sm step-body">
                {x.body}
                {x.reopened && operator && <CheckNow i={i} className="btn btn-sm btn-tint" />}
                {x.byHand && operator && !x.reopened && (
                  <Form action={stepAction} className="" guard={false} label={`Progress: ${x.title}`}>
                    <input type="hidden" name="integration" value={i.id} />
                    <input type="hidden" name="returnTo" value={`/accounts/${i.id}`} />
                    <input type="hidden" name="step" value={x.id} />
                    {x.ticked ? (
                      <Submit className="btn btn-sm btn-quiet" name="done" value="false">Reopen this step</Submit>
                    ) : (
                      !x.done && <Submit className="btn btn-sm btn-tint" name="done" value="true"><Icon name="check" size={16} /> I have done this</Submit>
                    )}
                  </Form>
                )}
              </div>
            </details>
          </li>
        ))}
      </ol>
      {!complete && <p className="hint">You can leave at any point. Finished steps are remembered.</p>}
    </Card>
  );
  const emailAccounts = v.accounts.filter((a) => a.channel === "email" && a.grant?.operations.some((o) => o.endsWith(".contacts.import")) && mayChange(s, a.identity));
  const title = v.status === "not_connected" || (!complete && !v.connections.length) ? `Set up ${i.title}` : i.title;
  return (
    <div className="page">
      <OpenTarget />
      <PageHead
        back={{ href: "/accounts", label: "Accounts" }}
        title={
          <span className="row" style={{ flexWrap: "nowrap" }}>
            <ProviderIcon id={i.id} size={44} /> {title}
          </span>
        }
        action={<StatusBadge v={v} />}
      >
        {i.enables}
      </PageHead>
      <div className="grid grid-wide">
        <div className="stack">
          {(v.error || v.status === "limited" || v.status === "provider_approval" || v.status === "reconnect") && (
            <section className={`notice ${v.error ? "notice-bad" : "notice-warn"}`} aria-label="What is wrong">
              <strong>{v.error ?? v.summary}</strong>
              {v.error && v.error !== v.summary && <p>{v.summary}</p>}
              {v.status === "reconnect" && i.signIn && operator && <ConnectButtons i={i} owner={owner} reconnect />}
              {v.status === "provider_approval" && i.approval && <p>{i.approval}</p>}
            </section>
          )}
          {i.unavailable && (
            <Card title="Why this cannot be connected yet" id="unavailable">
              <p>{i.unavailable}</p>
              <p className="muted">Nothing in Overvoid depends on it.</p>
            </Card>
          )}
          {i.builtIn && (
            <Card title="Already working" id="builtin">
              <p>{i.builtIn}</p>
            </Card>
          )}
          {!complete && setup}
          {(v.unbound.length > 0 || v.accounts.length > 0 || v.connections.length > 0) && (
            <Card title="Account" id="account" action={(i.keyProvider || i.appKeys?.length) && operator && v.connections.length > 0 ? <CheckNow i={i} /> : undefined}>
              {v.unbound.length > 0 && (
                <div className="stack-sm">
                  <p>
                    <strong>Choose the account Overvoid should use.</strong> <span className="muted">Choosing it gives no permission yet.</span>
                  </p>
                  <ul className="stack-sm">
                    {v.unbound.map((k) => (
                      <li key={k.id} className="post row row-between">
                        <span>
                          <span className="strong">{k.displayName}</span>
                          <br />
                          <span className="muted small">
                            {k.externalId} · for {who(k.identity)}
                          </span>
                        </span>
                        {mayChange(s, k.identity) && (
                          <Form action={bindAction} className="" guard={false} label={`Use ${k.displayName}`}>
                            <input type="hidden" name="candidateId" value={k.id} />
                            <input type="hidden" name="identity" value={k.identity} />
                            <input type="hidden" name="returnTo" value={`/accounts/${i.id}`} />
                            <Submit className={v.accounts.length ? "btn btn-sm" : "btn btn-primary btn-sm"} label={`Use this account: ${k.displayName}`} busy="Choosing…">
                              Use this account
                            </Submit>
                          </Form>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {v.accounts.length > 0 && (
                <ul className="stack-sm">
                  {v.accounts.map((a) => (
                    <li key={a.id} className="row row-between" id={`account-${a.id}`}>
                      <span>
                        <span className="strong">{a.name}</span>
                        <br />
                        <span className="muted small">
                          {a.externalId} · {who(a.identity)}
                        </span>
                      </span>
                      <Badge tone={a.grant ? "good" : "idle"}>{a.grant ? "Allowed to act" : "No permission yet"}</Badge>
                    </li>
                  ))}
                </ul>
              )}
              {v.connections.length > 0 && (
                <>
                  <h3 className="sub">Connection</h3>
                  <ul className="stack">
                    {v.connections.map((k) => (
                      <ConnectionRow key={k.id} k={k} i={i} may={mayChange(s, k.identity)} owner={owner} now={now} zone={zone} />
                    ))}
                  </ul>
                </>
              )}
            </Card>
          )}
          {v.accounts.length > 0 && (
            <Card title="Permissions" id="permissions">
              <p className="muted">What Overvoid may do on {v.accounts.length === 1 ? "this account" : "each account"}, and which of it still waits for you.</p>
              {v.accounts.map((a) =>
                mayChange(s, a.identity) ? (
                  v.accounts.length === 1 ? <PermissionForm key={a.id} a={a} i={i} now={now} zone={zone} lists={lists.get(a.id)} segments={segments.get(a.id)} /> : <Fold key={a.id} summary={`${a.name}${a.grant ? "" : ": not allowed yet"}`} open={!a.grant}><PermissionForm a={a} i={i} now={now} zone={zone} lists={lists.get(a.id)} segments={segments.get(a.id)} /></Fold>
                ) : (
                  <p key={a.id} className="notice">
                    {a.identity === "chris_personal" ? "Only Chris can change permissions on his own accounts." : "Changing permissions needs the operator role. Ask the owner."} {a.grant ? `${a.name} is allowed ${a.grant.operations.length} kinds of work.` : `${a.name} has no permission yet.`}
                  </p>
                ),
              )}
            </Card>
          )}
          {emailAccounts.length > 0 && (
            <Card title="Contacts" id="contacts">
              {emailAccounts.map((a) => (
                <ContactImport key={a.id} a={a} i={i} />
              ))}
            </Card>
          )}
          {complete && setup}
          <Capabilities v={v} />
        </div>

        <aside className="stack" aria-label={`About ${i.title}`}>
          <Card title="At a glance" id="glance" action={!needsAccount && operator && (v.lastCheck || (i.id === "alerts" && isSet("OV_ALERT_URL"))) && (owner || i.id !== "alerts") ? <CheckNow i={i} /> : undefined}>
            <dl className="glance">
              <div>
                <dt>Status</dt>
                <dd>{STATUS[v.status].label}</dd>
              </div>
              {v.missing.length > 0 && !i.unavailable && (
                <div>
                  <dt>Still needed</dt>
                  <dd>
                    <ul className="bullets">
                      {v.missing.map((m) => (
                        <li key={m}>{m}</li>
                      ))}
                    </ul>
                  </dd>
                </div>
              )}
              <div>
                <dt>Last connection check</dt>
                <dd>{v.lastCheck ? <><At iso={v.lastCheck.at} now={now} zone={zone} />{v.lastCheck.ok ? ": passed" : ": failed"}</> : i.builtIn ? "Checked as it is used" : "Not checked yet"}</dd>
              </div>
              <div>
                <dt>Charges</dt>
                <dd>{i.charges}</dd>
              </div>
              {i.restrictions.length > 0 && (
                <div>
                  <dt>Good to know</dt>
                  <dd>
                    <ul className="bullets">
                      {i.restrictions.map((r) => (
                        <li key={r}>{r}</li>
                      ))}
                    </ul>
                  </dd>
                </div>
              )}
              {i.approval && (
                <div>
                  <dt>Provider approval</dt>
                  <dd>{i.approval}</dd>
                </div>
              )}
              {i.developer && (
                <div>
                  <dt>Developer work</dt>
                  <dd>{i.developer}</dd>
                </div>
              )}
            </dl>
            {v.permissions.length > 0 && (
              <Fold summary={`Permissions ${i.signIn ? APP_NAME[i.signIn] : "the provider"} granted (${v.permissions.length})`}>
                <ul className="bullets small">
                  {v.permissions.map((p) => (
                    <li key={p} style={{ overflowWrap: "anywhere" }}>
                      {p}
                    </li>
                  ))}
                </ul>
              </Fold>
            )}
            {(i.alsoSee ?? []).map((l) => (
              <p key={l.href}>
                <More href={l.href}>{l.label}</More>
              </p>
            ))}
          </Card>
          <p className="muted small">
            <Icon name="lock" size={14} /> Keys and secrets are stored encrypted, checked with {i.signIn ? APP_NAME[i.signIn] : "the provider"} before they are saved, and never shown again.
          </p>
          <p className="muted small">Part of {GROUPS.find((g) => g.id === i.group)!.title}.</p>
        </aside>
      </div>
    </div>
  );
}

const CAP: Record<IntegrationView["capabilities"][number]["state"], { label: string; tone: "good" | "warn" | "idle" }> = { ready: { label: "Works now", tone: "good" }, waiting: { label: "Allowed, being checked", tone: "warn" }, off: { label: "Off", tone: "idle" }, unavailable: { label: "Not available", tone: "idle" } };

function Capabilities({ v }: { v: IntegrationView }) {
  if (!v.capabilities.length) return null;
  const order = ["ready", "waiting", "off", "unavailable"];
  const list = [...v.capabilities].sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state) || Number(a.read) - Number(b.read));
  const ready = list.filter((c) => c.state === "ready").length;
  return (
    <Card title="What Overvoid can do with it" id="capabilities" action={<span className="muted small num nowrap">{ready} of {list.length} working</span>} pad={false}>
      <ul className="divided">
        {list.map((c) => (
          <li key={c.id} className="row row-between row-top" style={{ flexWrap: "nowrap" }}>
            <span>
              {c.title}
              {c.detail && c.state !== "off" && c.detail !== v.summary && <span className="hint" style={{ display: "block" }}>{c.detail}</span>}
            </span>
            <Badge tone={CAP[c.state].tone}>{c.failure ? "Check failed" : CAP[c.state].label}</Badge>
          </li>
        ))}
      </ul>
    </Card>
  );
}
