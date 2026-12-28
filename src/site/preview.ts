/**
 * What a reviewer sees for a change to Overvoid's own site (review B): the live state the approval binds to
 * (liveTarget.stateHash) and the exact state the change produces, both as page documents the same template renders
 * in a private preview. The proposed state is computed with the same code the adapter runs at dispatch, so the
 * preview and the change cannot differ. Nothing here is public: previews are served only inside the dashboard.
 */
import type pg from "pg";
import { applyChange, contentHash, pageFromRequest, redirectFromRequest, redirectStateHash, sellerRuleDefects, slugFor, stateHashOf, validatePage, type PageState, type RedirectState } from "./document";
import { pageStateByHash, redirectAt } from "./store";
import { cspFor, renderPage } from "./render";
import { all } from "../db/pool";

export type SitePreview =
  | { kind: "page"; slug: string; live: { state: PageState; stateHash: string } | null; proposed: { state: PageState; stateHash: string } | null; problems: string[] }
  | { kind: "redirect"; path: string; live: { state: RedirectState; stateHash: string } | null; proposed: { state: RedirectState; stateHash: string } | null; problems: string[] };

const OPS = new Set(["site.pages.publish", "site.pages.update", "site.redirects.set"]);

function checked(state: PageState): string[] {
  const docs = [state.control, ...(state.variant ? [state.variant.document] : [])];
  return docs.flatMap((d) => {
    const v = validatePage(d);
    return [...(v.ok ? [] : v.errors), ...sellerRuleDefects(d)];
  });
}

/** The preview for an action on the site channel; null for any other action. */
export async function sitePreview(c: pg.PoolClient, a: { channel: string; operation: string; payload: Record<string, any>; live_target: { assetId: string; url: string; stateHash: string } | null }): Promise<SitePreview | null> {
  if (a.channel !== "overvoid_site" || !OPS.has(a.operation)) return null;
  const p: Record<string, any> = { ...a.payload?.request, liveTarget: a.live_target ?? a.payload?.request?.liveTarget ?? null };
  if (a.operation === "site.redirects.set") {
    const proposed = redirectFromRequest(p);
    const path = proposed?.path ?? String(p.site?.redirect?.path ?? "");
    const problems: string[] = proposed ? sellerRuleDefects(null, proposed.target) : ["the request names no valid redirect path"];
    let live: { state: RedirectState; stateHash: string } | null = null;
    if (proposed) {
      const bound = a.live_target?.stateHash;
      const cur = await redirectAt(c, path);
      if (!bound || cur.state_hash === bound) live = { state: { path, target: cur.target, status: cur.target ? cur.status : null }, stateHash: cur.state_hash };
      else {
        const hist = await all<{ target: string | null; status: number | null }>(c, `select v.target, v.status from ov.site_redirect_versions v join ov.site_redirects r on r.id = v.redirect_id where r.path = $1 and v.state_hash = $2 order by v.seq desc limit 1`, [path, bound]);
        const empty = redirectStateHash({ path, target: null, status: null });
        if (hist[0]) live = { state: { path, target: hist[0].target, status: hist[0].target ? (hist[0].status as RedirectState["status"]) : null }, stateHash: bound };
        else if (bound === empty) live = { state: { path, target: null, status: null }, stateHash: empty };
        else problems.push("the live redirect this change was prepared against is no longer known");
      }
    }
    return { kind: "redirect", path, live, proposed: proposed ? { state: proposed, stateHash: redirectStateHash(proposed) } : null, problems };
  }
  if (a.operation === "site.pages.publish") {
    const doc = pageFromRequest(p);
    const state: PageState = { control: doc, variant: null };
    return { kind: "page", slug: slugFor(p), live: null, proposed: { state, stateHash: stateHashOf(state) }, problems: checked(state) };
  }
  const slug = slugFor(p);
  const bound = a.live_target?.stateHash ?? "";
  const live = bound ? await pageStateByHash(c, slug, bound) : null;
  if (!live) return { kind: "page", slug, live: null, proposed: null, problems: ["the live version this change was prepared against is no longer known"] };
  const next = applyChange(live, p);
  if (!next.ok) return { kind: "page", slug, live: { state: live, stateHash: bound }, proposed: null, problems: [next.error] };
  return { kind: "page", slug, live: { state: live, stateHash: bound }, proposed: { state: next.state, stateHash: stateHashOf(next.state) }, problems: checked(next.state) };
}

/**
 * One side of a page preview as HTML, rendered by the public template in its private mode (never indexed, served
 * only under PREVIEW_CSP inside the dashboard). `side` is the live state or the proposed one; `arm` the control or
 * the variant. Null when that side or arm does not exist.
 */
export const previewHtml = (site: unknown, side: "live" | "proposed", arm: "control" | "variant"): string | null => previewPage(site, side, arm)?.html ?? null;

/** The same, with the content policy it is served under. */
export function previewPage(site: unknown, side: "live" | "proposed", arm: "control" | "variant"): { html: string; csp: string } | null {
  const s = site as SitePreview | null | undefined;
  if (!s || s.kind !== "page") return null;
  const st = s[side];
  if (!st) return null;
  const doc = arm === "variant" ? st.state.variant?.document : st.state.control;
  if (!doc) return null;
  const share = st.state.variant ? (arm === "variant" ? st.state.variant.share : 1 - st.state.variant.share) : 1;
  const label = `${side === "live" ? "Live now" : "After approval"}${st.state.variant ? `, ${arm} (${Math.round(share * 1000) / 10}% of views)` : ""}`;
  return { html: renderPage(doc, { url: `/${s.slug}`, stateHash: st.stateHash, versionHash: contentHash(doc), mode: "preview", previewLabel: label }).html, csp: cspFor(doc, "preview") };
}
