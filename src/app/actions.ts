"use server";
/**
 * Dashboard form actions. Each one resolves the signed-in person, calls the checked service function and returns to
 * the page with a short notice. A purchase approval without the second sign-in step goes to that step first.
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { currentSession } from "../web/current";
import { runtime } from "../runtime/wiring";
import { AuthRequired, Forbidden, StepUpRequired } from "../web/session";
import * as w from "../web/dashboard/write";
import { connectContext } from "../connections/routes";
import { ConnectNotConfigured } from "../connections/config";
import { BindRefused, ConnectInputError, StateRejected, bindCandidate, disconnect, rediscover, storeApiKey, storeAppKey } from "../connections/service";
import { API_KEY_PROVIDERS, APP_KEYS } from "../connections/catalog";
import { parseExclusionLines } from "../core/policy/exclusions";
import { parseAudienceLines } from "../core/email-audience";
import { parsePanelModelLines } from "../core/setup-settings";
import { brandKitFrom } from "../media/brand";

type Done = { notice: string; anchor?: string };
const label = (k: string) => ({ review_a: "review A", review_b: "review B", rule_c: "Chris (rule C)", purchase: "a purchase approval" })[k] ?? k;

function back(path: string, q: Record<string, string>, anchor?: string): never {
  const qs = new URLSearchParams(q).toString();
  redirect(`${path}${qs ? `?${qs}` : ""}${anchor ? `#${anchor}` : ""}`);
}

async function run(form: FormData, fn: (ctx: { db: Awaited<ReturnType<typeof runtime>>["db"]; now: Date; s: Awaited<ReturnType<typeof currentSession>> }) => Promise<Done>): Promise<never> {
  const path = safePath(String(form.get("returnTo") ?? "/"));
  let done: Done;
  try {
    const deps = await runtime();
    done = await fn({ db: deps.db, now: deps.clock.now(), s: await currentSession() });
  } catch (e) {
    if (e instanceof AuthRequired) redirect("/sign-in");
    if (e instanceof StepUpRequired) redirect(`/auth/mfa?next=${encodeURIComponent(path)}`);
    if (e instanceof Forbidden || e instanceof w.InvalidInput) back(path, { error: e.message });
    if (e instanceof ConnectInputError || e instanceof BindRefused || e instanceof StateRejected || e instanceof ConnectNotConfigured) back(path, { error: e.message }, "connections");
    throw e;
  }
  revalidatePath("/");
  back(path, { notice: done.notice }, done.anchor);
}

function safePath(p: string): string {
  return p.startsWith("/") && !p.startsWith("//") ? p.split("#")[0]!.split("?")[0]! : "/";
}

const str = (f: FormData, k: string) => {
  const v = f.get(k);
  return typeof v === "string" ? v.trim() : "";
};
const list = (f: FormData, k: string) => f.getAll(k).filter((x): x is string => typeof x === "string" && x.length > 0);
const optInt = (f: FormData, k: string) => (str(f, k) ? Number(str(f, k)) : undefined);

export async function decideAction(form: FormData) {
  return run(form, async ({ db, now, s }) => {
    const verdict = str(form, "verdict");
    // Every form names the draft it showed for each entry ("<entry id>:<action id>"): a decision covers exactly it.
    const itemIds = list(form, "itemId");
    const shown = Object.fromEntries(list(form, "shown").map((x) => x.split(":") as [string, string]).filter((x) => x.length === 2));
    if (itemIds.some((id) => !shown[id])) throw new w.InvalidInput("the decision does not name the draft it was made on; reload the page and decide again");
    // A purchase form also names the full proposal it displayed ("<entry id>:<fingerprint>"); the server compares it.
    const purchase = Object.fromEntries(list(form, "purchase").map((x) => x.split(":") as [string, string]).filter((x) => x.length === 2));
    const r = await w.decide(db, s, { itemIds, verdict, kinds: list(form, "kind").length ? list(form, "kind") : undefined, note: str(form, "note") || undefined, shown, purchase }, now);
    const open = r.flatMap((x) => x.stillOpen);
    const what = verdict === "approve" ? "Approved" : "Rejected";
    return { notice: open.length ? `${what}. Still waiting for: ${[...new Set(open)].map(label).join(", ")}.` : `${what}.`, anchor: "decisions" };
  });
}

export async function reviewControlAction(form: FormData) {
  return run(form, async ({ db, s }) => {
    const control = str(form, "control");
    const on = str(form, "enabled") === "true";
    await w.setReviewControl(db, s, control, on);
    return { notice: `${control === "review_a" ? "Review A" : "Review B"} is now ${on ? "on" : "off"}.`, anchor: "controls" };
  });
}

export async function pauseAction(form: FormData) {
  return run(form, async ({ db, s }) => {
    const paused = str(form, "paused") === "true";
    await w.setPause(db, s, { scopeKind: str(form, "scopeKind"), scopeId: str(form, "scopeId") || "*", paused, reason: str(form, "reason") || undefined });
    // What a pause does is unchanged: it holds queued work and stops no ad already running on a platform (D-036).
    return { notice: paused ? "Paused. Approved ads already running are not stopped by a pause: Status lists any that can still spend, with how to stop each." : "Resumed.", anchor: "status" };
  });
}

export async function paidValuesAction(form: FormData) {
  return run(form, async ({ db, now, s }) => {
    const locations = str(form, "locations").split(/[\s,]+/).filter(Boolean).map((x) => x.toUpperCase());
    const amount = str(form, "amount");
    await w.setPaidValues(
      db,
      s,
      str(form, "proposalId"),
      {
        amountMinor: amount ? Math.round(Number(amount) * 100) : undefined,
        currency: str(form, "currency").toUpperCase() || undefined,
        locations: locations.length ? locations : undefined,
        runDays: optInt(form, "runDays"),
      },
      now,
    );
    return { notice: "Values recorded. The new version will appear in Decisions waiting for its purchase approval.", anchor: "decisions" };
  });
}

export async function revokePurchaseAction(form: FormData) {
  return run(form, async ({ db, now, s }) => {
    const r = await w.revokePurchase(db, s, str(form, "launchActionId"), str(form, "note") || undefined, now);
    return {
      notice: r.running
        ? "Approval revoked. The campaign is being paused at the platform and shows as pausing until the platform confirms it."
        : "Approval revoked. This launch will not be sent.",
      anchor: "costs",
    };
  });
}

export async function instructionAction(form: FormData) {
  return run(form, async ({ db, s }) => {
    const id = str(form, "id");
    if (id) {
      await w.setSharedInstructionActive(db, s, id, str(form, "active") === "true");
      return { notice: "Instruction updated.", anchor: "instructions" };
    }
    await w.addSharedInstruction(db, s, { scope: str(form, "scope") || "global", text: str(form, "text") });
    return { notice: "Instruction added.", anchor: "instructions" };
  });
}

export async function staffListAction(form: FormData) {
  return run(form, async ({ db, s }) => {
    const r = await w.setStaffList(db, s, str(form, "key"), str(form, "items"));
    return { notice: r.changed ? `${r.title} saved (${r.count}). Discovery uses it from the next pulse.` : `${r.title} is unchanged.`, anchor: "lists" };
  });
}

/** Setup settings: the outreach sender identity, the answer-panel models as "surface = model id" lines, or the brand kit. */
export async function setupSettingAction(form: FormData) {
  return run(form, async ({ db, now, s }) => {
    const key = str(form, "key");
    let value: unknown;
    if (key === "ai.panel.models") {
      const lines = parsePanelModelLines(typeof form.get("models") === "string" ? String(form.get("models")) : "");
      if (!lines.ok) throw new w.InvalidInput(`Answer-panel models: ${lines.errors.join(" ")}`);
      value = lines.value;
    } else if (key === "brand.kit.legiit") {
      const file = form.get("logo");
      const sent = file instanceof File && file.size > 0;
      if (sent && file.size > 750_000) throw new w.InvalidInput("Legiit brand kit: the logo file is larger than 750 KB; a smaller PNG or JPEG is enough");
      // Without a new file the recorded logo stays.
      const logo = sent ? Buffer.from(await file.arrayBuffer()) : await w.recordedLogo(db, s);
      try {
        value = brandKitFrom({ name: str(form, "name"), accent: str(form, "accent"), text: str(form, "text"), background: str(form, "background"), logo });
      } catch (e) {
        throw new w.InvalidInput(`Legiit brand kit: ${(e as Error).message}`);
      }
    } else {
      value = { name: str(form, "name"), postalAddress: str(form, "postalAddress") || null, replyAddress: str(form, "replyAddress") || null };
    }
    const r = await w.setSetupSetting(db, s, key, value, now);
    return { notice: r.changed ? `${r.title} saved. Work waiting on it picks it up from the next pulse.` : `${r.title} is unchanged.`, anchor: "setup" };
  });
}

