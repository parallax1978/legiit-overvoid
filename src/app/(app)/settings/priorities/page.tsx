import { context, read } from "../../../_lib/data";
import { product } from "../../../_lib/words";
import { prioritiesAction } from "../../../actions";
import { priorities } from "../../../../web/dashboard/read";
import { Form, Submit } from "../../../_ui/client";
import { At, Card, Empty, Fold, PageHead } from "../../../_ui/kit";

export const metadata = { title: "Priorities" };

const CLASS: Array<[string, string]> = [["primary", "First priority"], ["distant_third", "Distant third"], ["eligible", "Eligible, no fixed rank"], ["low", "Low priority"]];
const OVERRIDE: Array<["minEvidence" | "minRelevance" | "maxHoursToClose" | "maxPrimaryDelayCost", string, string]> = [
  ["minEvidence", "Its evidence is at least this strong", "0 to 1"],
  ["minRelevance", "It fits Legiit's buyers at least this well", "0 to 1"],
  ["maxHoursToClose", "Its window closes within", "hours"],
  ["maxPrimaryDelayCost", "First-priority work loses no more than this by waiting", "0 to 1, so 0.15 is 15%"],
];

export default async function Priorities() {
  const { s, now, zone } = await context();
  const p = await read((c) => priorities(c));
  if (!p)
    return (
      <>
        <PageHead title="Priorities" />
        <Card>
          <Empty title="No priorities recorded">They are recorded when Overvoid is installed.</Empty>
        </Card>
      </>
    );
  const off = !s.isOwner;
  const rank = (cls: string) => ["primary", "eligible", "distant_third", "low"].indexOf(cls);
  const ordered = Object.entries(p.record.classes as Record<string, string>).sort((a, b) => rank(a[1]) - rank(b[1]) || Number(b[0] === "marketplace") - Number(a[0] === "marketplace"));
  return (
    <>
      <PageHead title="Priorities">Your decision, and only yours to change. Learning never moves them, and they never bar a product outright.</PageHead>
      <Form action={prioritiesAction} label="Priorities" className="form">
        <Card title="Which products come first" id="classes">
          <div className="stack">
            {ordered.map(([prod, cls]) => (
              <div key={prod} className="setting-row">
                <input type="hidden" name="product" value={prod} />
                <label htmlFor={`cls-${prod}`} className="strong">
                  {product(prod)}
                </label>
                <select id={`cls-${prod}`} name={`class:${prod}`} defaultValue={cls} disabled={off}>
                  {CLASS.map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>
        </Card>
        <Card title="When other work may go ahead of first-priority work" id="override">
          <p className="muted">All four must be true. More clicks alone never count.</p>
          <div className="form-row">
            {OVERRIDE.map(([k, l, unit]) => (
              <label key={k} className="field">
                <span className="label">{l}</span>
                <input name={k} defaultValue={String(p.record.override[k])} inputMode="decimal" disabled={off} />
                <span className="hint">{unit}</span>
              </label>
            ))}
          </div>
          <Fold summary="How much each level weighs">
            <div className="form-row">
              {CLASS.map(([k, l]) => (
                <label key={k} className="field">
                  <span className="label">{l}</span>
                  <input name={`w:${k}`} defaultValue={String(p.record.weights[k])} inputMode="decimal" disabled={off} />
                </label>
              ))}
            </div>
          </Fold>
        </Card>
        <Card title={off ? "Why it is set this way" : "Save a change"} id="save">
          <p className="small muted">
            Version {p.version}, set by {p.by ?? "the installation"} <At iso={p.setAt} now={now} zone={zone} />. {p.record.basis.rationale}
          </p>
          {!off && (
            <>
              <label className="field">
                <span className="label">Why this change</span>
                <textarea name="rationale" required rows={2} />
              </label>
              <Submit>Save as a new version</Submit>
            </>
          )}
        </Card>
      </Form>
    </>
  );
}
