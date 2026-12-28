/** Legiit's published blog pages with an open proposal to change them (families 04 to 06, D-057). */

export const isBlogPage = (url: string | null | undefined): boolean => !!url && /^https?:\/\/(?:www\.)?legiit\.com\/blog\//i.test(url);

/** Opportunities that propose a change to something published and have not been taken up yet. */
export const OPEN_CHANGE = `work_kind = 'modify_published' and state in ('detected', 'scored')`;
