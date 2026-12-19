/**
 * QR codes for short links (brief: "short links and scannable QR codes when applicable"; events family and media
 * pipeline). The code encodes the short link, never the long tracked URL, so it stays small and its scans are
 * counted by the redirect like any other click.
 *
 * Error correction defaults to M (about 15% of the symbol recoverable), the `qrcode` package's own default; a caller
 * that places a logo over the code asks for a higher level. The quiet zone is four modules, the width the QR standard
 * (ISO/IEC 18004) specifies and the package's default margin.
 */
import QRCode from "qrcode";
import { normalizeCode, shortLinkBase, shortLinkUrl } from "./codes";

export interface LinkQr {
  png: Buffer;
  svg: string;
  url: string;
}

export interface QrOptions {
  /** Settings to read the short-link base from (OV_SHORT_LINK_BASE, else OV_PUBLIC_URL). Defaults to process.env. */
  env?: Record<string, string | undefined>;
  errorCorrectionLevel?: "L" | "M" | "Q" | "H";
  /** PNG width in pixels; by default the package's own module scale. */
  width?: number;
}

export async function qrForLink(code: string, opts: QrOptions = {}): Promise<LinkQr> {
  const canonical = normalizeCode(code);
  if (!canonical) throw new Error(`not a short-link code: ${code}`);
  const base = shortLinkBase(opts.env ?? process.env);
  if (!base) throw new Error("OV_SHORT_LINK_BASE or OV_PUBLIC_URL must be set to make a QR code for a short link");
  const url = shortLinkUrl(base, canonical);
  const errorCorrectionLevel = opts.errorCorrectionLevel ?? "M";
  const png = await QRCode.toBuffer(url, { type: "png", errorCorrectionLevel, margin: 4, ...(opts.width ? { width: opts.width } : {}) });
  const svg = await QRCode.toString(url, { type: "svg", errorCorrectionLevel, margin: 4 });
  return { png, svg, url };
}
