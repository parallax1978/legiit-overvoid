import { notFound } from "next/navigation";
import { context, read } from "../../../_lib/data";
import { personAction } from "../../../actions";
import { people } from "../../../../web/dashboard/read";
import { Form, Submit } from "../../../_ui/client";
import { Badge, Card, PageHead } from "../../../_ui/kit";

export const metadata = { title: "People" };

const ROLES: Array<[string, string, string]> = [
  ["reviewer", "Reviewer", "Approves replies and changes to published content"],
  ["instruction_editor", "Instruction editor", "Sets direction, instructions, facts and lists"],
  ["purchase_approver", "Purchase approver", "Approves ads and purchases, after the second sign-in step"],
  ["operator", "Operator", "Connects accounts, gives permissions, pauses and resumes"],
  ["viewer", "Viewer", "Sees everything here and changes nothing"],
];

function Roles({ has = [] }: { has?: string[] }) {
  return (
    <fieldset>
      <legend>What they may do</legend>
      <div className="checks">
        {ROLES.map(([id, label, what]) => (
          <label key={id} className="check">
            <input type="checkbox" name="role" value={id} defaultChecked={has.includes(id)} />{" "}
            <span>
              {label}
              <br />
              <span className="small muted">{what}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export default async function People() {
  const { s } = await context();
  if (!s.isOwner) notFound();
  const list = await read((c) => people(c));
  return (
    <>
      <PageHead title="People">Only you see this screen. Nobody can sign in without an invitation.</PageHead>
      {list.map((p) => (
        <Card key={p.id} title={p.name} action={<Badge tone={p.isOwner ? "brand" : p.active ? "good" : "idle"}>{p.isOwner ? "Owner" : p.active ? "Active" : "Deactivated"}</Badge>}>
          <p className="muted break">
            {p.email} · {p.mfaEnrolled ? "second sign-in step set up" : "second sign-in step not set up yet"}
          </p>
          {p.isOwner ? (
            <p className="small muted">The owner holds every role. Only the owner decides speaking pitches, reviews, priorities, people and application keys.</p>
          ) : (
            <Form action={personAction} label={`Roles for ${p.name}`}>
              <input type="hidden" name="userId" value={p.id} />
              <Roles has={p.roles} />
              <div className="row">
                <Submit name="op" value="roles">
                  Save roles
                </Submit>
                <Submit className={p.active ? "btn btn-danger" : "btn"} name="op" value={p.active ? "deactivate" : "activate"}>
                  {p.active ? "Deactivate" : "Reactivate"}
                </Submit>
              </div>
            </Form>
          )}
        </Card>
      ))}
      <Card title="Invite someone" id="invite">
        <Form action={personAction} label="Invite someone">
          <input type="hidden" name="op" value="invite" />
          <div className="form-row">
            <label className="field">
              <span className="label">Email</span>
              <input name="email" type="email" required />
            </label>
            <label className="field">
              <span className="label">Name</span>
              <input name="name" required />
            </label>
          </div>
          <Roles />
          <Submit>Invite</Submit>
          <p className="hint">Nothing is emailed. Tell them to open this address and ask for a sign-in link.</p>
        </Form>
      </Card>
    </>
  );
}
