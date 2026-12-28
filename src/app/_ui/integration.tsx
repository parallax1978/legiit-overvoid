/** The Integrations Center's cards and forms. No secret is ever rendered: a stored one shows only when it was saved. */
import { operationName } from "../../web/dashboard/operations";
import { disconnectAction, grantAction, importContactsAction, recheckAction, rediscoverAction, removeIntegrationSettingsAction, saveIntegrationAction, storeKeyAction } from "../actions";
import { API_KEY_PROVIDERS, SIGN_INS, type SignInId } from "../../connections/catalog";
import { INTEGRATIONS, type Integration } from "../../connections/integrations";
import { signInSettings } from "../../connections/manage";
import { MANAGED_SETTINGS, type SettingState } from "../../connections/settings";
import { GRANT_GROUPS, grantOptions, isMembershipRead, type GrantGroup } from "../../web/dashboard/grant-options";
import { STATUS, type AccountView, type Facts, type IntegrationView } from "../../web/dashboard/integrations";
import { LIST_USES, segmentOfLines, usesOfLists } from "../../core/email-audience";
import { Dialog, Form, Submit } from "./client";
import { Icon, ProviderIcon } from "./icons";
import { At, Badge, Fold, More } from "./kit";

export const BUTTON: Record<SignInId, string> = { google: "Connect with Google", meta: "Connect with Facebook", threads: "Connect with Threads", x: "Connect with X", linkedin: "Connect with LinkedIn", tiktok: "Connect with TikTok", pinterest: "Connect with Pinterest", microsoft: "Connect with Microsoft" };
export const APP_NAME: Record<SignInId, string> = { google: "Google", meta: "Meta", threads: "Threads", x: "X", linkedin: "LinkedIn", tiktok: "TikTok", pinterest: "Pinterest", microsoft: "Microsoft" };
export const who = (identity: string) => (identity === "chris_personal" ? "Chris's own account" : "Legiit");

/** What a person has to have at hand before starting, in a few words. */
export function requirement(i: Integration): string {
  if (i.builtIn) return "Nothing to set up";
  if (i.unavailable) return "Not offered yet";
  if (i.developer) return "Your developers' work required";
  if (i.signIn) return `${APP_NAME[i.signIn]} app and sign-in required`;
  if (i.keyProvider) return i.keyLabels ? `${i.keyLabels.secret} required` : "Key required";
  if (i.appKeys?.length) return `${i.appKeys[0]!.label} required`;
  return i.settings?.some((s) => s.required) ? `${MANAGED_SETTINGS.get(i.settings.find((s) => s.required)!.name)!.label} required` : "Optional settings";
}

export function StatusBadge({ v }: { v: IntegrationView }) {
  const s = STATUS[v.status];
  return <Badge tone={s.tone}>{s.label}</Badge>;
}

export const setupHref = (v: IntegrationView) => (v.spec.id === "gateway" ? "/accounts/ai" : `/accounts/${v.spec.id}`);

export function IntegrationCard({ v }: { v: IntegrationView }) {
  const fresh = v.status === "not_connected";
  const begun = !fresh && v.status !== "developer" && !v.spec.builtIn;
  return (
    <li className={`card int-card${begun ? " int-on" : ""}`}>
      <div className="row row-top" style={{ flexWrap: "nowrap" }}>
        <ProviderIcon id={v.spec.id} />
        <div className="grow">
          <h3>{v.spec.title}</h3>
          <p className="small muted">{requirement(v.spec)}</p>
        </div>
      </div>
      <p className="small">{fresh ? v.spec.enables : v.error && v.status !== "active" ? v.error : v.summary}</p>
      {!fresh && v.status !== "active" && v.missing.length > 0 && !v.spec.unavailable && !(v.summary.startsWith("Still needed") && v.missing.length === 1) && (
        <p className="small muted">Still needed: {v.missing.slice(0, 3).join(", ")}.</p>
      )}
      <div className="int-foot">
        <More href={setupHref(v)}>
          {fresh ? "View setup" : (v.next?.label ?? "View details")}
          <span className="visually-hidden">: {v.spec.title}</span>
        </More>
        <StatusBadge v={v} />
      </div>
    </li>
  );
}

