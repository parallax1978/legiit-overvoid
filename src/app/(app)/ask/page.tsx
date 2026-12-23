import { context } from "../../_lib/data";
import { CmoChat } from "../../_ui/chat";
import { Icon } from "../../_ui/icons";
import { Card, More, PageHead } from "../../_ui/kit";

export const metadata = { title: "Ask Overvoid" };

/** The conversation with the chief marketing officer agent. It explains and takes direction; it approves nothing. */
export default async function Ask() {
  const { env } = await context();
  return (
    <div className="page page-narrow page-chat" id="chat">
      <PageHead title="Ask Overvoid">Ask what it is doing and why, or tell it what to focus on.</PageHead>
      {env.OV_CMO_MODEL ? (
        <CmoChat />
      ) : (
        <Card title="The chat is off" id="chat-off">
          <p>No chat model is chosen. Everything else runs without it.</p>
          <More href="/accounts/ai#gateway-settings">Choose a chat model</More>
        </Card>
      )}
      <p className="muted small">
        <Icon name="shield" size={15} /> A direction you give here steers work already running. The chat can also pause and resume. It cannot approve or send anything, buy, advertise, or change a review. Those stay on their own screens.
      </p>
    </div>
  );
}
