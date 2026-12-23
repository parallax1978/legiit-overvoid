import { can, context, read } from "../../../_lib/data";
import { directionAction } from "../../../actions";
import { instructions } from "../../../../web/dashboard/read";
import { Form, Submit } from "../../../_ui/client";
import { At, Badge, Card, Empty, PageHead } from "../../../_ui/kit";

export const metadata = { title: "Direction" };

const STATE: Record<string, { label: string; tone: "good" | "idle" }> = { active: { label: "In force", tone: "good" }, withdrawn: { label: "Withdrawn", tone: "idle" }, done: { label: "Done", tone: "idle" } };

export default async function Direction() {
  const { s, now, zone } = await context();
  const d = await read((c) => instructions(c));
  const edit = can(s, "instruction_editor");
  return (
    <>
      <PageHead title="Direction">Say what matters now. Overvoid reads it the next time it plans, and weighs it with your priorities.</PageHead>
      {edit && (
        <Card title="Give a direction" id="new-direction">
          <Form action={directionAction} label="Give a direction">
            <label className="field">
              <span className="label">What should it focus on?</span>
              <textarea name="text" rows={3} required placeholder="For example: focus on Command Center buyers in the UK this month." />
            </label>
            <Submit>Record direction</Submit>
          </Form>
        </Card>
      )}
      <Card title="Directions" id="directions" pad={false}>
        {d.directions.length === 0 ? (
          <Empty title="No directions yet">It follows your priorities and what real results show.</Empty>
        ) : (
          <ul className="divided">
            {d.directions.map((x) => {
              const st = STATE[x.status] ?? { label: x.status, tone: "idle" as const };
              return (
                <li key={x.id} className="stack-sm">
                  <div className="row row-between row-top">
                    <p className="grow">{x.text}</p>
                    <Badge tone={st.tone}>{st.label}</Badge>
                  </div>
                  <div className="row row-between">
                    <span className="small muted">
                      {x.by ?? "Unknown"}, <At iso={x.at} now={now} zone={zone} />
                    </span>
                    {edit && x.status === "active" && (
                      <Form action={directionAction} className="inline-form" label="Withdraw this direction" guard={false}>
                        <input type="hidden" name="id" value={x.id} />
                        <Submit className="btn btn-sm" name="status" value="withdrawn">
                          Withdraw
                        </Submit>
                      </Form>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </>
  );
}
