"use client";
/**
 * The optional CMO chat (brief section 8). It talks to the eve agent mounted on this origin, signed in by the same
 * dashboard session cookie, and can only read, record a direction, or pause and resume. Decisions, purchases and the
 * review switches stay on their own screens; the chat's tools cannot reach them.
 */
import { useEffect, useRef, useState } from "react";
import { useEveAgent, type EveMessage } from "eve/react";
import { Icon } from "./icons";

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

const ASK = ["What happened in the last 24 hours?", "Why is nothing being published?", "What did you find that buyers need?", "What did it cost this week?"];

function Message({ m }: { m: EveMessage }) {
  return (
    <li className={`chat-${m.role}`}>
      <span className="visually-hidden">{m.role === "user" ? "You:" : "Overvoid:"}</span>
      {m.parts.map((p, i) => {
        if (p.type === "text") return <p key={p.id ?? i}>{p.text}</p>;
        if (p.type === "tool" && !p.hidden)
          return (
            <p key={p.callId} className="chat-tool small muted">
              <Icon name="check" size={14} /> {(TOOL_LABEL[p.name] ?? p.name).replace(/^./, (x) => x.toUpperCase())}
            </p>
          );
        return null;
      })}
      {m.metadata?.status === "failed" && <p className="bad">Not sent.</p>}
    </li>
  );
}

export function CmoChat() {
  const agent = useEveAgent({ credentials: "same-origin" });
  const [text, setText] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const busy = agent.status !== "idle";
  const send = (t: string) => {
    if (!t.trim() || busy) return;
    setText("");
    void agent.send(t.trim()).catch(() => undefined);
  };
  useEffect(() => {
    if (agent.messages.length) end.current?.scrollIntoView({ block: "nearest" });
  }, [agent.messages]);
  return (
    <div className="chat-panel card">
      <div className="chat-scroll">
        {agent.messages.length === 0 ? (
          <div className="empty">
            <b className="strong">Ask about anything Overvoid is doing</b>
            <p>It answers from the same records as these screens.</p>
            <ul className="chat-asks">
              {ASK.map((q) => (
                <li key={q}>
                  <button type="button" className="btn btn-sm" onClick={() => send(q)} disabled={busy}>
                    {q}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <ol className="chat" aria-live="polite" aria-label="Conversation">
            {agent.messages.map((m) => (
              <Message key={m.id} m={m} />
            ))}
          </ol>
        )}
        {busy && (
          <p className="muted small" role="status">
            Working on it…
          </p>
        )}
        {agent.error && (
          <p role="alert" className="notice notice-bad">
            The chat could not answer ({agent.error.message}). Marketing continues without it.
          </p>
        )}
        <div ref={end} />
      </div>
      <form
        className="chat-form"
        onSubmit={(e) => {
          e.preventDefault();
          send(text);
        }}
      >
        <label className="label visually-hidden" htmlFor="chat-message">
          Message
        </label>
        <textarea
          id="chat-message"
          name="message"
          rows={2}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send(text);
            }
          }}
          placeholder="Ask a question or give a direction"
        />
        <div className="row">
          {agent.messages.length > 0 && (
            <button type="button" className="btn btn-quiet" onClick={() => agent.newSession()} disabled={busy}>
              New conversation
            </button>
          )}
          <button type="submit" className="btn btn-primary" disabled={busy || !text.trim()}>
            <Icon name="send" size={17} /> {busy ? "Working…" : "Send"}
          </button>
        </div>
      </form>
    </div>
  );
}
