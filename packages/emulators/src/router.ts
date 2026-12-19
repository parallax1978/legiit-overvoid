/**
 * In-process fetch router for tests and simulation. Provider adapters are real code that call `ctx.fetch` with the
 * provider's documented URLs; in test and simulation that fetch is this router, which dispatches by host to an
 * emulator implementing the same API shapes. Every request is written to a ledger (what reached the "provider"
 * and whether it took effect), and faults can be injected per host and path: a timeout after the request took
 * effect, a 5xx, a 429 with a reset time, a 401, or a success the public cannot see.
 *
 * The router refuses any host it does not know, so a test can never reach the network by accident.
 */
export interface EmulatedRequest {
  method: string;
  url: URL;
  headers: Headers;
  body: any; // parsed JSON when the body is JSON, the raw string otherwise, null when empty
  rawBody: string | null;
}

export interface EmulatedResponse {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

export type EmulatorHandler = (req: EmulatedRequest) => EmulatedResponse | Promise<EmulatedResponse>;

export interface LedgerEntry {
  seq: number;
  host: string;
  method: string;
  path: string;
  query: Record<string, string>;
  body: any;
  status: number;
  /** The request changed emulator state (a write that took effect), whether or not the caller saw the response. */
  tookEffect: boolean;
  fault: FaultKind | null;
}

export type FaultKind = "timeout_after_success" | "timeout_before" | "status" | "private_success";

export interface Fault {
  host: string;
  method?: string;
  /** Path prefix or regular expression the fault applies to. */
  path?: string | RegExp;
  kind: FaultKind;
  status?: number;
  headers?: Record<string, string>;
  body?: unknown;
  /** How many matching requests the fault affects (default 1). */
  times?: number;
}

export interface Router {
  fetch: (input: string | URL, init?: RequestInit) => Promise<Response>;
  register(host: string, handler: EmulatorHandler): void;
  inject(fault: Fault): void;
  clearFaults(): void;
  ledger: LedgerEntry[];
  /** Writes that took effect on a host (optionally filtered by method and path prefix). */
  effects(host: string, method?: string, pathPrefix?: string): LedgerEntry[];
  /** Hosts flagged as "visible privately only": success is reported, the public view stays empty. */
  privateHosts: Set<string>;
}

const WRITE = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function createRouter(): Router {
  const handlers = new Map<string, EmulatorHandler>();
  const faults: Array<Fault & { left: number }> = [];
  const ledger: LedgerEntry[] = [];
  const privateHosts = new Set<string>();

  const matchFault = (host: string, method: string, path: string) => {
    const i = faults.findIndex((f) => f.left > 0 && f.host === host && (!f.method || f.method === method) && (!f.path || (typeof f.path === "string" ? path.startsWith(f.path) : f.path.test(path))));
    if (i < 0) return null;
    const f = faults[i]!;
    f.left--;
    return f;
  };

  const doFetch = async (input: string | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input));
    const method = (init.method ?? "GET").toUpperCase();
    const handler = handlers.get(url.host);
    if (!handler) throw new TypeError(`emulator router: no emulator for host ${url.host} (network is not reachable in tests)`);
    if (init.signal?.aborted) throw new DOMException("aborted", "AbortError");
    let rawBody: string | null = null;
    if (typeof init.body === "string") rawBody = init.body;
    else if (init.body instanceof URLSearchParams) rawBody = init.body.toString();
    else if (init.body != null) rawBody = String(init.body);
    let body: any = rawBody;
    try {
      body = rawBody ? JSON.parse(rawBody) : null;
    } catch {
      if (rawBody && /application\/x-www-form-urlencoded/i.test(new Headers(init.headers).get("content-type") ?? "")) body = Object.fromEntries(new URLSearchParams(rawBody));
    }
    const headers = new Headers(init.headers);
    const fault = matchFault(url.host, method, url.pathname);
    const entry: LedgerEntry = { seq: ledger.length + 1, host: url.host, method, path: url.pathname, query: Object.fromEntries(url.searchParams), body, status: 0, tookEffect: false, fault: fault?.kind ?? null };
    ledger.push(entry);

    if (fault?.kind === "timeout_before") {
      throw new DOMException("The operation timed out.", "TimeoutError");
    }
    if (fault?.kind === "status") {
      entry.status = fault.status ?? 500;
      return new Response(fault.body === undefined ? JSON.stringify({ error: `injected ${entry.status}` }) : JSON.stringify(fault.body), { status: entry.status, headers: { "content-type": "application/json", ...fault.headers } });
    }
    const res = await handler({ method, url, headers, body, rawBody });
    entry.status = res.status;
    entry.tookEffect = WRITE.has(method) && res.status >= 200 && res.status < 300;
    if (fault?.kind === "timeout_after_success") {
      // The emulator applied the write; the caller never sees the response.
      throw new DOMException("The operation timed out.", "TimeoutError");
    }
    if (fault?.kind === "private_success") privateHosts.add(url.host);
    const text = res.body === undefined ? "" : typeof res.body === "string" ? res.body : JSON.stringify(res.body);
    return new Response(text, { status: res.status, headers: { ...(typeof res.body === "string" ? {} : { "content-type": "application/json" }), ...res.headers } });
  };

  return {
    fetch: doFetch,
    register: (host, handler) => void handlers.set(host, handler),
    inject: (f) => void faults.push({ ...f, left: f.times ?? 1 }),
    clearFaults: () => void faults.splice(0, faults.length),
    ledger,
    effects: (host, method, prefix) => ledger.filter((e) => e.host === host && e.tookEffect && (!method || e.method === method) && (!prefix || e.path.startsWith(prefix))),
    privateHosts,
  };
}

/** Small helpers for emulators. */
export const json = (status: number, body: unknown, headers: Record<string, string> = {}): EmulatedResponse => ({ status, body, headers });
export const bearer = (req: EmulatedRequest): string | null => /^Bearer\s+(.+)$/i.exec(req.headers.get("authorization") ?? "")?.[1] ?? null;
