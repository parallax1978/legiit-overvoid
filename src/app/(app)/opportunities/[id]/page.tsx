import { notFound } from "next/navigation";
import { context, integrationsNow, read } from "../../../_lib/data";
import { channel, FRESHNESS, OPPORTUNITY_STATE, products, reasonFor, words } from "../../../_lib/words";
import { opportunityDetail } from "../../../../web/dashboard/overview";
import { publishingAccounts } from "../../../../web/dashboard/integrations";
import { EvidenceBlock } from "../../../_ui/evidence";
import { At, Badge, Card, Fold, More, PageHead } from "../../../_ui/kit";

export const metadata = { title: "Opportunity" };

const level = (x: unknown) => (typeof x !== "number" ? "Not known yet" : x >= 0.66 ? "High" : x >= 0.33 ? "Medium" : "Low");
const PARTS: Array<[string, string]> = [
  ["evidenceStrength", "Strength of the evidence"],
  ["audienceRelevance", "Fit with Legiit's buyers"],
  ["learningValue", "How much it would teach"],
  ["opportunityCost", "What it would hold up"],
  ["risk", "Risk"],
  ["cost", "Cost to make"],
];
const PRIORITY: Record<string, string> = { primary: "It serves the Marketplace or Command Center, your two main priorities.", distant_third: "It serves Legiit Leads, a distant third priority.", low: "It earns money from existing sellers, a low priority.", eligible: "It serves another product, which has no fixed rank." };

/** One opportunity: the need, the proof, why it matters, what Overvoid decided and what happens next. */
export default async function Opportunity({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const { now, zone } = await context();
  const { views } = await integrationsNow();
  const o = await read((c) => opportunityDetail(c, id));
  if (!o) notFound();
  const page = o.workKind === "modify_published";
  const fresh = page ? { label: "Page update", tone: "idle" as const } : o.freshness ? FRESHNESS[o.freshness] : null;
  const parts = ((o.parts?.components as Record<string, unknown> | undefined) ?? o.parts ?? {}) as Record<string, unknown>;
  const allowed = publishingAccounts(views).allowed > 0;
  const why = reasonFor(o.reason, o.state);
  const over = ["declined", "expired", "retired"].includes(o.state);
  const service = typeof o.meta.service === "string" ? o.meta.service : (o.evidence.find((e) => e.service)?.service ?? null);
  const servicePage = typeof o.meta.servicePage === "string" && o.meta.servicePage.startsWith("https://") ? o.meta.servicePage : null;
  return (
    <div className="page page-narrow">
      <PageHead back={{ href: "/opportunities", label: "Opportunities" }} title={o.title} />
      <p className="row">
        {fresh && <Badge tone={fresh.tone}>{fresh.label}</Badge>}
        <Badge tone={over ? "idle" : "brand"}>{OPPORTUNITY_STATE[o.state] ?? words(o.state)}</Badge>
        <span className="muted small">
          {products(o.products)} · found <At iso={o.foundAt} now={now} zone={zone} />
        </span>
      </p>
      <Card id="need" title={page ? "What was found" : "What someone needs"}>
        {o.evidence.length === 0 && <p className="muted">No outside source: it comes from Legiit&apos;s own records.</p>}
        {o.evidence.map((e) => (
          <EvidenceBlock key={e.id} e={e} now={now} zone={zone} />
        ))}
      </Card>
      <Card id="fit" title="Why it matters">
        {service ? (
          <p>
            They need: <strong>{service}</strong>.{" "}
            {servicePage && (
              <More href={servicePage} external>
                Legiit&apos;s page for it
              </More>
            )}
          </p>
        ) : (
          <p>{o.title}</p>
        )}
        {typeof o.meta.serviceEvidence === "string" && <p className="small muted">Checked against {o.meta.serviceEvidence.replace(/^Legiit's/, "Legiit's own")}.</p>}
        <dl className="facts">
          {PARTS.map(([k, label]) => (
            <div key={k}>
              <dt>{label}</dt>
              <dd>{level(parts[k])}</dd>
            </div>
          ))}
        </dl>
        <Fold summary="The exact score">
          <p className="small">
            {o.score === null ? "Not scored yet." : `Score ${o.score.toFixed(2)}, where higher is stronger.`} {PARTS.map(([k, label]) => `${label}: ${typeof parts[k] === "number" ? (parts[k] as number).toFixed(2) : "unknown"}`).join(" · ")}
          </p>
        </Fold>
      </Card>
      <Card id="decision" title="What Overvoid decided">
        <p>{over ? (why ?? "It was set aside.") : o.workId ? (o.preview ? "It wrote a private draft for this need." : "It chose this and started work.") : (why ?? "It is being considered.")}</p>
        {!over && o.angle && o.angle !== o.title && (
          <p>
            {page ? "The change it has in mind" : "What it would write about"}: <strong>{o.angle}</strong>
          </p>
        )}
        {o.priority && PRIORITY[o.priority] && <p className="small muted">{PRIORITY[o.priority]}</p>}
        {o.reason && (
          <Fold summary="The recorded reason">
            <p className="small">{o.reason}</p>
          </Fold>
        )}
      </Card>
      {!over && (
        <Card id="next" title="What happens next">
          <p>
            {o.workId
              ? o.preview
                ? "The draft is private and can never be sent. Once an account is allowed, the need is planned again and checked from the start."
                : `The finished piece goes out${o.channel ? ` on ${channel(o.channel)}` : ""} after its checks and any review it needs.`
              : page
                ? "The exact change is prepared once the current page can be read, and then waits for your approval."
                : allowed
                  ? "It is compared with everything else that is open. The strongest goes first."
                  : "It stays open and may become a private draft. It goes no further until you allow an account."}
            {o.deadline && (
              <>
                {" "}
                Its window closes <At iso={o.deadline} now={now} zone={zone} />.
              </>
            )}
          </p>
          <p className="row">
            {o.workId && <More href={`/work/${o.workId}`}>{o.preview ? "Inspect the draft" : "Inspect the work"}</More>}
            {!allowed && <More href="/accounts?show=publishing">See publishing options</More>}
            {page && !allowed && <More href="/accounts/blog">Set up the blog connection</More>}
          </p>
        </Card>
      )}
    </div>
  );
}
