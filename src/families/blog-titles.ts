/**
 * Whether an older year in a blog title is out of date (family 04, D-057). A year can say that the article is current
 * ("The Ultimate Local SEO Strategy Guide for 2024"), and then it ages. Or it can say when something happened
 * ("Legiit Weekly Roundup 3/12/2021", "Legiit Black Friday Coupons for 2022"), and then it stays true. Of Legiit's 77
 * titles with a past year on 2026-12-22, 35 were the first kind and 42 the second.
 */
const MONTH = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
/** A date, or a month and its year: the title names a moment. */
const DATED = new RegExp(String.raw`\b\d{1,4}[/.-]\d{1,2}[/.-]\d{2,4}\b|\b${MONTH}\.?\s+(?:\d{1,2}(?:st|nd|rd|th)?,?\s+)?20\d\d\b`, "i");
/** What happened in that year: news, results, a sale, an event. */
const RECORD = /\b(?:updates?|round-?\s?ups?|recaps?|reports?|results|winners?|awards?|of the year|year in review|in review|state of|black friday|cyber monday|coupons?|deals?|promo\w*|giveaway|contest|summit|conference|day|webinar)\b/i;

/** The past year a title still presents as current, or null. */
export function staleYear(title: string, now: Date): number | null {
  const years = [...title.matchAll(/\b(20\d\d)\b/g)].map((m) => Number(m[1]));
  if (!years.length) return null;
  const latest = Math.max(...years);
  return latest < now.getUTCFullYear() && !DATED.test(title) && !RECORD.test(title) ? latest : null;
}
