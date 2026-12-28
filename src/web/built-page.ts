/** Pictures of a page an agent built, put into the page itself for a private preview (they have no public address yet). */
import type pg from "pg";
import type { Deps } from "../engine/deps";
import { all } from "../db/pool";

export type Picture = { id: string; entry: { key: string; contentType: string } };

export async function picturesOf(c: pg.PoolClient, html: string): Promise<Picture[]> {
  const ids = [...new Set([...html.matchAll(/image:([0-9a-f-]{36})/g)].map((m) => m[1]!))];
  return ids.length ? all<Picture>(c, `select id, entry from ov.agent_images where id = any($1::uuid[])`, [ids]) : [];
}

export async function withPictures(deps: Deps, html: string, pictures: Picture[]): Promise<string> {
  let out = html;
  for (const i of pictures) {
    const body = await deps.media?.store?.get(i.entry.key);
    if (body) out = out.replaceAll(`image:${i.id}`, `data:${i.entry.contentType};base64,${body.toString("base64")}`);
  }
  return out;
}
