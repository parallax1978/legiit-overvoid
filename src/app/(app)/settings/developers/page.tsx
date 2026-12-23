import { context, read } from "../../../_lib/data";
import { host, words } from "../../../_lib/words";
import { tickets } from "../../../../web/dashboard/read";
import { familyName } from "../../../../web/dashboard/watching";
import { At, Card, count, Empty, Fold, More, PageHead } from "../../../_ui/kit";

export const metadata = { title: "For your developers" };

const path = (u: string) => {
  try {
    const x = new URL(u);
    return `${x.hostname.replace(/^www\./, "")}${x.pathname === "/" ? "" : x.pathname}`;
  } catch {
    return host(u) ?? u;
  }
};

/** Each kind of defect in plain words, then the change to ask for in a developer's words. */
const ISSUES: Record<string, { title: string; ask: string }> = {
  malformed_feed: { title: "The blog feed is not valid", ask: "Serve /blogs.xml as valid RSS: an <rss> root, dates with a time zone, and items beside each other instead of nested." },
  category_lists_everything: { title: "Category pages that list the whole marketplace", ask: "Filter the listing to the category and give each page a heading with its name." },
  empty_inventory: { title: "Category pages with no services", ask: "Add services or hide the page from the menu and site map." },
  relative_og_url: { title: "Links that can break when shared", ask: "Set og:url to the full address, starting with https://legiit.com/." },
  missing_canonical: { title: "Pages without a main address for search engines", ask: "Add <link rel=\"canonical\"> with the page's full address." },
  soft_404: { title: "Missing pages that answer as if they were fine", ask: "Answer with status 404, or redirect to the page that replaced it." },
  login_gated: { title: "Pages that ask a visitor to sign in", ask: "Let a signed-out visitor see the page, or point links elsewhere." },
  app_shell_empty: { title: "Pages that stay blank", ask: "Check why the main part of the page never fills in." },
  seo_page_losing_clicks: { title: "Pages losing visits from Google", ask: "Compare the page with what now ranks for its searches." },
  seo_low_ctr: { title: "Pages people see in Google but do not open", ask: "Rewrite the title and description to match what people search for." },
};
const WAITING = "unverified_destination";
const SHOWN = 5;

export default async function Developers() {
  const { now, zone } = await context();
  const list = await read((c) => tickets(c, 1000));
  const order = Object.keys(ISSUES);
  const rank = (k: string) => (order.includes(k) ? order.indexOf(k) : order.length);
  const kinds = [...new Set(list.map((x) => x.kind as string))].filter((k) => k !== WAITING).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const waiting = list.filter((x) => x.kind === WAITING);
  const rows = (xs: typeof list) =>
    xs.map((x) => (
      <li key={x.id}>
        <a className="break" href={x.url} target="_blank" rel="noreferrer nofollow">
          {path(x.url)}
        </a>
        <br />
        <span className="small muted">
          {familyName(x.family)} · found <At iso={x.at} now={now} zone={zone} />
        </span>
      </li>
    ));
  return (
    <>
      <PageHead title="Developer tickets">Problems found on legiit.com, each with its exact page. Overvoid never changes legiit.com itself.</PageHead>
      <Card title="Connections that need your developers" id="needs-developers">
        <p>The Legiit blog, on-site messages, the tracking tag and the service catalog each need a small change on Legiit&apos;s side. Each has its own screen with what to send them.</p>
        <p className="row">
          <More href="/accounts/blog">Legiit blog</More>
          <More href="/accounts/tag">Tracking tag</More>
          <More href="/accounts/catalog">Service catalog</More>
          <More href="/accounts/placements">On-site messages</More>
        </p>
      </Card>
      {kinds.length === 0 && (
        <Card title="Open tickets" id="developers">
          <Empty title="No open tickets">Pages are checked before anything links to them. Problems appear here.</Empty>
        </Card>
      )}
      {kinds.map((k) => {
        const xs = list.filter((x) => x.kind === k);
        return (
          <Card key={k} title={`${ISSUES[k]?.title ?? words(k)} (${xs.length})`} pad={false}>
            {ISSUES[k] && (
              <p className="card-pad">
                <strong>Ask for:</strong> {ISSUES[k].ask}
              </p>
            )}
            <ul className="divided">{rows(xs.slice(0, SHOWN))}</ul>
            {xs.length > SHOWN && (
              <div className="card-pad">
                <Fold summary={`Show ${xs.length - SHOWN} more`}>
                  <ul className="divided flush">{rows(xs.slice(SHOWN))}</ul>
                </Fold>
              </div>
            )}
          </Card>
        );
      })}
      {waiting.length > 0 && (
        <Card title={`New services waiting for a page check (${waiting.length})`} id="unchecked">
          <p>Nothing to fix. Overvoid promotes a new service only after it has seen the page itself with services listed.</p>
          <Fold summary={`Show ${count(waiting.length, "page")}`}>
            <ul className="divided flush">{rows(waiting)}</ul>
          </Fold>
        </Card>
      )}
    </>
  );
}