/** A confirmed outage of a visits source (Results → Record a tracking outage). */
export async function visitOutageAction(form: FormData) {
  return run(form, async ({ db, now, s }) => {
    const r = await w.recordVisitSourceOutage(db, s, { source: str(form, "source"), site: str(form, "site") || null, from: str(form, "from"), to: str(form, "to"), reason: str(form, "reason") }, now);
    return { notice: r.queued ? `Outage recorded for ${r.site ?? "every site"} from ${r.from} to ${r.to}. The affected days are decided again at the next pulse.` : "That outage is already recorded.", anchor: "outages" };
  });
}

export async function directionAction(form: FormData) {
  return run(form, async ({ db, s }) => {
    const id = str(form, "id");
    if (id) {
      await w.setDirectionStatus(db, s, id, str(form, "status"));
      return { notice: "Direction updated.", anchor: "instructions" };
    }
    await w.addDirection(db, s, str(form, "text"));
    return { notice: "Direction recorded. The CMO reads it on its next planning run.", anchor: "instructions" };
  });
}

export async function factAction(form: FormData) {
  return run(form, async ({ db, now, s }) => {
    const common = { key: str(form, "key") || undefined, sourceUrl: str(form, "sourceUrl"), excerpt: str(form, "excerpt") };
    const input =
      str(form, "kind") === "event"
        ? { kind: "event", ...common, title: str(form, "title"), startsAt: str(form, "startsAt"), products: list(form, "product"), speakerChris: str(form, "speakerChris") === "true", audience: str(form, "audience") || undefined }
        : { kind: "claim", ...common, statement: str(form, "statement") };
    const r = await w.recordFactEntry(db, s, input, now);
    return { notice: `Recorded ${r.key} as unverified. Nothing uses it until its source page is read and shows the excerpt${input.kind === "event" ? " and the title" : ""}.`, anchor: "facts" };
  });
}

