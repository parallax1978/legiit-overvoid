/**
 * Connection and credential interfaces. Provider tokens and keys live in a secret store (Supabase Vault is the
 * reference); the database keeps only a reference name. Nothing here logs, returns to the browser or prints a value.
 */

import type pg from "pg";

/** Where secret values live. `ref` is an opaque name stored in ov.connections.secret_ref. */
export interface SecretStore {
  readonly kind: string;
  put(ref: string, value: string, description?: string): Promise<void>;
  get(ref: string): Promise<string | null>;
  delete(ref: string): Promise<void>;
  /** The same store inside an open transaction, so a secret is written or removed together with the rows that name it
   * (a store kept outside the database ignores the transaction). */
  within(c: pg.PoolClient): SecretStore;
}

/**
 * Resolves a credential key for a provider call: an account id, an app-level key such as "app:microsoftads", or a
 * secondary key such as "<accountId>:x-domain". Returns null when there is no usable credential; the adapter then
 * reports the operation as needing a connection and the work waits, while everything else continues.
 */
export type CredentialResolver = (key: string) => Promise<string | null>;

/** Until connections are set up, every key resolves to null. */
export const noCredentials: CredentialResolver = async () => null;
