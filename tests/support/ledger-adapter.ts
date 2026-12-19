import type { ProviderAdapter, OperationSpec } from "../../src/providers/types";

const R = { summary: "test", automated: "allowed" as const, conditions: [], sources: [] };
export function ledgerAdapter() {
  const ledger: Array<{ op: string; key: string; payload: any }> = [];
  const state = { mode: "ok" as "ok" | "timeout_after_success" | "transient" | "auth" };
  const ops: OperationSpec[] = [
    { id: "test.posts.create", provider: "test", channel: "x", title: "post", spendEffect: "none", actionKinds: ["original", "reply", "requested_item", "modify_published", "cold_outreach", "follow_up"], verification: "public_fetch", isRead: false, restriction: R, endpoint: { method: "POST", url: "https://test/posts", docs: "test" } },
  ];
  const adapter: ProviderAdapter = {
    id: "test", hostKeys: ["test"], operations: ops,
    async execute(_ctx, input) {
      if (state.mode === "transient") return { outcome: "failed", failure: { class: "transient", message: "503" } };
      if (state.mode === "auth") return { outcome: "failed", failure: { class: "auth_expired", message: "401" } };
      ledger.push({ op: input.operation, key: input.actionKey, payload: input.payload });
      if (state.mode === "timeout_after_success") return { outcome: "unknown", reason: "timeout" };
      return { outcome: "submitted", externalId: `ext-${ledger.length}`, publicUrl: `https://test/p/${ledger.length}` };
    },
    async reconcile(_ctx, input) {
      const i = ledger.findIndex((l) => l.key === input.actionKey);
      if (i < 0) return { state: "not_found", evidence: {} };
      return { state: "verified", evidence: { signedOutFetch: 200 }, externalId: `ext-${i + 1}`, publicUrl: `https://test/p/${i + 1}` };
    },
  };
  return { adapter, ledger, state };
}