export async function prioritiesAction(form: FormData) {
  return run(form, async ({ db, now, s }) => {
    const n = (k: string) => Number(str(form, k));
    const classes = Object.fromEntries(list(form, "product").map((p) => [p, str(form, `class:${p}`)]));
    await w.setPriorities(
      db,
      s,
      {
        classes,
        override: { minEvidence: n("minEvidence"), minRelevance: n("minRelevance"), maxHoursToClose: n("maxHoursToClose"), maxPrimaryDelayCost: n("maxPrimaryDelayCost") },
        weights: { primary: n("w:primary"), distant_third: n("w:distant_third"), eligible: n("w:eligible"), low: n("w:low") },
        rationale: str(form, "rationale"),
      },
      now,
    );
    return { notice: "Priorities saved as a new version.", anchor: "controls" };
  });
}

export async function choiceAction(form: FormData) {
  return run(form, async ({ db, now, s }) => {
    const raw = str(form, "value");
    let value: unknown = raw;
    try {
      value = JSON.parse(raw);
    } catch {
      value = raw;
    }
    const src = str(form, "sourceUrl") ? [{ url: str(form, "sourceUrl"), title: str(form, "sourceTitle") || str(form, "sourceUrl"), readAt: str(form, "sourceReadAt"), applicability: str(form, "applicability") || str(form, "scope") }] : [];
    const kind = str(form, "sourceKind") === "research" ? "research" : "providerRequirements";
    const fp = str(form, "fpMetric") ? [{ metric: str(form, "fpMetric"), window: str(form, "fpWindow"), n: Number(str(form, "fpN") || 0), summary: str(form, "fpSummary") }] : [];
    const status = str(form, "status");
    const r = await w.setOperatingChoice(
      db,
      s,
      {
        key: str(form, "key"), scope: str(form, "scope"), value, unit: str(form, "unit"), status,
        basis: { providerRequirements: kind === "providerRequirements" ? src : [], research: kind === "research" ? src : [], firstParty: fp },
        method: str(form, "method"), changeTrigger: str(form, "changeTrigger"), rationale: str(form, "rationale"), uncertainty: str(form, "uncertainty"), applicability: str(form, "applicability"),
        trial: status === "trial" ? { startedAt: now.toISOString(), expiresAt: str(form, "trialExpiresAt"), bound: str(form, "trialBound") } : null,
      },
      now,
    );
    return { notice: r.written ? `Recorded version ${r.version}.` : "Unchanged: the value in force already says this.", anchor: "learning" };
  });
}

export async function personAction(form: FormData) {
  return run(form, async ({ db, s }) => {
    const id = str(form, "userId");
    const op = str(form, "op");
    if (op === "invite") {
      await w.invitePerson(db, s, { email: str(form, "email"), name: str(form, "name"), roles: list(form, "role") });
      return { notice: "Invitation recorded. They can sign in with that address.", anchor: "people" };
    }
    if (op === "roles") {
      await w.setPersonRoles(db, s, id, list(form, "role"));
      return { notice: "Roles updated.", anchor: "people" };
    }
    await w.setPersonActive(db, s, id, op === "activate");
    return { notice: op === "activate" ? "Reactivated." : "Deactivated.", anchor: "people" };
  });
}

