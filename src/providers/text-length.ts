/**
 * How a provider counts the length of post text, so a limit is checked the way the provider enforces it.
 *
 * - `chars`: UTF-16 code units, the count used where a provider documents no other rule. It never counts less than
 *   code points or graphemes, so text it accepts is within a code-point or grapheme limit too.
 * - `x_weighted`: X's weighted length (https://docs.x.com/fundamentals/counting-characters and the twitter-text
 *   configuration it names, config/v3.json, read 2026-12-22): text is normalized to NFC; every URL counts 23
 *   characters whatever its length (it is wrapped by t.co); code points in U+0000–U+10FF, U+2000–U+200D,
 *   U+2010–U+201F and U+2032–U+2037 count 1 and every other code point 2 (CJK and emoji). X counts a whole emoji
 *   sequence as 2, where this counts 2 for each of its code points outside those ranges: it can only count more
 *   than X, never less. A bare domain (example.com/path) is counted at 23 or its own length, whichever is more,
 *   because X may or may not link it.
 */
export type LengthRule = "chars" | "x_weighted";

const X_URL_WEIGHT = 23;
const X_LIGHT: ReadonlyArray<readonly [number, number]> = [
  [0x0000, 0x10ff],
  [0x2000, 0x200d],
  [0x2010, 0x201f],
  [0x2032, 0x2037],
];
// A URL ends before trailing punctuation, which X counts as ordinary text.
const URL = /https?:\/\/[^\s<>"]*[^\s<>".,;:!?)\]'}]/gi;
const BARE = /\b(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}\b(?:\/[^\s<>"]*[^\s<>".,;:!?)\]'}])?/gi;

function xWeight(text: string): number {
  let n = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    n += X_LIGHT.some(([a, b]) => cp >= a && cp <= b) ? 1 : 2;
  }
  return n;
}

/** The weight of text with no full URL in it: bare domains at 23 or their length, everything else by code point. */
function xPlain(text: string): number {
  let n = 0;
  let last = 0;
  for (const m of text.matchAll(BARE)) {
    n += xWeight(text.slice(last, m.index)) + Math.max(X_URL_WEIGHT, m[0].length);
    last = m.index! + m[0].length;
  }
  return n + xWeight(text.slice(last));
}

export function textLength(text: string, rule: LengthRule = "chars"): number {
  if (rule === "chars") return text.length;
  const t = text.normalize("NFC");
  let n = 0;
  let last = 0;
  for (const m of t.matchAll(URL)) {
    n += xPlain(t.slice(last, m.index)) + X_URL_WEIGHT;
    last = m.index! + m[0].length;
  }
  return n + xPlain(t.slice(last));
}
