/**
 * The model capabilities each kind of outbound work needs before it can run live, as production runs it
 * (src/engine/pipeline/produce.ts and inbound.ts): original work, newsletters, return campaigns, outreach, follow-ups,
 * changes to published content and ad launches are planned by the strategist, written by the copywriter (designer,
 * localiser), checked by the seller-rule classifier and reviewed; a reply or a requested item is classified (reply
 * classifier), written by the responder, checked by the seller-rule classifier and reviewed. Paid reductions and
 * pauses, purchases, reads and internal work have no model step, so no activity is claimed for them here.
 *
 * A capability is certified when a model is chosen for it and every role it covers has a valid certificate for that
 * model and the role's current instructions: the same test runRole() applies before a live run.
 */
import type pg from "pg";
import type { ActionKind } from "../core/types";
import { certHashesFor, currentInstructions, modelChoice } from "./harness";

const PLANNED = ["strategy", "write", "classify", "review"] as const;
const CONVERSATION = ["write", "classify", "review"] as const;

export const CAPABILITIES_BY_KIND: Partial<Record<ActionKind, readonly string[]>> = {
  original: PLANNED,
  newsletter: PLANNED,
  return_campaign: PLANNED,
  cold_outreach: PLANNED,
  follow_up: PLANNED,
  modify_published: PLANNED,
  paid_launch: PLANNED,
  reply: CONVERSATION,
  requested_item: CONVERSATION,
};

/** The capabilities, of those asked for, that are certified for live use now. */
export async function certifiedCapabilities(c: pg.PoolClient, capabilities: Iterable<string>): Promise<Set<string>> {
  const out = new Set<string>();
  for (const cap of new Set(capabilities)) {
    const choice = await modelChoice(c, cap);
    if (!choice?.modelId) continue;
    const hashes = Object.values(certHashesFor(cap, choice.modelId, await currentInstructions(c, cap)));
    if (!hashes.length) continue;
    const valid = await c.query(`select count(distinct cert_hash)::int n from ov.model_certificates where valid and cert_hash = any($1)`, [hashes]);
    if (Number(valid.rows[0].n) === new Set(hashes).size) out.add(cap);
  }
  return out;
}
