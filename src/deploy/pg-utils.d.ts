/** node-postgres's own value preparation and literal escaping (pg/lib/utils.js, exported by its package map). */
declare module "pg/lib/utils.js" {
  const utils: { escapeLiteral(v: string): string; prepareValue(v: unknown): unknown };
  export default utils;
}