export async function importContactsAction(form: FormData) {
  return run(form, async ({ db, now, s }) => {
    const contacts = str(form, "contacts")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#"))
      .map((l) => {
        const [email, ...rest] = l.split(",");
        return { email: (email ?? "").trim(), name: rest.join(",").trim() || null };
      });
    await w.requestContactsImport(db, s, { accountId: str(form, "accountId"), listRef: str(form, "listRef"), contacts, consent: str(form, "consent") }, now);
    return { notice: "Import requested. Only new, unsuppressed addresses are sent; an import that would cross the plan's contact tier is blocked and reported.", anchor: "connections" };
  });
}

export async function grantAction(form: FormData) {
  return run(form, async ({ db, now, s }) => {
    const accountId = str(form, "accountId");
    if (str(form, "op") === "revoke") {
      await w.revokeGrant(db, s, accountId, now);
      return { notice: "Grant revoked. Queued work for this account stops at once.", anchor: "connections" };
    }
    const operations = list(form, "operations").flatMap((x) => x.split(/[\s,]+/)).filter(Boolean);
    if (!operations.length) throw new w.InvalidInput("Tick at least one thing this account may do, or press Revoke to stop it.");
    const ex = parseExclusionLines(str(form, "exclusions"));
    if (ex.errors.length) throw new w.InvalidInput(`Exclusions not recorded: ${ex.errors.join("; ")}`);
    // Email accounts carry their audiences (lists, intents, first-party records); other accounts have no such field.
    const au = form.has("audiences") ? parseAudienceLines(str(form, "audiences")) : null;
    if (au?.errors.length) throw new w.InvalidInput(`Audiences not recorded: ${au.errors.join("; ")}`);
    await w.grantAccount(db, s, { accountId, operations, expiresAt: str(form, "expiresAt") ? new Date(str(form, "expiresAt")).toISOString() : undefined, exclusions: ex.list, ...(au ? { audiences: au.list } : {}) }, now);
    return { notice: "Grant recorded. Eligible work starts once each operation's checks pass.", anchor: "connections" };
  });
}

export async function releaseJobClassAction(form: FormData) {
  return run(form, async ({ db, now, s }) => {
    await w.releaseJobClass(db, s, str(form, "jobClass"), now);
    return { notice: "Released. The job class runs again and is isolated again if its usage runs far outside its range.", anchor: "status" };
  });
}

export async function replayJobAction(form: FormData) {
  return run(form, async ({ db, now, s }) => {
    const r = await w.replayJob(db, s, str(form, "jobId"), now);
    return { notice: `Replayed: the ${r.jobClass} job runs at the next pulse and is checked as it always is.`, anchor: "dead-letter" };
  });
}

// Connections. The value of a key is never echoed back; binding records the account for an identity and grants nothing.

export async function storeKeyAction(form: FormData) {
  return run(form, async ({ s }) => {
    const provider = str(form, "provider");
    if (APP_KEYS[provider]) {
      await storeAppKey(await connectContext(), s, { key: provider, secret: str(form, "secret") });
      return { notice: `Stored ${APP_KEYS[provider]?.title ?? provider}.`, anchor: "connections" };
    }
    await storeApiKey(await connectContext(), s, { provider, identity: str(form, "identity"), externalId: str(form, "externalId"), displayName: str(form, "displayName") || undefined, secret: str(form, "secret"), meta: { x_domain: str(form, "x_domain") } });
    return { notice: `Stored the ${API_KEY_PROVIDERS[provider]?.title ?? provider} key. Bind the account below to use it; binding grants nothing.`, anchor: "connections" };
  });
}

export async function bindAction(form: FormData) {
  return run(form, async ({ s }) => {
    const r = await bindCandidate(await connectContext(), s, { candidateId: str(form, "candidateId"), identity: str(form, "identity") });
    return { notice: `Bound ${r.accountId}. Tick what it may do below and press Grant; until then nothing runs on it.`, anchor: `account-${r.accountId}` };
  });
}

export async function rediscoverAction(form: FormData) {
  return run(form, async ({ s }) => {
    const r = await rediscover(await connectContext(), s, str(form, "connectionId"));
    return { notice: `Looked again: ${r.candidates} account${r.candidates === 1 ? "" : "s"} found.${r.notes.length ? ` ${r.notes.join(" ")}` : ""}`, anchor: "connections" };
  });
}

export async function disconnectAction(form: FormData) {
  return run(form, async ({ s }) => {
    const r = await disconnect(await connectContext(), s, { connectionId: str(form, "connectionId") });
    return { notice: `Disconnected. ${r.accounts} bound account${r.accounts === 1 ? "" : "s"} now need${r.accounts === 1 ? "s" : ""} a reconnection; nothing else changed.`, anchor: "connections" };
  });
}

