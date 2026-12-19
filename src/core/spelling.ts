/**
 * British-English spelling for en-GB, en-AU, en-NZ and en-IE work (plan section 12, family 21: a UK buyer trial uses
 * British spelling). The localiser role adapts the text; this check in code confirms the adaptation on the words
 * where American and British spelling reliably differ, so copy for those audiences is never sent with American forms.
 * Each pair is a whole-word stem; words that are spelt the same (size, prize, seize, program in computing, the verb
 * license) are not listed, and URLs are not read.
 */
export const BRITISH_LOCALES = /^en-(GB|AU|NZ|IE)$/i;

const PAIRS: Array<[string, string]> = [
  ["optimiz", "optimis"], ["organiz", "organis"], ["prioritiz", "prioritis"], ["analyz", "analys"], ["customiz", "customis"],
  ["maximiz", "maximis"], ["minimiz", "minimis"], ["realiz", "realis"], ["recogniz", "recognis"], ["specializ", "specialis"],
  ["standardiz", "standardis"], ["summariz", "summaris"], ["utiliz", "utilis"], ["personaliz", "personalis"], ["monetiz", "monetis"],
  ["color", "colour"], ["favor", "favour"], ["behavior", "behaviour"], ["center", "centre"], ["theater", "theatre"],
  ["catalog", "catalogue"], ["defense", "defence"], ["traveled", "travelled"], ["traveling", "travelling"], ["canceled", "cancelled"],
  ["canceling", "cancelling"], ["modeling", "modelling"], ["labeled", "labelled"], ["labeling", "labelling"], ["fulfill", "fulfil"],
];
const STEM = new RegExp(`\\b(${PAIRS.map(([us]) => us).join("|")})([a-z]*)\\b`, "gi");
const URL = /\bhttps?:\/\/[^\s)]+/gi;
// Words that start with a listed stem but are the same in British English.
const SAME = new Set(["catalogue", "catalogues", "fulfilled", "fulfilling"]);

/** American forms found in the text (lower case, once each), URLs excluded. */
export function americanSpellings(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.replace(URL, " ").matchAll(STEM)) {
    const word = m[0].toLowerCase();
    if (SAME.has(word)) continue;
    out.add(word);
  }
  return [...out];
}

/** The British form of an American word found by americanSpellings. */
export function britishForm(word: string): string {
  const w = word.toLowerCase();
  for (const [us, uk] of PAIRS) if (w.startsWith(us)) return uk + w.slice(us.length);
  return w;
}
