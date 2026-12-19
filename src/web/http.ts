import { NextResponse } from "next/server";

/**
 * A 303 to a path on this site. The Location is relative, so the browser stays on the host it used (behind a proxy
 * or on a loopback address the server may not know its public name).
 */
export function seeOther(path: string): NextResponse {
  return new NextResponse(null, { status: 303, headers: { Location: path.startsWith("/") && !path.startsWith("//") ? path : "/" } });
}
