/** Internal names and recorded reasons in the words a person uses. The record itself stays readable under details. */
import { CHANNEL_NAMES } from "../../web/dashboard/read";

export const PRODUCT: Record<string, string> = { marketplace: "Marketplace", command_center: "Command Center", legiit_leads: "Legiit Leads", courses: "Courses", seller_plus: "Seller Plus", seller_ads: "Seller advertising", seller_advertising: "Seller advertising", other: "Other Legiit products" };
export const words = (s: string) => s.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
/** Words quoted from a page, without the page code that can follow them. Empty when the quote is only code. */
export function plainQuote(q: string | null | undefined): string {
  const t = (q ?? "").replace(/\s+/g, " ").trim();
  const code = t.search(/<\/?[a-z!]|"?\b\w+"\s*:\s*(?:["\d[{]|true|false|null)|[[{]\s*["[{]/i);
  if (code < 0) return t;
  const said = t.slice(0, code).replace(/[\s"'({[,;:|0-9]+$/, "");
  return said.length >= 20 ? `${said}${/[.!?]$/.test(said) ? "" : "…"}` : "";
}
export const product = (p: string) => PRODUCT[p] ?? words(p);
export const products = (ps: readonly string[]) => (ps.length ? ps.map(product).join(", ") : "No single product");
const MORE: Record<string, string> = { email: "Email", outreach: "Outreach email", forum: "Legiit forum", discourse: "Legiit forum", reddit: "Reddit", discord: "Discord", site: "Marketing page", marketing_site: "Marketing page", google_ads: "Google Ads", meta_ads: "Meta Ads", legiit_blog: "Legiit blog", blog: "Legiit blog", push: "Push message", onsite: "On-site message" };
export const channel = (c: string | null | undefined) => (c ? (MORE[c] ?? CHANNEL_NAMES[c] ?? words(c)) : "No channel yet");
const NOUN: Record<string, string> = { x: "X post", linkedin: "LinkedIn post", facebook: "Facebook post", threads: "Threads post", bluesky: "Bluesky post", instagram: "Instagram post", tiktok: "TikTok video", youtube: "YouTube video", pinterest: "Pin", email: "Email", outreach: "Outreach email", forum: "Forum topic", discourse: "Forum topic", legiit_blog: "Blog article", blog: "Blog article", site: "Marketing page", marketing_site: "Marketing page" };
export const piece = (c: string | null | undefined) => (c ? (NOUN[c] ?? channel(c)) : "Draft");

export const FRESHNESS: Record<string, { label: string; tone: "brand" | "idle"; means: string }> = {
  current: { label: "Buyer request", tone: "brand", means: "A request that is still open." },
  older: { label: "Older topic", tone: "idle", means: "An older discussion, used as a lasting topic and not as a current request." },
  older_open: { label: "Older topic", tone: "idle", means: "An older discussion, used as a lasting topic and not as a current request." },
  undated: { label: "Undated topic", tone: "idle", means: "The page gives no date, so it is used as a lasting topic and not as a current request." },
  closed: { label: "Closed discussion", tone: "idle", means: "The writer says the need is met, so it is used as a lasting topic and not as a current request." },
};
export const OPPORTUNITY_STATE: Record<string, string> = { detected: "New", scored: "Being considered", selected: "Chosen", acted: "Acted on", declined: "Turned down", expired: "Window closed", retired: "Set aside" };
export const WORK_STATE: Record<string, { label: string; tone: "good" | "warn" | "bad" | "idle" | "brand" }> = {
  queued: { label: "Waiting to be written", tone: "idle" }, producing: { label: "Being written", tone: "brand" }, checking: { label: "Being checked", tone: "brand" }, repairing: { label: "Being corrected", tone: "warn" }, eligible: { label: "Ready", tone: "good" }, scheduled: { label: "Scheduled", tone: "brand" },
  measuring: { label: "Sent, collecting results", tone: "good" }, learning: { label: "Sent, learning from results", tone: "good" }, closed: { label: "Finished", tone: "idle" }, preview: { label: "Private preview", tone: "idle" }, blocked: { label: "Stopped by the checks", tone: "warn" }, retired: { label: "Set aside", tone: "idle" }, expired: { label: "Window closed", tone: "idle" },
};
export const ACTION_STATE: Record<string, { label: string; tone: "good" | "warn" | "bad" | "idle" | "brand" }> = {
  eligible: { label: "Ready to send", tone: "brand" }, scheduled: { label: "Scheduled", tone: "brand" }, deferred: { label: "Waiting", tone: "idle" }, pending_review: { label: "Waiting for approval", tone: "warn" }, dispatching: { label: "Being sent", tone: "brand" }, submitted: { label: "Sent, not confirmed yet", tone: "warn" }, uncertain: { label: "Outcome unknown, being checked", tone: "warn" },
  verified: { label: "Delivered and confirmed", tone: "good" }, delivered_not_public: { label: "Delivered, not public", tone: "good" }, failed: { label: "Failed", tone: "bad" }, unverified: { label: "Could not be confirmed", tone: "warn" }, declined: { label: "Rejected", tone: "idle" }, expired: { label: "Expired", tone: "idle" }, retired: { label: "Set aside", tone: "idle" }, voided: { label: "Withdrawn", tone: "idle" },
};
export const ACTION_KIND: Record<string, string> = { original: "New post", newsletter: "Newsletter", return_campaign: "Return campaign", cold_outreach: "First email", follow_up: "Follow-up", reply: "Reply", requested_item: "Requested item", modify_published: "Change to published content", paid_launch: "Ad launch", paid_pause: "Ad pause", paid_reduce: "Ad reduction", contacts_import: "Contact import" };
export const REVIEW: Record<string, string> = { review_a: "Review replies", review_b: "Review changes to published content", review_o: "Approve before publishing", rule_c: "Your approval of a speaking pitch", purchase: "Approval of the exact spend" };

/** Why an opportunity has not moved, in plain words; null when there is nothing useful to add. */
export function reasonFor(reason: string | null, state: string): string | null {
  const r = reason ?? "";
  if (!r) return state === "detected" ? "It has just been found and is waiting to be scored." : null;
  // What selection records when nothing can carry a piece. The Overview's "Blocked and why" names the exact permission
  // or page each piece waits for (src/web/dashboard/blockers.ts); this is the same thing in one sentence.
  if (/no granted channel or verified destination/.test(r))
    return "No account has been given permission to publish or send this kind of piece yet, or the Legiit page it would link to has not passed its check. Nothing is sent. The Overview shows what is missing and who can provide it.";
  if (/no granted channel/.test(r)) return "No account has been given permission to publish or send this kind of piece yet, so nothing is sent.";
  if (/waiting for a healthy destination for /.test(r)) return `It waits for a Legiit page for ${products(r.replace(/^.*waiting for a healthy destination for /, "").split(/,\s*/))} that passes Overvoid's check as a visitor sees it. Overvoid checks again by itself.`;
  if (/waiting for a read of the live page/.test(r)) return "It would change a published article on the Legiit blog. The blog has no publishing interface yet, so Overvoid cannot read the article's current version. Legiit's developers have to build it: see Team tasks.";
  if (r.startsWith("kept as evidence")) {
    const where = /request on (\S+?),/.exec(r)?.[1];
    return `Kept as evidence. It is one person's request${where ? ` on ${where}` : ""}, where Overvoid cannot answer, and Overvoid does not make a public post about one person's thread. The strategy reads it with the rest of the evidence.`;
  }
  if (r.startsWith("written as a private draft")) return "Written as a private draft. Its campaign is a proposal until a person approves it.";
  if (/no verified page to send readers to, or a form/.test(r)) return "Not written yet. Either no Legiit page that passed Overvoid's check exists to send readers to, or the piece is in a form Overvoid does not write itself.";
  if (r === "its campaign was declined") return "Its campaign was declined, so it was set aside.";
  if (r === "its campaign was closed") return "Its campaign was closed, so it was set aside.";
  if (/^its evidence did not stand[^:]*: ?/.test(r)) return `The source was read again and did not hold up: ${r.replace(/^its evidence did not stand[^:]*: ?/, "")}.`;
  if (r.startsWith("seller rule")) return "It would have recruited freelancers or sellers, which Overvoid never does.";
  if (r.startsWith("merged")) return "It was combined with another proposal for the same page.";
  if (r.startsWith("closed: the page")) return "The page was read again and needs no change.";
  if (r.startsWith("does not qualify")) return `It was too weak: ${[/evidence/.test(r) && "the evidence was thin", /relevance/.test(r) && "it was not close enough to what Legiit's buyers need", /placement/.test(r) && "there was nowhere suitable to place it"].filter(Boolean).join(", ")}.`;
  if (/source page is being|page is bei/.test(r)) return "Its source page is being read again before anything is written.";
  if (r.startsWith("runs later")) return "It runs later, because something more urgent went first.";
  if (/no recorded/.test(r)) return "Overvoid is still working out how often this account should post.";
  if (r.startsWith("not ready: ")) return `${r.slice(11).replace(/^./, (c) => c.toUpperCase())}.`;
  return `${r.replace(/^./, (c) => c.toUpperCase())}${/[.!?]$/.test(r) ? "" : "."}`;
}
export const host = (u: string | null | undefined): string => {
  try {
    return u ? new URL(u).hostname.replace(/^www\./, "") : "";
  } catch {
    return "";
  }
};
