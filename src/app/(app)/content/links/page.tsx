import { read, type Query, one } from "../../../_lib/data";
import { readyLinks } from "../../../../web/dashboard/links";
import type { LinkEdit } from "../../../../legiit/link-edits";
import { Empty, More, PageHead, Pager } from "../../../_ui/kit";

export const metadata = { title: "Links to add" };

const SIZE = 25;

function Sentence({ e }: { e: LinkEdit }) {
  const at = e.sentence.indexOf(e.words);
  if (at < 0) return <>{e.sentence}</>;
  return (
    <>
      {e.sentence.slice(0, at)}
      <mark>{e.words}</mark>
      {e.sentence.slice(at + e.words.length)}
    </>
  );
}

/** Published articles that link to no Legiit page, each with the exact links to add (D-122). */
export default async function Links({ searchParams }: { searchParams: Query }) {
  const page = Math.max(1, Math.trunc(Number(one((await searchParams).page)) || 1));
  const d = await read((c) => readyLinks(c, SIZE, (page - 1) * SIZE));
  return (
    <div className="page">
      <PageHead title="Links to add" back={{ href: "/content", label: "Content" }}>
        These blog articles have readers and no link to anything Legiit sells. Link the marked words to the page shown. Nothing else changes.
      </PageHead>
      {d.total ? (
        <>
          <p>
            <strong>
              {`${d.links.toLocaleString("en-US")} ${d.links === 1 ? "link" : "links"} in ${d.total.toLocaleString("en-US")} ${d.total === 1 ? "article" : "articles"}.`}
            </strong>{" "}
            <a className="btn btn-sm" href="/export/links">
              Download the whole list
            </a>
          </p>
          <ol className="items stack">
            {d.articles.map((a) => (
              <li key={a.id} className="item card">
                <div className="card-head">
                  <h2>{a.title}</h2>
                  <More href={a.url} external>
                    Open the article
                  </More>
                </div>
                <div className="card-pad stack-sm">
                  {a.edits.map((e) => (
                    <div key={e.url}>
                      <p>
                        <Sentence e={e} />
                      </p>
                      <p className="small">
                        Link <strong>{e.words}</strong> to{" "}
                        <a href={e.url} target="_blank" rel="noreferrer">
                          {e.url.replace("https://", "")}
                        </a>
                      </p>
                    </div>
                  ))}
                </div>
              </li>
            ))}
          </ol>
          <Pager page={page} size={SIZE} total={d.total} href={(p) => `/content/links?page=${p}`} noun="articles" />
        </>
      ) : (
        <Empty title="No links to add">No ready-made link is waiting to be added.</Empty>
      )}
    </div>
  );
}
