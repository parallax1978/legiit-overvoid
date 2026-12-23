import type { ReactNode } from "react";
import { context } from "../../_lib/data";
import { SETTINGS } from "../../_lib/settings";
import { OpenTarget, SubNav } from "../../_ui/client";

export default async function SettingsLayout({ children }: { children: ReactNode }) {
  const { s } = await context();
  return (
    <div className="with-subnav">
      <SubNav label="Settings" items={[...SETTINGS.filter((x) => !x.owner || s.isOwner).map(({ href, label }) => ({ href, label })), { href: "/accounts/ai", label: "AI models" }]} />
      <div className="page">
        <OpenTarget />
        {children}
      </div>
    </div>
  );
}
