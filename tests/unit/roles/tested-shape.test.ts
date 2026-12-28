import { describe, expect, it } from "vitest";
import { toolsHash } from "../../../src/roles/harness";
import { ROLE_SPECS } from "../../../src/roles/specs";

/**
 * What each role's model test covered besides its instructions: the tools it may call, the shape of its input and its
 * output, and the version of its checks. A model's certificate holds for exactly these (certHashFor in
 * src/roles/select.ts), so a change to any of them ends the certificate and the capability's whole test is paid again
 * at the next deploy. Schemas are shared between roles: a field added for one role's sake changes every role that
 * uses the schema (D-092: a field meant for the writer would have ended the strategist's certificate as well).
 *
 * This table fails first. When a change is meant, record the new value here in the same change, and say in the
 * decision record which capability is tested again and why.
 */
const TESTED: Record<string, string> = {
  extractor: "41d504d28983477a extractor/2", // extract
  seller_rule_classifier: "0e1993ad85776db9 seller-classifier/1", // classify
  reply_classifier: "9a2ea00e76db7c48 reply-classifier/1", // classify
  strategist: "b1203cbe147559d4 strategist/2", // strategy
  cmo: "2593fc80ae294f39 cmo/1", // strategy
  planner: "fda0fcf88625fb3d planner/1", // strategy
  proposer: "05a21992b87ad9ab proposer/1", // strategy: only writes plans, asked without a test (D-123)
  copywriter: "50c3e8a1e495de80 copywriter/10", // write
  designer: "3e94b07333353aa0 designer/2", // write
  localiser: "944e55760f8d5b94 localiser/1", // write
  analyst: "2b262ab619f209a2 analyst/1", // analyse
  reviewer: "1f3d4c0709b00ba9 reviewer/1", // review
  editor: "7aa5c9d914ba6d22 editor/1", // editorial
  responder: "d57af2d7fb57d3d6 responder/4", // write
};

describe("the shape each role's model test covered", () => {
  it("is unchanged, or the change is recorded here on purpose", () => {
    const specs = Object.values(ROLE_SPECS) as Array<Parameters<typeof toolsHash>[0] & { id: string; validatorsVersion: string }>;
    const now = Object.fromEntries(specs.map((s) => [s.id, `${toolsHash(s).slice(0, 16)} ${s.validatorsVersion}`]));
    for (const [id, value] of Object.entries(now)) {
      expect(value, `${id}: its tools, the shape of its input or output, or its checks changed, so its capability's model test is paid again at the next deploy. If that is meant, record ${JSON.stringify(value)} for it in this table.`).toBe(TESTED[id]);
    }
    expect(Object.keys(TESTED).sort()).toEqual(Object.keys(now).sort());
  });
});
