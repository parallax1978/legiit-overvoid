/**
 * Which host the request proxy treats as the public marketing site. The address is an integration setting the owner
 * can enter on the dashboard, so it can change without a deploy. The dashboard's own address never needs the answer:
 * the database is asked only for a request that arrives on some other host.
 */
import { runtime } from "../runtime/wiring";
import { marketingHost } from "./config";

export async function servedMarketingHost(host: string | null, env: Record<string, string | undefined> = process.env): Promise<string | null> {
  if (!host) return null;
  const own = [env.OV_PUBLIC_URL, env.VERCEL_URL && `https://${env.VERCEL_URL}`].flatMap((u) => {
    try {
      return u ? [new URL(u).host] : [];
    } catch {
      return [];
    }
  });
  if (own.includes(host)) return null;
  if (!env.OV_DATABASE_URL) return marketingHost(env);
  try {
    return marketingHost((await runtime()).settings ?? env);
  } catch {
    return null; // the database is down: nothing on the marketing site can be served without it either
  }
}
