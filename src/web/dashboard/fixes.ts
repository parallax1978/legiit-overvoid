/**
 * Where a problem is fixed: the exact screen for each kind of recorded problem, and its instruction in the words of
 * the dashboard. The record itself is not changed.
 */
export interface Fix {
  text: string | null;
  link: { href: string; label: string } | null;
}

const MODELS = { href: "/accounts/ai#choices", label: "Choose models" };
const SOURCES = { href: "/opportunities?view=sources", label: "See the sources" };
const CAMPAIGNS = { href: "/spending#running", label: "See the campaigns" };

/** Models are chosen on the dashboard; the model check itself still names the older deploy setting. */
const MODEL_TEXT: Record<string, string> = {
  model_gate_no_candidates: "Choose the models under Accounts → AI providers and models, then start the test there. A test is paid from your AI credit, so none starts by itself.",
  model_gate_failed: "Add another model for this kind of work under Accounts → AI providers and models, then start the test there. A test is paid from your AI credit, so none starts by itself.",
};

export function fixFor(kind: string, scope: string, recorded: string | null): Fix {
  const [what, ...rest] = scope.split(":");
  const id = rest.join(":");
  const account = (a: string) => ({ href: `/accounts?account=${encodeURIComponent(a)}`, label: "Open the account" });
  const text = MODEL_TEXT[kind] ?? (recorded ? recorded.replace(/ \(setting [a-z_.]+\)/g, "") : null);
  const link = (): Fix["link"] => {
    switch (kind) {
      case "model_gate_no_candidates":
      case "model_gate_failed":
      case "model_gate_unavailable":
        return MODELS;
      case "capability":
        return what === "reply" ? account(id) : MODELS;
      case "setup_setting":
        return { href: "/accounts/ai#panel", label: "Choose the model" };
      case "outreach_sender_identity":
        return { href: "/settings/brand", label: "Enter the sender" };
      case "connection":
      case "paid_setup":
        return account(id);
      case "connection_reconnect":
        return { href: `/accounts?connection=${encodeURIComponent(id)}`, label: "Reconnect" };
      case "email_audience":
      case "push_audience":
      case "source_setup":
      case "credits":
        return { href: "/accounts", label: "Open Accounts" };
      case "source_failing":
      case "configuration":
        return SOURCES;
      case "paid_launch":
      case "paid_monitor":
      case "paid_cap_drift":
      case "paid_stop_unavailable":
      case "paid_pause":
        return CAMPAIGNS;
      case "destinations_failing":
        return { href: "/settings/developers", label: "See the tickets" };
      case "usage_outlier":
        return { href: "/settings/diagnostics", label: "Release it" };
      case "model_gate_needs_credit":
      case "low_balance":
        // Credit is bought at the provider, by the owner alone; this screen shows what it is being spent on.
        return { href: "/spending#by-model", label: "See AI cost" };
      default:
        return null;
    }
  };
  return { text, link: link() };
}
