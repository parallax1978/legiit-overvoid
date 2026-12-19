/**
 * Release entry (built into one IIFE). Configuration comes from `window.overvoidTagConfig`, set before the tag runs,
 * or from the loading script's `data-endpoint` attribute.
 */
import { installTag, type TagConfig, type TagWindow } from "./tag";

const w = window as unknown as TagWindow & { overvoidTagConfig?: TagConfig };
let config: TagConfig | undefined = w.overvoidTagConfig;
if (!config) {
  const s = document.currentScript;
  const endpoint = s ? s.getAttribute("data-endpoint") : null;
  if (endpoint) config = { endpoint };
}
installTag(w, config);
