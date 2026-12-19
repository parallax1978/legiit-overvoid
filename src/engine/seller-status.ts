/**
 * Seller status of named recipients, read from the first-party record that set it (OD-12).
 *
 * Seller-only work to named people (a share pack sent to an existing seller, family 18) goes only to recipients whose
 * contact record shows them as verified existing Legiit sellers, and only where that status came from a first-party
 * Legiit record: the seller list recorded on an email account's grant (`list:` basis, contacts-sync.ts) or Legiit's
 * catalog feed (`catalog:` basis, sources.ts LEGIIT_CATALOG). The audience gate and the send gate both read it at
 * that moment, so a seller the record no longer shows is skipped, and nothing a plan or a model carried can widen it.
 */
import type pg from "pg";
import { all } from "../db/pool";
import type { SellerStatus } from "../core/types";

export const FIRST_PARTY_SELLER_SOURCES = ["list:", "catalog:"] as const;

export function firstPartySellerBasis(source: unknown): boolean {
  return typeof source === "string" && FIRST_PARTY_SELLER_SOURCES.some((p) => source.startsWith(p));
}

export interface NamedSellerStatus {
  recipients: Array<{ id: string; sellerStatus: SellerStatus }>;
  verification: { source: "first_party_seller_record" | "none"; verifiedAt?: string; allMembersVerified: boolean };
}

export async function namedSellerStatus(c: pg.PoolClient, recipients: ReadonlyArray<{ id: string; address?: string | null }>): Promise<NamedSellerStatus> {
  const addrs = recipients.map((r) => String(r.address ?? r.id).trim().toLowerCase());
  const rows = addrs.length ? await all(c, `select lower(coalesce(email, handle)) as addr, seller_status, status_basis from ov_contacts.contacts where lower(coalesce(email, handle)) = any($1)`, [addrs]) : [];
  const by = new Map(rows.map((r) => [String(r.addr), r]));
  const out = recipients.map((r, i) => {
    const row = by.get(addrs[i]!);
    const verified = row?.seller_status === "verified_existing_seller" && firstPartySellerBasis(row.status_basis?.seller?.source);
    const sellerStatus: SellerStatus = verified ? "verified_existing_seller" : row?.seller_status === "not_seller" ? "not_seller" : "unknown";
    return { id: r.id, sellerStatus };
  });
  const allVerified = out.length > 0 && out.every((x) => x.sellerStatus === "verified_existing_seller");
  const at = rows
    .map((r) => r.status_basis?.seller?.at)
    .filter((x): x is string => typeof x === "string")
    .sort()[0];
  return { recipients: out, verification: { source: allVerified ? "first_party_seller_record" : "none", ...(at ? { verifiedAt: at } : {}), allMembersVerified: allVerified } };
}
