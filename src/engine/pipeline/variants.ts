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
 * (bounded rollout), and never for more than the share left after exploration (`explore`, the recorded
 * experiment.share, OD-20): a lesson lasts until evidence changes it (D-047), so the arms it set aside keep receiving
 * a bounded share of new work, and their verified results can confirm the lesson, withdraw it or reverse it.
 * - A lesson still in its bounded rollout (share below 1) is applied at random to its share; the rest of the work picks
 *   an arm at random, as it did before the lesson, so a later regression shows against the arms not chosen. Sending the
 *   rest to those arms alone would use the better arm less than before anything was learned (D-065).
 * - A lesson in full force (share 1) is applied to all new work but the exploration share, interleaved by count
 *   (`counts`: its applications and explorations inside the results window learning compares): the first work after
 *   it applies it, and every later item that would put explorations below the recorded share tests an arm it set
 *   aside, until the explorations that count reach `sample`, what one re-evaluation needs (learning.min_sample per
 *   arm, D-048). Those that count (`counted`) produced a usable result on the lesson's metric or can still produce one
 *   (D-050, exploration.ts): work that ended without one does not, so exploration continues until enough usable
 *   evidence exists, and work still on its way counts, so it is not overproduced. Exploration beyond that buys nothing
 *   the next review can use and costs work on an arm the evidence placed lower; it resumes as explorations age out of
 *   the window, so every review keeps fresh results on the arms set aside. The share is judged on every exploration
 *   made (`explored`), so failed work never raises exploration above it. With no sample recorded the share alone
 *   bounds it.
 * Where no lesson holds, an arm is picked at random. Returns the lessons applied and those explored against.
 */
export function chooseVariant(
  channel: ChannelId,
  form: string,
  lessons: LessonRef[],
  random: () => number,
  explore: number | null = null,
  counts: ReadonlyMap<string, { applied: number; explored: number; counted?: number }> = new Map(),
  sample: number | null = null,
): { variant: Record<string, string | boolean>; applied: string[]; explored: string[] } {
  const variant: Record<string, string | boolean> = {};
  const applied: string[] = [];
  const explored: string[] = [];
  const share = explore !== null && explore > 0 && explore < 1 ? explore : 0;
  for (const [dim, def] of Object.entries(DIMENSIONS)) {
    if (!def.applies(channel, form)) continue;
    const lesson = lessons.find((l) => l.dimension === dim && l.prefer && def.arms.some((a) => JSON.stringify(a) === JSON.stringify(l.prefer.arm)));
    // People reach the site through a link, so a post goes without one only for the recorded exploration share until the
    // account's own results say otherwise (D-110): enough to learn from, and no longer half of all posts.
    if (!lesson && dim === "link" && share > 0) {
      variant[dim] = random() < 1 - share;
      continue;
    }
    if (!lesson) {
      variant[dim] = def.arms[Math.floor(random() * def.arms.length) % def.arms.length]!;
      continue;
    }
    const rollout = Number(lesson.baseline?.rolloutShare ?? 1);
    const apply =
      rollout < 1
        ? random() < Math.min(rollout, 1 - share)
        : (() => {
            const n = counts.get(lesson.id) ?? { applied: 0, explored: 0 };
            const enough = sample !== null && sample > 0 && (n.counted ?? n.explored) >= sample;
            return !(share > 0 && !enough && n.explored + 1 <= share * (n.applied + n.explored + 1));
          })();
    if (apply) {
      variant[dim] = lesson.prefer.arm;
      applied.push(lesson.id);
      continue;
    }
    const preferred = (a: string | boolean) => JSON.stringify(a) === JSON.stringify(lesson.prefer.arm);
    const open = rollout < 1 ? def.arms : def.arms.filter((a) => !preferred(a));
    const arm = open[Math.floor(random() * open.length) % open.length]!;
    variant[dim] = arm;
    if (!preferred(arm)) explored.push(lesson.id);
  }
  return { variant, applied, explored };
}
