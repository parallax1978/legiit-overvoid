import type { Observed } from "../../../../web/dashboard/ai";
import { money } from "../../../_ui/format";
import { count } from "../../../_ui/kit";

/**
 * What a set of model calls was charged, in words. The amount is what the provider reported call by call: calls that
 * reported nothing are named beside it, and an amount nobody reported reads "not reported", never zero.
 */
export const amount = (o: Observed): string => (o.calls === 0 ? "no calls" : o.usd === null ? "not reported" : money(o.usd * 100));

/** A charge in US dollars as recorded on one run. */
export const usd = (n: number | null | undefined): string => (n === null || n === undefined ? "not reported" : money(n * 100));

/** The calls behind an amount: how many, and how many of them reported no charge. */
export const calls = (o: Observed): string => (o.calls === 0 ? "" : o.unreported === 0 ? count(o.calls, "call") : o.unreported === o.calls ? `${count(o.calls, "call")}, none with a reported cost` : `${count(o.calls, "call")}, ${o.unreported} with no reported cost`);

export function Charged({ o }: { o: Observed }) {
  if (o.calls === 0) return <span className="muted">No calls</span>;
  return (
    <>
      <span className="num strong">{o.usd === null ? "Not reported" : money(o.usd * 100)}</span>
      <span className="hint block">{calls(o)}</span>
    </>
  );
}

/** "a", "a and b", "a, b and c". */
export const list = (xs: string[]): string => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
