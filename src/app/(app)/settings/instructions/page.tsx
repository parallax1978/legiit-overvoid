import { can, context, read } from "../../../_lib/data";
import { channel } from "../../../_lib/words";
import { instructionAction } from "../../../actions";
import { FAMILIES } from "../../../../families/all";
import { instructions } from "../../../../web/dashboard/read";
import { familyName } from "../../../../web/dashboard/watching";
import { Form, Submit } from "../../../_ui/client";
import { At, Badge, Card, Empty, Fold, PageHead } from "../../../_ui/kit";

export const metadata = { title: "Instructions" };

const scopeLabel = (x: string) => (x === "global" ? "All work" : x === "editorial" ? "Writing preference you taught" : x.startsWith("family:") ? familyName(x.slice(7)) : x.startsWith("channel:") ? channel(x.slice(8)) : x);
const CHANNELS = ["x", "facebook", "instagram", "threads", "linkedin", "youtube", "tiktok", "pinterest", "forum", "bluesky", "reddit", "email", "outreach", "legiit_blog", "site"];

export default async function Instructions() {
  const { s, now, zone } = await context();
  const d = await read((c) => instructions(c));
  const edit = can(s, "instruction_editor");
  return (
    <>
      <PageHead title="Instructions">Standing rules for how work is done. They cannot change reviews, approvals, spending or the ban on recruiting sellers.</PageHead>
      {edit && (
        <Card title="Add an instruction" id="new-instruction">
          <Form action={instructionAction} label="Add an instruction">
            <div className="field">
              <label className="label" htmlFor="ins-scope">
                Applies to
              </label>
              <select id="ins-scope" name="scope" defaultValue="global">
                <option value="global">All work</option>
                <optgroup label="One channel">
                  {CHANNELS.map((c) => (
                    <option key={c} value={`channel:${c}`}>
                      {channel(c)}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="One kind of marketing">
                  {FAMILIES.map((f) => (
                    <option key={f.id} value={`family:${f.id}`}>
                      {f.name}
                    </option>
                  ))}
                </optgroup>
              </select>
            </div>
            <label className="field">
              <span className="label">Instruction</span>
              <textarea name="text" rows={3} required placeholder="For example: use British spelling for UK buyers." />
            </label>
            <Submit>Add instruction</Submit>
          </Form>
        </Card>
      )}
      <Card title="Instructions" id="shared" pad={false}>
        {d.shared.length === 0 ? (
          <Empty title="No instructions yet">Work follows the built-in quality checks and your priorities.</Empty>
        ) : (
          <ul className="divided">
            {d.shared.map((i) => (
              <li key={i.id} className="stack-sm">
                <div className="row row-between row-top">
                  <p className="grow">{i.text}</p>
                  <Badge tone={i.active ? "good" : "idle"}>{i.active ? "In force" : "Off"}</Badge>
                </div>
                <div className="row row-between">
                  <span className="small muted">
                    {scopeLabel(i.scope)} · {i.by ?? "Unknown"}, <At iso={i.at} now={now} zone={zone} />
                  </span>
                  {edit && (
                    <Form action={instructionAction} className="inline-form" label={i.active ? "Turn this instruction off" : "Turn this instruction on"} guard={false}>
                      <input type="hidden" name="id" value={i.id} />
                      <Submit className="btn btn-sm" name="active" value={i.active ? "false" : "true"}>
                        {i.active ? "Turn off" : "Turn on"}
                      </Submit>
                    </Form>
                  )}
                </div>
                {i.affectedPlaybooks.length > 0 && (
                  <Fold summary={`Affects ${i.affectedPlaybooks.length} playbook${i.affectedPlaybooks.length === 1 ? "" : "s"}`}>
                    <ul className="bullets small">
                      {i.affectedPlaybooks.map((p) => (
                        <li key={p}>{p.replace(/^(\d\d) · /, (_, f: string) => `${familyName(f)}: `)}</li>
                      ))}
                    </ul>
                  </Fold>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
