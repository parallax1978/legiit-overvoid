/**
 * What a strategy or a campaign plan cites, as a reader sees it: each reference in a sentence is words that lead to
 * the item itself, and the items are listed once, each with what it says and where it can be read
 * (src/web/dashboard/cited.ts). Nothing here changes what is stored.
 */
import { citedItem, citeParts, type CitedItem, type CitedRefs, type CiteKind } from "../../web/dashboard/cited";
import { Icon } from "./icons";

/**
 * A piece of the document's wording. A reference in it ("statement 7") links to that item in the list of what the
 * document cites: on the same page, or on the page `base` names.
 */
export function Cited({ text, refs, base = "" }: { text: string | null | undefined; refs: CitedRefs; base?: string }) {
  const parts = citeParts(text, refs);
  return (
    <>
      {parts.map((p, n) =>
        typeof p === "string" ? (
          p
        ) : (
          <a key={n} className="cite" href={`${base}#cited-${p.id}`} title={citedItem(p.id, refs)?.line}>
            {p.text}
          </a>
        ),
      )}
    </>
  );
}

const GROUPS: ReadonlyArray<{ kind: CiteKind; title: string; open: string }> = [
  { kind: "statement", title: "What prospective customers said", open: "Read it there" },
  { kind: "search", title: "Search figures", open: "The page the search leads to" },
  { kind: "fact", title: "Verified facts", open: "The page it was checked against" },
];

/** The items a document cites, by kind, each under the words the document uses for it. */
export function CitedList({ items }: { items: readonly CitedItem[] }) {
  return (
    <div className="cited stack">
      {GROUPS.map((g) => {
        const mine = items.filter((x) => x.kind === g.kind);
        if (!mine.length) return null;
        return (
          <div key={g.kind} className="stack-sm">
            <h3 className="eyebrow">{g.title}</h3>
            <ul>
              {mine.map((x) => (
                <li key={x.id} id={`cited-${x.id}`}>
                  <span className="strong">{x.label}.</span> {x.line}
                  {x.url && (
                    <>
                      {" "}
                      <a className="open" href={x.url} target="_blank" rel="noreferrer nofollow">
                        {g.open}
                        <Icon name="external" size={14} />
                      </a>
                    </>
                  )}
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </div>
  );
}
