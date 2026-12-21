/**
 * The model capabilities each kind of outbound work needs before it can run live, as production runs it
 * (src/engine/pipeline/produce.ts and inbound.ts): original work, newsletters, return campaigns, outreach, follow-ups,
 * changes to published content and ad launches are planned by the strategist, written by the copywriter (designer,
 * localiser), checked by the seller-rule classifier and reviewed; a reply or a requested item is classified (reply
 * classifier), written by the responder, checked by the seller-rule classifier and reviewed. Paid reductions and
 * pauses, purchases, reads and internal work have no model step, so no activity is claimed for them here.
 *
 * A capability is ready for live use when every role it covers has, among the models the owner configured, at least
 * one holding a valid certificate for the role's current instructions at the lowest tier that role's work can be
 * (src/roles/difficulty.ts minimumTier): the same test the selector applies before a live call. A demanding task for
 * which no configured model is certified waits on its own (RoleRefused no_qualified_model); it never makes the
 * capability as a whole unavailable.
 */
import type pg from "pg";
import type { ActionKind } from "../core/types";
import { all } from "../db/pool";
import { minimumTier, TIERS, tierCovers } from "./difficulty";
import { certHashesFor, currentInstructions, rolesOf } from "./harness";
import { configuredFrom } from "./select";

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
  const settings = new Map<string, unknown>((await all(c, `select key, value from ov.settings where key like 'model.%'`)).map((r) => [String(r.key), r.value]));
  for (const cap of new Set(capabilities)) {
    const models = configuredFrom(settings, cap);
    const roles = rolesOf(cap);
    if (!models.length || !roles.length) continue;
    const instructions = await currentInstructions(c, cap);
    // Per role: every certificate that would let some configured model take the role's least demanding work.
    const acceptable = new Map<string, string[]>(roles.map((r) => [r.id, []]));
    for (const m of models) {
      for (const t of TIERS) {
        const hashes = certHashesFor(cap, m, instructions, t);
        for (const r of roles) if (tierCovers(t, minimumTier(r.id))) acceptable.get(r.id)!.push(hashes[r.id]!);
      }
    }
    const every = [...acceptable.values()].flat();
    const valid = new Set((await all(c, `select cert_hash from ov.model_certificates where valid and cert_hash = any($1)`, [every])).map((r) => String(r.cert_hash)));
    if ([...acceptable.values()].every((hs) => hs.some((h) => valid.has(h)))) out.add(cap);
  }
  return out;
}
