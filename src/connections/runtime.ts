/**
 * Production wiring for connections. src/runtime/wiring.ts registers `connectionsCredentialFactory`, so every
 * adapter's `ctx.credential(key)` resolves through the vault-backed resolver. This module must not import wiring
 * (wiring imports it).
 */
import type { CredentialResolver } from "./types";
import { createCredentialResolver } from "./resolver";
import { defaultPorts, type PortDeps } from "./watch";

export function connectionsCredentialFactory(d: PortDeps): CredentialResolver {
  return createCredentialResolver(defaultPorts(d));
}
