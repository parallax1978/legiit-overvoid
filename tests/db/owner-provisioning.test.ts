/**
 * The owner and the first sign-in on a real deployment. The deploy records the owner once from OV_OWNER_EMAIL and
 * never changes it (OD-16: only Chris lifts or restores reviews A and B, and only the owner invites staff). A sign-in
 * link, which creates the person's Supabase account on first use, goes only to an invited, active person.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { harness, type Harness } from "../support/harness";
import { coreHandlers } from "../../src/engine/handlers";
import { provisionOwner } from "../../src/deploy/deploy";
import { DeployRefused } from "../../src/deploy/types";
import { isInvited } from "../../src/web/session";

let h: Harness;
let c: pg.PoolClient;
beforeAll(async () => {
  h = await harness({ adapters: [], handlers: coreHandlers, model: null });
  c = await h.t.su.connect();
}, 120_000);
afterAll(async () => {
  c?.release();
  await h?.close();
});

const owners = () => h.su(`select u.email, u.is_owner, coalesce(array_agg(r.role) filter (where r.role is not null), '{}') roles from ov.users u left join ov.user_roles r on r.user_id = u.id where u.is_owner group by u.id`);

describe("the owner", () => {
  it("is missing until the setting names one, and a malformed address is refused", async () => {
    expect(await provisionOwner(c as unknown as pg.Client, null)).toBe("missing");
    expect(await provisionOwner(c as unknown as pg.Client, "  ")).toBe("missing");
    await expect(provisionOwner(c as unknown as pg.Client, "not an address")).rejects.toBeInstanceOf(DeployRefused);
    expect(await owners()).toEqual([]);
    expect(await isInvited(h.deps.db, "owner@example.test")).toBe(false);
  });

  it("is recorded once with the owner role, can then be sent a sign-in link, and is never changed by a later deploy", async () => {
    expect(await provisionOwner(c as unknown as pg.Client, "owner@example.test")).toBe("added");
    expect(await owners()).toEqual([{ email: "owner@example.test", is_owner: true, roles: ["owner"] }]);
    expect(await isInvited(h.deps.db, "Owner@Example.test")).toBe(true);
    expect(await provisionOwner(c as unknown as pg.Client, "owner@example.test")).toBe("present");
    expect(await provisionOwner(c as unknown as pg.Client, "someone-else@example.test")).toBe("different");
    expect(await provisionOwner(c as unknown as pg.Client, null)).toBe("present");
    expect(await owners()).toEqual([{ email: "owner@example.test", is_owner: true, roles: ["owner"] }]);
  });

  it("an address nobody invited, or a deactivated person, is never sent a link", async () => {
    expect(await isInvited(h.deps.db, "stranger@example.test")).toBe(false);
    await h.su(`insert into ov.users (email, display_name, active) values ('former@example.test', 'Former', false)`);
    expect(await isInvited(h.deps.db, "former@example.test")).toBe(false);
    expect(await isInvited(h.deps.db, "")).toBe(false);
  });
});
