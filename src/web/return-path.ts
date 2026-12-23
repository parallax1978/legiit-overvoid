/**
 * The screen a signed-out person asked for, kept through sign-in: a shared link or an old bookmark opens where it
 * points, not on Overview. Only addresses inside the dashboard are ever followed.
 */
export const RETURN_COOKIE = "ov_return";
/** The proxy writes the requested address here for the page that has to send the person to sign in. */
export const PATH_HEADER = "x-ov-path";

/** A path of this app a person can be sent to, or "/" for anything else. */
export function safeReturn(v: unknown): string {
  if (typeof v !== "string" || v.length > 500 || !/^\/(?![/\\])[\x21-\x5b\x5d-\x7e]*$/.test(v)) return "/";
  return /^\/(sign-in|auth|api|site|r|eve|_next)(\/|\?|#|$)/.test(v) ? "/" : v;
}

export const signInPath = (wanted: unknown): string => {
  const to = safeReturn(wanted);
  return to === "/" ? "/sign-in" : `/sign-in?next=${encodeURIComponent(to)}`;
};
