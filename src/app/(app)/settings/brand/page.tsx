import { can, context, read } from "../../../_lib/data";
import { setupSettingAction } from "../../../actions";
import { LEGIIT_SUGGESTION, parseKit } from "../../../../media/brand";
import { setupSettings } from "../../../../web/dashboard/read";
import { Form, Submit } from "../../../_ui/client";
import { At, Badge, Card, More, PageHead } from "../../../_ui/kit";

export const metadata = { title: "Brand and sender" };

const field = (v: unknown, k: "name" | "postalAddress" | "replyAddress") => (v && typeof v === "object" && typeof (v as Record<string, unknown>)[k] === "string" ? String((v as Record<string, unknown>)[k]) : "");
function kitFields(v: unknown) {
  const k = v ? parseKit(v) : null;
  return k?.ok ? { name: k.kit.wordmark ?? "", accent: k.kit.colors.accent, text: k.kit.colors.text, background: k.kit.colors.background, logo: !!k.kit.logo } : { ...LEGIIT_SUGGESTION, logo: false };
}

export default async function Brand() {
  const { s, now, zone } = await context();
  const list = await read((c) => setupSettings(c));
  const kit = list.find((x) => x.key === "brand.kit.legiit")!;
  const sender = list.find((x) => x.key === "outreach.sender")!;
  const edit = can(s, "operator");
  const k = kitFields(kit.value);
  const By = ({ x }: { x: typeof kit }) =>
    x.at ? (
      <p className="small muted">
        Saved{x.by ? ` by ${x.by}` : ""} <At iso={x.at} now={now} zone={zone} />
      </p>
    ) : null;
  return (
    <>
      <PageHead title="Brand and sender">Neither is secret, and neither sends anything.</PageHead>
      <Card title="Legiit's look" id="setup" action={<Badge tone={kit.set ? "good" : "idle"}>{kit.set ? "Saved" : "Not saved yet"}</Badge>}>
        <p className="muted">Images and videos are drawn with these colors, name and logo. Until you save, they are drawn in plain gray with no name. Text posts do not use it.</p>
        <div className="row" aria-hidden="true">
          {[k.accent, k.text, k.background].map((c, n) => (
            <span key={n} className="swatch" style={{ background: c }} />
          ))}
          <span className="small muted">
            {k.name}
            {k.logo ? ", with a logo" : ", no logo yet"}
          </span>
        </div>
        {kit.waiting.length > 0 && <p className="notice notice-warn">{kit.waiting[0]}</p>}
        {edit ? (
          <Form action={setupSettingAction} label="Legiit's look">
            <input type="hidden" name="key" value="brand.kit.legiit" />
            <label className="field">
              <span className="label">Name shown in images</span>
              <input name="name" defaultValue={k.name} maxLength={60} required />
            </label>
            <div className="form-row">
              {(
                [
                  ["accent", "Main color", k.accent],
                  ["text", "Text color", k.text],
                  ["background", "Background color", k.background],
                ] as const
              ).map(([n, l, v]) => (
                <label key={n} className="field">
                  <span className="label">{l}</span>
                  <input name={n} type="color" defaultValue={v} />
                </label>
              ))}
            </div>
            <label className="field">
              <span className="label">Logo</span>
              <input name="logo" type="file" accept="image/png,image/jpeg" />
              <span className="hint">PNG or JPEG. {k.logo ? "Leave empty to keep the current one." : "Optional."}</span>
            </label>
            <Submit>Save the look</Submit>
          </Form>
        ) : (
          <p className="muted">Changing it needs the operator role.</p>
        )}
        <By x={kit} />
      </Card>
      <Card title="Who outreach comes from" id="sender" action={<Badge tone={sender.set ? "good" : "idle"}>{sender.set ? "Saved" : "Not saved yet"}</Badge>}>
        <p className="muted">Only needed if you turn on outreach email. Some countries&apos; rules require a real name and postal address in a first message to someone.</p>
        {sender.waiting.length > 0 && <p className="notice notice-warn">{sender.waiting[0]}</p>}
        {edit ? (
          <Form action={setupSettingAction} label="Who outreach comes from">
            <input type="hidden" name="key" value="outreach.sender" />
            <label className="field">
              <span className="label">Sender name</span>
              <input name="name" defaultValue={field(sender.value, "name")} required maxLength={200} />
            </label>
            <label className="field">
              <span className="label">Postal address</span>
              <textarea name="postalAddress" rows={2} defaultValue={field(sender.value, "postalAddress")} maxLength={500} />
            </label>
            <label className="field">
              <span className="label">Address for replies and opt-outs</span>
              <input name="replyAddress" type="email" defaultValue={field(sender.value, "replyAddress")} />
            </label>
            <Submit>Save the sender</Submit>
          </Form>
        ) : (
          <p className="muted">Changing it needs the operator role.</p>
        )}
        <By x={sender} />
        <More href="/accounts/gmail">Set up the outreach mailbox</More>
      </Card>
    </>
  );
}