/** One managed setting as a labelled field. A secret is never sent back: the box is empty and says when it was saved. */
function SettingField({ name, state, now, zone, required }: { name: string; state: SettingState | undefined; now: Date; zone: string; required: boolean }) {
  const m = MANAGED_SETTINGS.get(name)!;
  const set = state?.source === "dashboard" || state?.source === "host";
  const id = `f-${name}`;
  const hint = `${id}-hint`;
  const common = { id, name, "aria-describedby": hint, autoComplete: "off", spellCheck: false } as const;
  return (
    <div className="field">
      <input type="hidden" name="setting" value={name} />
      <label htmlFor={id} className="label">
        {m.label}
        {!required && <span className="muted"> (optional)</span>}
      </label>
      {m.choices ? (
        <select {...common} defaultValue={state?.value ?? ""}>
          <option value="">Choose one</option>
          {m.choices.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
      ) : name === "OV_EVENT_ORIGINS" ? (
        <textarea {...common} rows={3} placeholder={m.placeholder} defaultValue={(state?.value ?? "").split(",").join("\n")} />
      ) : m.secret ? (
        <span className="input-icon">
          <input {...common} type="password" autoComplete="new-password" placeholder={set ? "Saved. Leave empty to keep it" : m.placeholder} required={required && !set} />
          <Icon name="lock" size={18} />
        </span>
      ) : (
        <input {...common} placeholder={m.placeholder} defaultValue={state?.value ?? m.initial ?? ""} required={required && !set} />
      )}
      <span className="hint" id={hint}>
        {m.help}
        {set && m.secret && (
          <>
            {" "}
            {state?.updatedAt ? (
              <>
                Saved <At iso={state.updatedAt.toISOString()} now={now} zone={zone} />
                {state.updatedBy ? ` by ${state.updatedBy}` : ""}.
              </>
            ) : (
              "Saved on the server; a value entered here replaces it."
            )}
          </>
        )}
      </span>
    </div>
  );
}

const isSet = (s: SettingState | undefined) => s?.source === "dashboard" || s?.source === "host";

/** Provider details held for the whole app. Only the owner may enter, replace or remove them. */
export function SettingsForm({ i, names, signIn, f, owner, now, zone, button }: { i: Integration; names: Array<{ name: string; required: boolean }>; signIn?: SignInId; f: Facts; owner: boolean; now: Date; zone: string; button: string }) {
  const saved = names.filter((n) => isSet(f.settings.get(n.name)));
  if (!owner) return <p className="notice">Only the owner can enter these details. {saved.length ? "They are saved." : "They are not saved yet."}</p>;
  const shared = signIn ? INTEGRATIONS.filter((x) => x.signIn === signIn && x.id !== i.id).map((x) => x.title) : [];
  return (
    <>
      <Form action={saveIntegrationAction} label={`${i.title} details`} autoComplete="off">
        <input type="hidden" name="integration" value={i.id} />
        {signIn && <input type="hidden" name="signIn" value={signIn} />}
        <input type="hidden" name="returnTo" value={`/accounts/${i.id === "gateway" ? "ai" : i.id}`} />
        {names.map((n) => (
          <SettingField key={n.name} name={n.name} state={f.settings.get(n.name)} now={now} zone={zone} required={n.required} />
        ))}
        <Submit className="btn btn-primary btn-block" busy="Checking with the provider…">
          {saved.length ? "Save changes" : button}
        </Submit>
      </Form>
      {saved.length > 0 && (
        <Dialog button="Remove these details" className="btn btn-quiet btn-sm" title={`Remove the ${signIn ? `${APP_NAME[signIn]} app` : i.title} details?`}>
          <p>
            Overvoid stops using them at once{signIn ? ", and connections that depend on them can no longer renew themselves" : ""}. Nothing is changed at the provider.
            {shared.length > 0 && ` The same app also serves ${shared.join(", ")}.`}
          </p>
          <Form action={removeIntegrationSettingsAction} guard={false} label="Remove details">
            <input type="hidden" name="integration" value={i.id} />
            {signIn && <input type="hidden" name="signIn" value={signIn} />}
            <input type="hidden" name="returnTo" value={`/accounts/${i.id === "gateway" ? "ai" : i.id}`} />
            {saved.map((n) => (
              <input key={n.name} type="hidden" name="setting" value={n.name} />
            ))}
            <Submit className="btn btn-danger" busy="Removing…">
              Remove the details
            </Submit>
          </Form>
        </Dialog>
      )}
    </>
  );
}

export const appNames = (signIn: SignInId) => signInSettings(signIn).map((name) => ({ name, required: true }));

/** An application key: one per app, used without an account (reading public pages, model answers). Owner only. */
export function AppKeyForm({ i, f, owner, now, zone }: { i: Integration; f: Facts; owner: boolean; now: Date; zone: string }) {
  return (
    <div className="stack">
      {(i.appKeys ?? []).map((k) => {
        const saved = f.appKeys.get(k.key);
        if (!owner) return <p key={k.key} className="notice">Only the owner can enter the {k.label}. {saved ? "It is saved." : "It is not saved yet."}</p>;
        return (
          <div key={k.key} className="stack-sm">
            <Form action={storeKeyAction} label={k.label} autoComplete="off">
              <input type="hidden" name="provider" value={k.key} />
              <input type="hidden" name="returnTo" value={`/accounts/${i.id}`} />
              <div className="field">
                <label className="label" htmlFor={`k-${k.key}`}>
                  {k.label}
                  {!k.required && <span className="muted"> (optional)</span>}
                </label>
                <span className="input-icon">
                  <input id={`k-${k.key}`} name="secret" type="password" autoComplete="new-password" required placeholder={saved ? "Saved. Paste a new one to replace it" : undefined} aria-describedby={`k-${k.key}-hint`} />
                  <Icon name="lock" size={18} />
                </span>
                <span className="hint" id={`k-${k.key}-hint`}>
                  {k.why}
                  {saved && (
                    <>
                      {" "}
                      Saved <At iso={saved.updatedAt} now={now} zone={zone} />
                      {saved.by ? ` by ${saved.by}` : ""}.
                    </>
                  )}
                </span>
              </div>
              <Submit className={saved ? "btn btn-block" : "btn btn-primary btn-block"} busy="Checking the key…">
                {saved ? "Replace the key" : "Save and check"}
              </Submit>
            </Form>
            {saved && (
              <Dialog button={`Remove the ${k.label}`} className="btn btn-quiet btn-sm" title={`Remove the ${k.label}?`}>
                <p>The stored key is deleted. {k.why.replace(/^Lets Overvoid /, "Overvoid can no longer ").replace(/\. .*/, ".")}</p>
                <Form action={removeIntegrationSettingsAction} guard={false} label={`Remove the ${k.label}`}>
                  <input type="hidden" name="integration" value={i.id} />
                  <input type="hidden" name="returnTo" value={`/accounts/${i.id}`} />
                  <input type="hidden" name="appKey" value={k.key} />
                  <Submit className="btn btn-danger" busy="Removing…">
                    Remove the key
                  </Submit>
                </Form>
              </Dialog>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** A key for one account: checked with the provider before it is stored, and stored encrypted. */
export function AccountKeyForm({ i, owner, operator, existing }: { i: Integration; owner: boolean; operator: boolean; existing: IntegrationView["connections"] }) {
  const l = i.keyLabels!;
  const meta = Object.entries(API_KEY_PROVIDERS[i.keyProvider!]?.meta ?? {});
  const getKey = i.steps.find((s) => s.links?.length && s.form !== "key")?.links?.[0];
  if (!operator) return <p className="notice">Connecting an account needs the operator role. Ask the owner.</p>;
  const generated = i.keyProvider === "site";
  return (
    <Form action={storeKeyAction} label={`Connect ${i.title}`} autoComplete="off">
      <input type="hidden" name="provider" value={i.keyProvider} />
      <input type="hidden" name="returnTo" value={`/accounts/${i.id}`} />
      <div className="field">
        <label className="label" htmlFor="externalId">
          {l.account}
        </label>
        <input id="externalId" name="externalId" required placeholder={l.accountPlaceholder} autoCapitalize="none" spellCheck={false} aria-describedby="externalId-hint" />
        <span className="hint" id="externalId-hint">
          {l.accountHelp}
        </span>
      </div>
      {generated ? (
        <input type="hidden" name="create" value="true" />
      ) : (
        <div className="field">
          <span className="row row-between">
            <label className="label" htmlFor="secret">
              {l.secret}
            </label>
            {getKey && (
              <a className="more small" href={getKey.url} target="_blank" rel="noreferrer">
                Where to get it <Icon name="external" size={14} />
              </a>
            )}
          </span>
          <span className="input-icon">
            <input id="secret" name="secret" type="password" required autoComplete="new-password" placeholder={`Paste the ${l.secret.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase())}`} aria-describedby="secret-hint" />
            <Icon name="lock" size={18} />
          </span>
          <span className="hint" id="secret-hint">
            {l.secretHelp}
          </span>
        </div>
      )}
      <Fold summary="More options">
        <div className="form">
          <div className="field">
            <label className="label" htmlFor="identity">
              Whose account is it?
            </label>
            <select id="identity" name="identity" defaultValue="legiit">
              <option value="legiit">Legiit</option>
              {owner && <option value="chris_personal">Chris&apos;s own account</option>}
            </select>
            <span className="hint">Legiit&apos;s accounts and personal accounts are kept apart, each with its own permission.</span>
          </div>
          <div className="field">
            <label className="label" htmlFor="displayName">
              Name shown on the dashboard
            </label>
            <input id="displayName" name="displayName" placeholder="Same as above" />
          </div>
          {meta.map(([name, label]) => (
            <div className="field" key={name}>
              <label className="label" htmlFor={name}>
                {name === "x_domain" ? "GetResponse MAX domain" : label}
              </label>
              <input id={name} name={name} />
              <span className="hint">Only for GetResponse MAX customers.</span>
            </div>
          ))}
        </div>
      </Fold>
      <Submit className="btn btn-primary btn-block" busy="Checking the key…">
        {generated ? "Create the key and connect" : existing.length ? "Replace or add an account" : i.id === "forum" ? "Connect forum account" : `Connect ${i.title}`}
      </Submit>
      <p className="hint" style={{ textAlign: "center" }}>
        This step cannot authorize {["social", "outreach", "email"].includes(i.group) ? "posting" : "anything"}.
      </p>
    </Form>
  );
}

/** The provider's own sign-in, once its app details are saved. */
export function ConnectButtons({ i, owner, reconnect, primary = true }: { i: Integration; owner: boolean; reconnect?: boolean; primary?: boolean }) {
  const href = (identity: string) => `/api/connect/${i.signIn}/start?${new URLSearchParams({ identity, products: (i.products ?? []).join(","), from: i.id })}`;
  return (
    <div className="stack-sm">
      <a className={`btn ${primary ? "btn-primary" : ""} btn-block`} href={href("legiit")}>
        <ProviderIcon id={i.signIn === "google" ? "google" : i.id} size={22} /> {reconnect ? BUTTON[i.signIn!].replace("Connect", "Reconnect") : BUTTON[i.signIn!]}
      </a>
      {owner && i.group !== "advertising" && (
        <a className="btn btn-quiet btn-block btn-sm" href={href("chris_personal")}>
          Connect my own account instead
        </a>
      )}
    </div>
  );
}

const OPERATIONS: Record<GrantGroup, string> = GRANT_GROUPS;

/** Everything one account may be allowed to do, with the effect of each choice, under the reviews that stay in force. */
export function PermissionForm({ a, i, now, zone, lists = null, segments = null }: { a: AccountView; i: Integration; now: Date; zone: string; lists?: Array<{ id: string; name: string }> | null; segments?: Array<{ id: string; name: string }> | null }) {
  const picked = segmentOfLines(a.grant?.audiences ?? []);
  // One chosen earlier stays on offer even when the provider's list of segments could not be read just now.
  const offered = [...(picked && !segments?.some((x) => x.id === picked.id) ? [picked] : []), ...(segments ?? [])];
  const chosenSegment = offered.find((x) => x.id === picked?.id);
  const uses = lists?.length ? usesOfLists(a.grant?.audiences ?? []) : null;
  const options = grantOptions(a);
  const granted = a.grant?.operations ?? null;
  const gone = (granted ?? []).filter((id) => !options.some((o) => o.id === id) && !isMembershipRead(id));
  if (!options.length) return <p className="muted">Overvoid has nothing it can do on this kind of account.</p>;
  const returnTo = `/accounts/${i.id}`;
  return (
    <>
      <Form action={grantAction} label={`Permissions for ${a.name}`}>
        <input type="hidden" name="accountId" value={a.id} />
        <input type="hidden" name="returnTo" value={returnTo} />
        {granted ? (
          <p>
            Allowed <At iso={a.grant!.grantedAt} now={now} zone={zone} />
            {a.grant!.by ? ` by ${a.grant!.by}` : ""}
            {a.grant!.expiresAt ? (
              <>
                , until <At iso={a.grant!.expiresAt} now={now} zone={zone} exactly />
              </>
            ) : (
              ", until you remove it"
            )}
            .
          </p>
        ) : (
          <p>The ticks are a suggestion. Untick anything you do not want. Nothing runs on this account until you press Allow.</p>
        )}
        {a.grant && a.grant.exclusionsUnreadable > 0 && <p role="alert" className="notice notice-bad">{a.grant.exclusionsUnreadable} exclusion(s) cannot be read, so this account&apos;s work waits. Enter the exclusions again and save.</p>}
        {(Object.keys(OPERATIONS) as GrantGroup[]).map((g) => {
          const list = options.filter((o) => o.group === g);
          return (
            list.length > 0 && (
              <fieldset key={g} className="group">
                <legend>{OPERATIONS[g]}</legend>
                {list.map((o) => (
                  <label key={o.id} className="check">
                    <input type="checkbox" name="operations" value={o.id} defaultChecked={granted ? granted.includes(o.id) : o.suggested} />
                    <span>
                      {operationName(o.id, o.title)}
                      {o.note && <span className="hint">{o.note}</span>}
                    </span>
                  </label>
                ))}
              </fieldset>
            )
          );
        })}
        {gone.length > 0 && <p className="hint">{gone.length} earlier permission{gone.length === 1 ? " is" : "s are"} no longer offered here and run nothing. Saving removes {gone.length === 1 ? "it" : "them"}.</p>}
        {a.channel === "email" && lists && uses && (
          <fieldset className="group">
            <legend>Who may Overvoid write emails for?</legend>
            {offered.length > 0 && (
              <div className="field">
                <label className="label" htmlFor={`seg-${a.id}`}>
                  Your segment of past or lapsed customers
                </label>
                <select id={`seg-${a.id}`} name="customerSegment" defaultValue={chosenSegment ? `${chosenSegment.id} ${chosenSegment.name}` : ""}>
                  <option value="">Not chosen: I will pick who gets each draft</option>
                  {offered.map((x) => (
                    <option key={x.id} value={`${x.id} ${x.name}`}>
                      {x.name}
                    </option>
                  ))}
                </select>
                <span className="hint">Emails to win customers back are saved as drafts for these people.</span>
              </div>
            )}
            {lists.map((l) => (
              <div key={l.id} className="field">
                <input type="hidden" name="listId" value={l.id} />
                <input type="hidden" name={`listName:${l.id}`} value={l.name} />
                <label className="label" htmlFor={`use-${l.id}`}>
                  {l.name}
                </label>
                <select id={`use-${l.id}`} name={`listUse:${l.id}`} defaultValue={uses.get(l.id) ?? ""}>
                  <option value="">Do not email this list</option>
                  {Object.entries(LIST_USES).map(([k, t]) => (
                    <option key={k} value={k}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </fieldset>
        )}
        {a.channel === "email" && !(lists && uses) && (
          <div className="field">
            <label className="label" htmlFor={`aud-${a.id}`}>
              Who may receive email from this account
            </label>
            <textarea id={`aud-${a.id}`} name="audiences" rows={3} defaultValue={a.grant?.audiences.join("\n") ?? ""} placeholder="customers: name Customers; lists campaign:abc; intents existing_customers; record customer; complete yes" />
            <span className="hint">One audience per line. Newsletters wait until at least one is recorded. An audience of existing sellers is used only when its record proves every member sells on Legiit.</span>
          </div>
        )}
        <Fold summary="Limits: topics, countries, products or an end date">
          <div className="form">
            <div className="field">
              <label className="label" htmlFor={`ex-${a.id}`}>
                Never use this account for
              </label>
              <textarea id={`ex-${a.id}`} name="exclusions" rows={3} defaultValue={a.grant?.exclusions.join("\n") ?? ""} placeholder={"topic: gambling\ncountry: DE\nproduct: legiit_leads\ndestination: https://legiit.com/page"} />
              <span className="hint">One per line: topic, destination, country or product, then a colon and the value.</span>
            </div>
            <div className="field">
              <label className="label" htmlFor={`end-${a.id}`}>
                Ends on
              </label>
              <input id={`end-${a.id}`} name="expiresAt" type="date" defaultValue={a.grant?.expiresAt?.slice(0, 10) ?? ""} />
              <span className="hint">Leave empty to keep the permission until you remove it. The day is counted in UTC.</span>
            </div>
          </div>
        </Fold>
        <div className="notice">
          <strong>What stays the same.</strong> Every reply and every change to something already published waits for your approval while those reviews are on. Speaking pitches, ads and purchases always need their own approval. Overvoid never recruits freelancers or sellers.
        </div>
        <Submit className="btn btn-primary btn-block" name="op" value="grant" busy="Saving…">
          {granted ? "Save permissions" : `Allow on ${a.name}`}
        </Submit>
      </Form>
      {granted && (
        <Dialog button="Remove permission" className="btn btn-danger btn-sm" title={`Stop Overvoid on ${a.name}?`}>
          <p>Queued work for this account stops at once. The account stays connected, and you can allow it again later. Posts that are already public stay public.</p>
          <Form action={grantAction} guard={false} label={`Remove permission for ${a.name}`}>
            <input type="hidden" name="accountId" value={a.id} />
            <input type="hidden" name="returnTo" value={returnTo} />
            <Submit className="btn btn-danger" name="op" value="revoke" busy="Removing…">
              Remove permission
            </Submit>
          </Form>
        </Dialog>
      )}
    </>
  );
}

export function ContactImport({ a, i }: { a: AccountView; i: Integration }) {
  return (
    <Fold summary="Import contacts">
      <Form action={importContactsAction} label={`Import contacts for ${a.name}`}>
        <input type="hidden" name="accountId" value={a.id} />
        <input type="hidden" name="returnTo" value={`/accounts/${i.id}`} />
        <div className="field">
          <label className="label" htmlFor={`list-${a.id}`}>
            List to add them to
          </label>
          <input id={`list-${a.id}`} name="listRef" placeholder="campaign:abc" required />
          <span className="hint">The list as the provider names it, for example campaign:abc.</span>
        </div>
        <div className="field">
          <label className="label" htmlFor={`contacts-${a.id}`}>
            Contacts
          </label>
          <textarea id={`contacts-${a.id}`} name="contacts" rows={4} placeholder={"one per line: email, name"} required />
        </div>
        <div className="field">
          <label className="label" htmlFor={`consent-${a.id}`}>
            How they agreed to receive email
          </label>
          <input id={`consent-${a.id}`} name="consent" placeholder="Signed up at the March webinar" required />
        </div>
        <p className="hint">Only new addresses that have not opted out are sent. An import that would move you to a more expensive plan is blocked and reported.</p>
        <Submit>Import contacts</Submit>
      </Form>
    </Fold>
  );
}

/** One sign-in or key: how it is, when it was last used, and what can be done about it. */
export function ConnectionRow({ k, i, may, owner, now, zone }: { k: IntegrationView["connections"][number]; i: Integration; may: boolean; owner: boolean; now: Date; zone: string }) {
  const bad = k.status !== "connected";
  const others = INTEGRATIONS.filter((x) => x.id !== i.id && x.signIn === k.provider && x.products?.some((p) => k.products.includes(p))).map((x) => x.title);
  return (
    <li className="stack-sm">
      <div className="row row-between">
        <span className="row">
          <Icon name={k.authKind === "oauth2" ? "user" : "key"} size={18} />
          <span className="strong">{k.authKind === "oauth2" ? `${SIGN_INS[k.provider as SignInId]?.title.replace(/ \(.*/, "") ?? k.provider} sign-in` : (i.keyLabels?.secret ?? "Key")}</span>
          <span className="muted">for {who(k.identity)}</span>
        </span>
        <Badge tone={bad ? "bad" : "good"}>{bad ? "Needs reconnecting" : "Connected"}</Badge>
      </div>
      <p className="small muted">
        {k.lastCheckedAt ? (
          <>
            Last checked <At iso={k.lastCheckedAt} now={now} zone={zone} />.
          </>
        ) : (
          "Not checked yet."
        )}
        {k.expiresAt && k.authKind === "oauth2" && !bad && " It renews itself while it is in use."}
        {others.length > 0 && ` It also serves ${others.join(", ")}.`}
      </p>
      {k.lastError && <p className="notice notice-bad">{k.lastError}</p>}
      {may && (
        <div className="row">
          {bad && k.authKind === "oauth2" && (
            <a className="btn btn-primary btn-sm" href={`/api/connect/${k.provider}/start?${new URLSearchParams({ identity: k.identity, products: k.products.join(","), from: i.id })}`}>
              Reconnect
            </a>
          )}
          {!bad && k.authKind === "oauth2" && (
            <Form action={rediscoverAction} className="" guard={false} label="Look for accounts again">
              <input type="hidden" name="connectionId" value={k.id} />
              <input type="hidden" name="returnTo" value={`/accounts/${i.id}`} />
              <Submit className="btn btn-sm" busy="Looking…">
                Look for accounts again
              </Submit>
            </Form>
          )}
          <Dialog button="Disconnect" className="btn btn-danger btn-sm" title={`Disconnect ${i.title}?`} label={`Disconnect ${i.title} for ${who(k.identity)}`}>
            <p>
              The stored {k.authKind === "oauth2" ? "sign-in" : "key"} is deleted and everything that depends on it stops. You can connect again later.
              {others.length > 0 && ` ${others.join(", ")} use the same sign-in and stop too.`}
            </p>
            <Form action={disconnectAction} guard={false} label={`Disconnect ${i.title}`}>
              <input type="hidden" name="connectionId" value={k.id} />
              <input type="hidden" name="returnTo" value={`/accounts/${i.id}`} />
              <Submit className="btn btn-danger" busy="Disconnecting…">
                Disconnect
              </Submit>
            </Form>
          </Dialog>
        </div>
      )}
      {!owner && k.identity === "chris_personal" && <p className="small muted">Only Chris can change his own accounts.</p>}
    </li>
  );
}

export function CheckNow({ i, className = "btn btn-sm" }: { i: Integration; className?: string }) {
  return (
    <Form action={recheckAction} className="" guard={false} label={`Check ${i.title}`}>
      <input type="hidden" name="integration" value={i.id} />
      <input type="hidden" name="returnTo" value={`/accounts/${i.id === "gateway" ? "ai" : i.id}`} />
      <Submit className={className} busy="Checking…">
        {i.id === "alerts" ? "Send a test alert" : "Check now"}
      </Submit>
    </Form>
  );
}

