/**
 * Variant dimensions the learning rules compare. A validated lesson picks its arm for new work (applied learning);
 * without one, exploration picks an arm. No dimension has a blanket preference (OD-21): link use, hook style and
 * the rest are decided per account from results.
 */
import type { ChannelId } from "../../core/types";

export const DIMENSIONS: Record<string, { arms: Array<string | boolean>; applies: (channel: ChannelId, form: string) => boolean }> = {
  link: { arms: [true, false], applies: (ch, form) => ["x", "linkedin", "facebook", "threads", "bluesky"].includes(ch) && form !== "reply" },
  hook: { arms: ["question", "statement"], applies: (ch) => ["x", "linkedin", "facebook", "instagram", "threads", "bluesky", "tiktok", "youtube", "email"].includes(ch) },
  // Creative experiments (family 11): the layout of a rendered image post. Template fatigue shows up as one layout
  // falling behind another on the account's own results, and the lesson moves new work to the better one. The quote
  // layout is not an arm: it presents its headline as a quotation, so it is used only for someone's actual words.
  layout: { arms: ["list", "checklist", "title", "stat"], applies: (ch, form) => (ch === "instagram" && form === "image_post") || (ch === "pinterest" && form === "pin") },
  // Whether a Facebook Page or Threads post carries a rendered image (both platforms take text-only posts too); the
  // account's own results decide, as for links.
  image: { arms: [true, false], applies: (ch, form) => (ch === "facebook" || ch === "threads") && form === "post" },
};

export interface LessonRef {
  id: string;
  dimension: string | null;
  prefer: any;
  baseline?: any;
}

/**
 * Choose the variant for new work. A validated lesson sets its arm for the share of new work its rollout allows
 * (bounded rollout); the rest explores. Returns the lessons actually applied, so learning can judge the change.
 */
export function chooseVariant(channel: ChannelId, form: string, lessons: LessonRef[], random: () => number): { variant: Record<string, string | boolean>; applied: string[] } {
  const variant: Record<string, string | boolean> = {};
  const applied: string[] = [];
  for (const [dim, def] of Object.entries(DIMENSIONS)) {
    if (!def.applies(channel, form)) continue;
    const lesson = lessons.find((l) => l.dimension === dim && l.prefer && def.arms.some((a) => JSON.stringify(a) === JSON.stringify(l.prefer.arm)));
    const share = lesson ? Number(lesson.baseline?.rolloutShare ?? 1) : 0;
    if (lesson && random() < share) {
      variant[dim] = lesson.prefer.arm;
      applied.push(lesson.id);
    } else {
      variant[dim] = def.arms[Math.floor(random() * def.arms.length) % def.arms.length]!;
    }
  }
  return { variant, applied };
}
