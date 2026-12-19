/**
 * Secret stores. Supabase Vault is the reference: values are written and read only through the SECURITY DEFINER
 * functions of migration 0012 (ov.secret_put / ov.secret_get / ov.secret_delete), which accept names under `ov/`
 * only (reads also reach an active alert destination's URL). Reads are granted to the worker role alone; the dashboard role may store and delete but never read back.
 * The in-memory store is for tests.
 *
 * Reference names carry only kinds and uuids (`ov/conn/<uuid>/access`), never account names or values.
 */
import type pg from "pg";
import type { Db, DbRole } from "../db/pool";
import type { SecretStore } from "./types";
import { ConnectNotConfigured } from "./config";

const REF = /^ov\/[a-z]+\/[0-9a-f-]{36}(\/[a-z_]+)?$/;

export const secretRefs = {
  access: (connectionId: string) => `ov/conn/${connectionId}/access`,
  refresh: (connectionId: string) => `ov/conn/${connectionId}/refresh`,
  apiKey: (connectionId: string) => `ov/conn/${connectionId}/key`,
  account: (credentialId: string) => `ov/cred/${credentialId}`,
  app: (id: string) => `ov/app/${id}`,
};

export function assertRef(ref: string): void {
  if (!REF.test(ref)) throw new Error("secret reference is not an ov/ name");
}

/**
 * Reads also reach an alert destination's URL, whose vault name 0004 keeps in ov.alert_destinations.secret_ref.
 * The database decides: ov.secret_get returns such a name only while an active destination references it.
 */
const READABLE = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,199}$/;
function assertReadable(ref: string): void {
  if (!REF.test(ref) && !READABLE.test(ref)) throw new Error("secret reference is not a readable name");
}

function onClient(c: pg.PoolClient): Omit<SecretStore, "within" | "kind"> {
  return {
    async put(ref, value, description = "") {
      assertRef(ref);
      try {
        await c.query(`select ov.secret_put($1, $2, $3)`, [ref, value, description]);
      } catch (e) {
        // 42883: the vault functions are not installed (no Vault on this database); say so instead of failing obscurely.
        if ((e as { code?: string }).code === "42883") throw new ConnectNotConfigured("This database has no vault, so nothing was stored. Enable Supabase Vault, then run select ov.install_vault_access().");
        throw e;
      }
    },
    async get(ref) {
      assertReadable(ref);
      const r = await c.query(`select ov.secret_get($1) as v`, [ref]);
      return (r.rows[0]?.v as string | null) ?? null;
    },
    async delete(ref) {
      assertRef(ref);
      await c.query(`select ov.secret_delete($1)`, [ref]);
    },
  };
}

/** Supabase Vault through the migration's functions. Calls outside a transaction run as `role` (workers by default). */
export function vaultSecretStore(db: Pick<Db, "tx">, role: DbRole = "ov_app"): SecretStore {
  const store: SecretStore = {
    kind: "supabase_vault",
    put: (ref, value, description) => db.tx(role, (c) => onClient(c).put(ref, value, description)),
    get: (ref) => db.tx(role, (c) => onClient(c).get(ref)),
    delete: (ref) => db.tx(role, (c) => onClient(c).delete(ref)),
    within: (c) => ({ kind: "supabase_vault", ...onClient(c), within: (c2) => store.within(c2) }),
  };
  return store;
}

/** Test store. Values stay in this process; `peek` lets tests check that a value was stored or removed. */
export function memorySecretStore(): SecretStore & { peek(ref: string): string | undefined; size(): number } {
  const m = new Map<string, string>();
  const store = {
    kind: "memory",
    async put(ref: string, value: string) {
      assertRef(ref);
      if (!value) throw new Error("empty secret");
      m.set(ref, value);
    },
    async get(ref: string) {
      assertReadable(ref);
      return m.get(ref) ?? null;
    },
    async delete(ref: string) {
      assertRef(ref);
      m.delete(ref);
    },
    within: () => store,
    peek: (ref: string) => m.get(ref),
    size: () => m.size,
  };
  return store;
}
