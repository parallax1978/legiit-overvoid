/**
 * The services legiit.com lists reach the match from the sitemap source's own state (D-067): what a family plans with
 * carries their names, a later reading replaces them, and with no reading there is nothing to rely on.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { freshDb, type TestDb } from "../support/db";
import { familyContext } from "@/engine/pipeline/context";
import { offersService } from "@/families/kit";
import { encodeServices } from "@/legiit/listed-services";

let t: TestDb;
beforeAll(async () => void (t = await freshDb()));
afterAll(async () => t?.drop());

const NOW = new Date("2026-12-23T03:00:00Z");
const FILE = "https://legiit.com/services.xml";
const urls = (...names: string[]) => names.map((n) => `https://legiit.com/seller/${n}`);
const state = (at: string, names: string[]) => ({ children: { [FILE]: { urls: "", count: names.length, services: encodeServices(urls(...names)), servicesAt: at }, "https://legiit.com/categories.xml": { urls: "", count: 1 } } });

it("carries the names of the last reading into what families plan with", async () => {
  const c = await t.su.connect();
  try {
    await c.query(`insert into ov.facts (key, value, status, verified_at) values ('category:seo', $1, 'verified', $2)`, [{ name: "seo", level: "category", url: "https://legiit.com/categories/seo" }, NOW]);
    expect((await familyContext(c, NOW)).servicesListed).toEqual([]);
    await c.query(`insert into ov.sources (id, family, kind, config, cursor, active) values ('03-product-marketing:legiit.sitemap', '03-product-marketing', 'legiit.sitemap', '{}', $1, true)`, [state("2026-12-23T02:00:00.000Z", ["convert-figma-to-html-1797417952"])]);
    const first = await familyContext(c, NOW);
    expect(first.servicesListed).toEqual(["convert figma to html"]);
    expect(offersService(first, "Figma to HTML conversion")).toBe(true);
    expect(offersService(first, "Excel automation for weekly reports")).toBe(false);
    await c.query(`update ov.sources set cursor = $1 where kind = 'legiit.sitemap'`, [state("2026-12-23T03:00:00.000Z", ["excel-reports-automation"])]);
    const second = await familyContext(c, NOW);
    expect(second.servicesListed).toEqual(["excel reports automation"]);
    expect(offersService(second, "Excel automation for weekly reports")).toBe(true);
  } finally {
    c.release();
  }
});
