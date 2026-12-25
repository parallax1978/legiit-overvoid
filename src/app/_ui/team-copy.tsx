"use client";
/** Copies an assignment as plain text for Slack. It only fills the clipboard: nothing is posted or sent anywhere. */
import { useRef, useState } from "react";
import { Icon } from "./icons";

export function CopyForSlack({ text, title, className = "btn btn-primary" }: { text: string; title: string; className?: string }) {
  const [state, set] = useState<"idle" | "done" | "manual">("idle");
  const box = useRef<HTMLTextAreaElement>(null);
  return (
    <>
      <button
        type="button"
        className={className}
        aria-label={`Copy for Slack: ${title}`}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            set("done");
            setTimeout(() => set("idle"), 2500);
          } catch {
            // No clipboard access: show the text selected, so the person can copy it by hand.
            set("manual");
            requestAnimationFrame(() => box.current?.select());
          }
        }}
      >
        <Icon name={state === "done" ? "check" : "copy"} size={17} /> <span aria-live="polite">{state === "done" ? "Copied" : "Copy for Slack"}</span>
      </button>
      {state === "manual" && (
        <label className="field team-copy-manual">
          <span className="label">Your browser did not allow copying. Select this text and copy it.</span>
          <textarea ref={box} readOnly rows={12} value={text} />
        </label>
      )}
    </>
  );
}
