/**
 * The scheduler's own alert, in the shape its receiver accepts. It is used when the database cannot be reached, so it
 * cannot use the database's version of the same rule (ov.alert_body, migration 0051): Slack takes `text`, Discord takes
 * `content`, any other receiver gets the full record with a readable `text`.
 */
export interface DirectAlert {
  source: string;
  path: string;
  kind: "database_unreachable" | "monitor_missing" | "test";
  state: "opened" | "closed" | "test";
  detail: Record<string, unknown>;
  at: string;
}

const TEXT = {
  database_unreachable: {
    opened: "Legiit Overvoid cannot reach its database. Nothing runs until it answers again; the scheduler keeps trying.",
    closed: "Legiit Overvoid reaches its database again and is running.",
  },
  monitor_missing: {
    opened: "Legiit Overvoid's independent monitor has stopped checking. The scheduler itself is still running.",
    closed: "Legiit Overvoid's independent monitor is checking again.",
  },
  test: { test: "Test from Legiit Overvoid: alerts will arrive here. Nothing is wrong." },
} as const satisfies Record<DirectAlert["kind"], Partial<Record<DirectAlert["state"], string>>>;

export function directAlertBody(url: string, a: DirectAlert): Record<string, unknown> {
  const text = (TEXT[a.kind] as Partial<Record<DirectAlert["state"], string>>)[a.state] ?? "";
  const host = new URL(url).hostname;
  if (host === "hooks.slack.com") return { text };
  if (/^(?:[a-z]+\.)?discord(?:app)?\.com$/.test(host)) return { content: text };
  return { ...a, text };
}
