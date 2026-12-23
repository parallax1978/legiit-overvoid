import { can, context, read } from "../../../_lib/data";
import { staffListAction } from "../../../actions";
import { staffLists } from "../../../../web/dashboard/read";
import { Form, Submit } from "../../../_ui/client";
import { At, Badge, Card, count, PageHead } from "../../../_ui/kit";

export const metadata = { title: "Lists" };

export default async function Lists() {
  const { s, now, zone } = await context();
  const lists = await read((c) => staffLists(c));
  const edit = can(s, "instruction_editor");
  return (
    <>
      <PageHead title="Discovery lists">All optional. Overvoid already searches from Legiit&apos;s own categories and checked facts. Anything that looks for people seeking freelance or seller work is refused.</PageHead>
      {lists.map((l) => (
        <Card key={l.key} id={`list-${l.key}`} title={l.title} action={<Badge tone={l.items.length ? "good" : "idle"}>{l.items.length ? count(l.items.length, "item") : "Empty"}</Badge>}>
          <p className="muted" id={`list-help-${l.key}`}>
            {l.help} At most {l.maxItems}.
          </p>
          {edit ? (
            <Form action={staffListAction} label={l.title}>
              <input type="hidden" name="key" value={l.key} />
              <label className="field">
                <span className="visually-hidden">{l.title}</span>
                <textarea name="items" rows={Math.min(12, Math.max(3, l.items.length + 1))} defaultValue={l.items.join("\n")} aria-describedby={`list-help-${l.key}`} inputMode={l.kind === "url" ? "url" : "text"} />
              </label>
              <Submit>Save {l.title.replace(/^[A-Z](?=[a-z])/, (x) => x.toLowerCase())}</Submit>
            </Form>
          ) : l.items.length ? (
            <ul className="bullets">
              {l.items.map((i) => (
                <li key={i} className="break">
                  {i}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">None yet.</p>
          )}
          {l.at && (
            <p className="small muted">
              Changed by {l.by ?? "someone"} <At iso={l.at} now={now} zone={zone} />
            </p>
          )}
        </Card>
      ))}
    </>
  );
}
