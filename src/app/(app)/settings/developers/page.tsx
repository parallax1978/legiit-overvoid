import { context, read } from "../../../_lib/data";
import { host, words } from "../../../_lib/words";
import { tickets } from "../../../../web/dashboard/read";
import { familyName } from "../../../../web/dashboard/watching";
import { At, Card, Empty, More, PageHead } from "../../../_ui/kit";

export const metadata = { title: "For your developers" };

const path = (u: string) => {
  try {
    const x = new URL(u);
    return `${x.hostname.replace(/^www\./, "")}${x.pathname === "/" ? "" : x.pathname}`;
  } catch {
    return host(u) ?? u;
  }
};

export default async function Developers() {
  const { now, zone } = await context();
  const list = await read((c) => tickets(c));
  const kinds = [...new Set(list.map((x) => x.kind as string))];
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
      {list.length === 0 && (
        <Card title="Open tickets" id="developers">
          <Empty title="No open tickets">Pages are checked before anything links to them. Problems appear here.</Empty>
        </Card>
      )}
      {kinds.map((k) => (
        <Card key={k} title={words(k)} pad={false}>
          <ul className="divided">
            {list
              .filter((x) => x.kind === k)
              .map((x) => (
                <li key={x.id}>
                  <a className="break" href={x.url} target="_blank" rel="noreferrer nofollow">
                    {path(x.url)}
                  </a>
                  <br />
                  <span className="small muted">
                    {familyName(x.family)} · found <At iso={x.at} now={now} zone={zone} />
                  </span>
                </li>
              ))}
          </ul>
        </Card>
      ))}
    </>
  );
}
