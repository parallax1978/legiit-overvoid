import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { context, read } from "../../../_lib/data";
import { product } from "../../../_lib/words";
import { citedText, type CitedRefs } from "../../../../web/dashboard/cited";
import { campaignList, strategyVersion } from "../../../../web/dashboard/strategy";
import { editPlanAction } from "../../../strategy-actions";
import { Form, Submit } from "../../../_ui/client";
import { Card, PageHead } from "../../../_ui/kit";

export const metadata = { title: "Edit the plan" };

/**
 * The owner changes a plan's wording himself (D-103). Each box holds the wording as the Strategy page shows it; only
 * the boxes he changes are saved (src/web/dashboard/strategy-write.ts, editPlan). No model is called.
 */
export default async function EditPlan({ searchParams }: { searchParams: Promise<{ v?: string }> }) {
  const { s } = await context();
  if (!s.isOwner) redirect("/strategy");
  const v = Number((await searchParams).v);
  const d = await read(async (c) => ({ plan: await strategyVersion(c, Number.isInteger(v) && v > 0 ? v : null), campaigns: await campaignList(c) }));
  const p = d.plan;
  if (!p) notFound();
  if (p.state !== "waiting" && !p.inUse) redirect(`/strategy?v=${p.version}`);
  const b = p.body;
  const refs: CitedRefs = { evidence: p.inputs.evidence ?? [], search: p.inputs.search ?? [], facts: p.inputs.facts ?? [] };
  const W = (t: string | null | undefined) => citedText(t ?? "", refs);
  const started = new Set(d.campaigns.map((k) => k.key));
  const back = `/strategy?v=${p.version}`;
  const Box = ({ name, label, value, max, rows = 3 }: { name: string; label: string; value: string | null | undefined; max: number; rows?: number }) => (
    <label className="field">
      <span className="label">{label}</span>
      <textarea name={`f:${name}`} rows={rows} maxLength={max + 200} defaultValue={W(value)} />
    </label>
  );
  return (
    <div className="page page-narrow strategy">
      <PageHead title={`Edit the plan (version ${p.version})`} back={{ href: back, label: "Strategy" }}>
        Change any wording and save. Only what you change is saved. This is free: no AI credit is used. Where the text says &quot;statement 7&quot; or &quot;fact 12&quot;, it points at what the plan rests on; keep those words to keep the link.
      </PageHead>
      <Form action={editPlanAction} label="Edit the plan">
        <input type="hidden" name="version" value={p.version} />
        <input type="hidden" name="returnTo" value={`/strategy/edit?v=${p.version}`} />
        <Card title="In short">
          <Box name="summary" label="The plan in a few lines" value={b.summary} max={1400} rows={8} />
        </Card>
        {(b.positioning ?? []).length > 0 && (
          <Card title="Positioning">
            {(b.positioning ?? []).map((x, i) => (
              <Box key={i} name={`positioning.${i}.statement`} label={product(x.product)} value={x.statement} max={600} rows={4} />
            ))}
          </Card>
        )}
        {(b.audiences ?? []).length > 0 && (
          <Card title="Who it is for">
            {(b.audiences ?? []).map((a, i) => (
              <fieldset key={a.id} className="stack-sm doc-item">
                <legend className="strong">
                  Audience {i + 1} · {product(a.product)}
                </legend>
                <Box name={`audiences.${i}.who`} label="Who they are" value={a.who} max={400} rows={2} />
                <Box name={`audiences.${i}.problem`} label="Their problem" value={a.problem} max={600} />
                <Box name={`audiences.${i}.motivation`} label="What they want" value={a.motivation} max={400} rows={2} />
              </fieldset>
            ))}
          </Card>
        )}
        {(b.themes ?? []).length > 0 && (
          <Card title="Themes">
            {(b.themes ?? []).map((t, i) => (
              <fieldset key={t.id} className="stack-sm doc-item">
                <legend className="strong">
                  Theme {i + 1} · {product(t.product)}
                </legend>
                <Box name={`themes.${i}.title`} label="Title" value={t.title} max={200} rows={2} />
                <Box name={`themes.${i}.insight`} label="The idea" value={t.insight} max={700} rows={4} />
                <label className="field">
                  <span className="label">What Overvoid does with it</span>
                  <select name={`f:themes.${i}.status`} defaultValue={t.status}>
                    <option value="pursue">Pursue it</option>
                    <option value="watch">Only watch it</option>
                    <option value="drop">Drop it</option>
                  </select>
                </label>
                <Box name={`themes.${i}.why`} label="Why" value={t.why} max={600} />
              </fieldset>
            ))}
          </Card>
        )}
        {(b.campaigns ?? []).some((k) => !started.has(k.key)) && (
          <Card title="Campaigns not prepared yet">
            {(b.campaigns ?? []).map((k, i) =>
              started.has(k.key) ? null : (
                <fieldset key={k.key} className="stack-sm doc-item">
                  <legend className="strong">{product(k.product)}</legend>
                  <Box name={`campaigns.${i}.title`} label="Title" value={k.title} max={200} rows={2} />
                  <Box name={`campaigns.${i}.whyNow`} label="Why now" value={k.whyNow} max={700} rows={4} />
                </fieldset>
              ),
            )}
          </Card>
        )}
        <div className="row decide-row">
          <Submit busy="Saving…">Save changes</Submit>
          <Link className="btn" href={back} prefetch={false}>
            Cancel
          </Link>
        </div>
      </Form>
    </div>
  );
}
