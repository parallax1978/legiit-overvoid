"use client";
/**
 * The optional CMO chat (brief section 8). It talks to the eve agent mounted on this origin, signed in by the same
 * dashboard session cookie, and can only read, record a direction, or pause and resume. Decisions, purchases and the
 * review switches stay in the sections above; the chat's tools cannot reach them.
 */
import { useState } from "react";
import { useEveAgent, type EveMessage } from "eve/react";

const TOOL_LABEL: Record<string, string> = {
  overview: "read the overview",
  activity: "read activity",
  results: "read results",
  content_evidence: "read content evidence",
  learning: "read learning",
  decisions_waiting: "read decisions waiting",
  costs: "read costs",
  paid: "read paid campaigns",
  opportunities: "read opportunities",
  developer_tickets: "read developer tickets",
  connections: "read accounts",
  inspect_work: "read a work order",
  channel_schedule: "read a channel's schedule",
  record_direction: "recorded a direction",
  pause_or_resume: "paused or resumed",
};

function Message({ m }: { m: EveMessage }) {
  return (
    <li className={`chat-${m.role}`}>
      <span className="visually-hidden">{m.role === "user" ? "You:" : "CMO:"}</span>
      {m.parts.map((p, i) => {
        if (p.type === "text") return <p key={p.id ?? i}>{p.text}</p>;
        if (p.type === "tool" && !p.hidden) return <p key={p.callId} className="muted">({TOOL_LABEL[p.name] ?? p.name})</p>;
        return null;
      })}
      {m.metadata?.status === "failed" && <p className="error">Not sent.</p>}
    </li>
  );
}

export function CmoChat() {
  const agent = useEveAgent({ credentials: "same-origin" });
  const [text, setText] = useState("");
  const busy = agent.status !== "idle";
  return (
    <>
      {agent.messages.length > 0 && (
        <ol className="chat" aria-live="polite" aria-label="Conversation">
          {agent.messages.map((m) => (
            <Message key={m.id} m={m} />
          ))}
        </ol>
      )}
      {agent.error && (
        <p role="alert" className="error">
          The chat could not answer ({agent.error.message}). Marketing continues without it.
        </p>
      )}
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          const t = text.trim();
          if (!t || busy) return;
          setText("");
          void agent.send(t).catch(() => undefined);
        }}
      >
        <label>
          Message
          <textarea name="message" rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="For example: What actually reached people last week?" />
        </label>
        <div className="row">
          <button type="submit" disabled={busy || !text.trim()}>
            {busy ? "Working…" : "Send"}
          </button>
          {agent.messages.length > 0 && (
            <button type="button" className="secondary" onClick={() => agent.newSession()} disabled={busy}>
              New conversation
            </button>
          )}
        </div>
      </form>
    </>
  );
}
