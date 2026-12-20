// Simulation stays isolated (OD-23, plan section 9 item 18, migration 0033): once the database is production, every
// table that carries an evidence class refuses simulated and sandbox rows, on insert and on relabelling. A table that
// gains the column without the trigger fails here.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { freshDb, type TestDb } from "../support/db";

let t: TestDb;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(async () => {
  await t?.drop();
});

describe("production evidence guard (OD-23)", () => {
  it("covers every table that carries an evidence class", async () => {
    const cols = (await t.su.query(`select table_name from information_schema.columns c join information_schema.tables tb using (table_schema, table_name) where c.table_schema = 'ov' and c.column_name = 'evidence_class' and tb.table_type = 'BASE TABLE' order by 1`)).rows.map((r) => r.table_name);
    const guarded = (await t.su.query(`select c.relname from pg_trigger g join pg_class c on c.oid = g.tgrelid join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'ov' and g.tgname = 'production_evidence' order by 1`)).rows.map((r) => r.relname);
    expect(cols.length).toBeGreaterThan(10);
    expect(guarded).toEqual(cols);
  });

  it("outside production every class is accepted; in production simulated and sandbox rows are refused and live and assisted ones kept", async () => {
    await t.su.query(`insert into ov.env_identity (id, name, target_kind, project_ref) values (1, 'test', 'emulator', $1) on conflict (id) do nothing`, [t.name]);
    await t.su.query(`insert into ov.sources (id, family, kind, channel) values ('s1', '02-research-listening', 'x.search', 'x')`);
    const signal = (id: string, cls: string) => t.su.query(`insert into ov.signals (source_id, external_id, observed_at, payload, hash, evidence_class) values ('s1', $1, now(), '{}', $1, $2)`, [id, cls]);
    await signal("before-sim", "simulated");
    await t.su.query(`update ov.env_identity set name = 'production', target_kind = 'real'`);
    await expect(signal("sim", "simulated")).rejects.toThrow(/production database accepts no simulated evidence \(ov\.signals\)/);
    await expect(signal("sbx", "sandbox")).rejects.toThrow(/production/);
    await signal("live", "live");
    await signal("assisted", "assisted");
    await expect(t.su.query(`update ov.signals set evidence_class = 'sandbox' where external_id = 'live'`)).rejects.toThrow(/production/);
    // A row written before the switch is left as it is; other columns of it can still change.
    await t.su.query(`update ov.signals set payload = '{"seen": true}' where external_id = 'before-sim'`);
    expect((await t.su.query(`select external_id, evidence_class from ov.signals order by external_id`)).rows).toEqual([
      { external_id: "assisted", evidence_class: "assisted" },
      { external_id: "before-sim", evidence_class: "simulated" },
      { external_id: "live", evidence_class: "live" },
    ]);
  });
});
