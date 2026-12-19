/**
 * The seller rule at serve time (OD-10: "final destinations, including redirects"). A link Overvoid serves (a page's
 * call to action, a redirect on its marketing host, a short link) is checked when a visitor follows it, against the
 * target itself and against what the directory's last render recorded for that destination: its class, its final
 * URL and every redirect hop. A destination that has since begun to redirect to seller sign-up is therefore never
 * followed, although the published link is unchanged (changing it is a review-B change, prepared and held).
 */
import type pg from "pg";
import { checkDestination, isRecruitmentUrl, type DestinationClass } from "./seller-rule";

/** The URL without its query and fragment, and without a trailing slash (tracking parameters differ per campaign). */
function base(u: string): string | null {
  try {
    const x = new URL(u);
    return `${x.origin}${x.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
}

export async function recruitsAtServe(c: pg.PoolClient, href: string): Promise<boolean> {
  if (isRecruitmentUrl(href)) return true;
  const b = base(href);
  if (!b) return false;
  const rows = (await c.query(`select url, destination_class, final_url, redirect_chain from ov.destinations where url = $1 or url = $2 or url like $3`, [href, b, `${b}?%`])).rows;
  return rows
    .filter((d) => base(String(d.url)) === b)
    .some((d) => checkDestination({ requestedUrl: String(d.url), redirectChain: d.redirect_chain ?? [], finalUrl: String(d.final_url ?? d.url), title: "", mainOffer: "", primaryCtas: [], navLinks: [], directoryClass: d.destination_class as DestinationClass }).length > 0);
}
