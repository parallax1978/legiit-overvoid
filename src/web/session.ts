/**
 * Dashboard sessions. Sign-in is invite-only (plan section 9, item 17): an authentication provider proves who the
 * person is; ov.users decides whether they have a session and which roles they hold. Every dashboard write runs as
 * the ov_web database role with the actor recorded, so row-level security, owner-only controls and the audit trail
 * see a real person on the dashboard, never a job, the chat or a deploy.
 */
import type pg from "pg";
import type { Db } from "../db/pool";
import { one } from "../db/pool";
import type { Role } from "../core/types";

/** What an authentication provider proves about the person making the request. */
export interface AuthIdentity {
  /** The provider's own user id (for the audit trail). */
  authUserId: string;
  email: string;
  /** Authenticator assurance: "aal2" once a second sign-in step was completed in this session. */
  aal: "aal1" | "aal2";
}

/** One provider adapter per authentication service. Supabase Auth is the reference (src/web/auth-supabase.ts). */
export interface AuthPort {
  readonly kind: string;
  identity(): Promise<AuthIdentity | null>;
}

export interface WebSession {
  userId: string;
  email: string;
  displayName: string;
  roles: Role[];
  isOwner: boolean;
  /** A second sign-in step was completed in this session (required for purchase approvals). */
  stepUp: boolean;
  authUserId: string;
  /**
   * Where the person is acting: the dashboard (default) or the CMO chat. The database accepts chat writes only for
   * pause controls, shared instructions and directions; every decision, review switch and grant needs the dashboard.
   */
  via?: "dashboard" | "chat";
}

export class AuthRequired extends Error {
  readonly status = 401;
  constructor() {
    super("sign-in required");
  }
}

export class Forbidden extends Error {
  readonly status = 403;
}

export class StepUpRequired extends Error {
  readonly status = 403;
  constructor() {
    super("this decision needs the second sign-in step");
  }
}

/** Whether an address belongs to an invited, active person: the only addresses a sign-in link is ever sent to. */
export async function isInvited(db: Db, email: string): Promise<boolean> {
  if (!email) return false;
  return !!(await db.tx("ov_web", (c) => one(c, `select id from ov.web_user_for_email($1)`, [email])));
}

/** Map a verified identity to an invited, active person. Unknown or deactivated people get no session. */
export async function resolveSession(db: Db, id: AuthIdentity | null): Promise<WebSession | null> {
  if (!id || !id.email) return null;
  const row = await db.tx("ov_web", (c) => one<{ id: string; email: string; display_name: string; is_owner: boolean; roles: Role[] }>(c, `select * from ov.web_user_for_email($1)`, [id.email]));
  if (!row) return null;
  const session: WebSession = {
    userId: row.id,
    email: row.email,
    displayName: row.display_name,
    roles: row.roles ?? [],
    isOwner: row.is_owner && (row.roles ?? []).includes("owner"),
    stepUp: id.aal === "aal2",
    authUserId: id.authUserId,
  };
  if (session.stepUp) await db.tx("ov_web", (c) => c.query(`select ov.web_note_mfa($1)`, [session.userId]), actorSettings(session));
  return session;
}

/** Transaction settings that identify a person and where they are acting (dashboard or chat). */
export function actorSettings(s: WebSession): Record<string, string> {
  return { "ov.actor_user_id": s.userId, "ov.actor_via": s.via ?? "dashboard" };
}

/** Run a dashboard read or write as this person. */
export function webTx<T>(db: Db, s: WebSession, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  return db.tx("ov_web", fn, actorSettings(s));
}

export function hasAnyRole(s: WebSession, roles: ReadonlyArray<Role>): boolean {
  return s.roles.some((r) => roles.includes(r));
}

export function requireSession(s: WebSession | null): WebSession {
  if (!s) throw new AuthRequired();
  return s;
}

/** The person must hold one of these roles. The owner holds every staff authority except where a rule says otherwise. */
export function requireRole(s: WebSession | null, roles: ReadonlyArray<Role>): WebSession {
  const x = requireSession(s);
  if (!hasAnyRole(x, roles) && !(x.isOwner && x.roles.includes("owner"))) throw new Forbidden(`needs one of: ${roles.join(", ")}`);
  return x;
}

/** Owner-only actions (review controls, priorities, the owner's own approvals under rule C). */
export function requireOwner(s: WebSession | null): WebSession {
  const x = requireSession(s);
  if (!x.isOwner) throw new Forbidden("only the owner can do this");
  return x;
}

export function requireStepUp(s: WebSession): WebSession {
  if (!s.stepUp) throw new StepUpRequired();
  return s;
}

/** A static port for tests: the identity is fixed by the test, never read from a request. */
export function staticAuthPort(identity: AuthIdentity | null): AuthPort {
  return { kind: "static", identity: async () => identity };
}
