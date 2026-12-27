/**
 * The forms a campaign's piece can take (D-074): what Overvoid writes in full, where it would be published and the
 * operation that carries it there. The campaign planner chooses among these with a reason for each choice; selection
 * plans each piece on exactly the operation named here, and where no account may publish it yet, writes it as a
 * private preview in that same form (never as a post on some other network).
 *
 * Left out on purpose: forms that need material a campaign plan does not hold (a recipient list for a first email, a
 * rendered video, an image), and networks the owner has not asked for (Bluesky, and Meta's Facebook, Instagram and
 * Threads). Work for those is proposed to people as an assignment instead.
 */
import type { ActionKind, ChannelId } from "../core/types";

export interface CampaignForm {
  form: string;
  channel: ChannelId;
  /** The write operation that publishes or sends this form on this channel. */
  operation: string;
  kind: ActionKind;
  /** Plain name shown to the planner and to people. */
  name: string;
  /** What the form is good for, in one line, so the choice is reasoned and not habitual. */
  use: string;
  metrics: string[];
}

export const CAMPAIGN_FORMS: readonly CampaignForm[] = [
  { form: "article", channel: "legiit_blog", operation: "blog.posts.create", kind: "original", name: "Article on the Legiit blog", use: "answers a question people search for, at length, and keeps working after it is published", metrics: ["qualified_visits", "clicks"] },
  { form: "landing_page", channel: "overvoid_site", operation: "site.pages.publish", kind: "original", name: "Landing or comparison page", use: "one offer or one comparison for a reader who is close to deciding", metrics: ["qualified_visits", "clicks"] },
  { form: "newsletter", channel: "email", operation: "getresponse.newsletters.send", kind: "newsletter", name: "Email to Legiit's existing list", use: "reaches people who already know Legiit: brings customers back and introduces a product they have not tried", metrics: ["clicks", "qualified_visits", "complaints", "unsubscribes"] },
  { form: "post", channel: "linkedin", operation: "linkedin.org.posts.create", kind: "original", name: "Post on LinkedIn", use: "a short idea for business owners and marketers where they already read", metrics: ["engagements", "qualified_visits"] },
  { form: "post", channel: "x", operation: "x.posts.create", kind: "original", name: "Post on X", use: "a short, timely line for marketers and SEO people; weak for anything that needs explaining", metrics: ["engagements", "qualified_visits"] },
  { form: "topic", channel: "forum", operation: "discourse.topics.create", kind: "original", name: "Topic on the Legiit forum", use: "a discussion with existing customers, for questions they can answer from experience", metrics: ["post_still_up", "replies"] },
];

export const campaignForm = (form: unknown, channel: unknown): CampaignForm | undefined => CAMPAIGN_FORMS.find((f) => f.form === form && f.channel === channel);

/** A campaign piece is an opportunity the campaign planner created: it names its campaign, its own key and its form. */
export function isCampaignPiece(meta: Record<string, unknown> | null | undefined): boolean {
  return !!meta && meta.campaignAsset === true && typeof meta.campaignId === "string" && typeof meta.form === "string";
}
