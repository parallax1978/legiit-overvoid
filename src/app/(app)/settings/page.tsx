import Link from "next/link";
import { context } from "../../_lib/data";
import { SETTINGS } from "../../_lib/settings";
import { Icon } from "../../_ui/icons";
import { Card, PageHead } from "../../_ui/kit";

export const metadata = { title: "Settings" };

export default async function Settings() {
  const { s } = await context();
  const list = SETTINGS.filter((x) => !x.owner || s.isOwner);
  return (
    <>
      <PageHead title="Settings">Steer the work, set its limits and manage who can help.</PageHead>
      {[...new Set(list.map((x) => x.group))].map((g) => (
        <Card key={g} title={g} pad={false}>
          <ul>
            {list
              .filter((x) => x.group === g)
              .map((x) => (
                <li key={x.href}>
                  <Link className="item-row" href={x.href} prefetch={false}>
                    <span className="grow">
                      <span className="item-title">{x.label}</span>
                      <br />
                      <span className="small muted">{x.what}</span>
                    </span>
                    <Icon name="chevron" size={18} />
                  </Link>
                </li>
              ))}
          </ul>
        </Card>
      ))}
    </>
  );
}
