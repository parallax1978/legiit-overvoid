/** The two answers to something Overvoid found (D-120). A change to a published page is the team's own, so it can only be dropped. */
import type { OpportunityRow } from "../../web/dashboard/overview";
import { opportunityAction } from "../teach-actions";
import { Form, Submit } from "./client";

export function OpportunityChoice({ o, may, returnTo }: { o: OpportunityRow; may: boolean; returnTo: string }) {
  const open = ["detected", "scored"].includes(o.state);
  if (!may || o.workId || !(open || o.state === "declined")) return null;
  const go = o.workKind !== "modify_published" && !o.asked;
  if (!go && !open) return null;
  return (
    <Form action={opportunityAction} guard={false} label={`Choose: ${o.title}`} className="row">
      <input type="hidden" name="id" value={o.id} />
      <input type="hidden" name="returnTo" value={returnTo} />
      {go && (
        <Submit name="choice" value="go" busy="Starting…">
          Go after it
        </Submit>
      )}
      {open && (
        <Submit name="choice" value="drop" className="btn" busy="Dropping…">
          Drop it
        </Submit>
      )}
    </Form>
  );
}
