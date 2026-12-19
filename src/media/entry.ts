/**
 * The media entry a work order carries (`wo.meta.media`, `payload.media`, `payload.request.media`): what the
 * adapters read (url, type, contentType or mimeType) plus what review and audit need (dimensions, hash, size,
 * rights, the text drawn on it).
 */
export interface RightsEntry {
  /** Stable id: the rendered file's sha256, `font:…`, `kit:…` or `source:…`. Dispatch blocks any entry not licensed. */
  id: string;
  licensed: boolean;
  kind: "own_render" | "font" | "brand_kit" | "source_footage";
  holder: string;
  basis: string;
  licence?: string | null;
}

export interface CaptionSegment {
  start: number;
  end: number;
  text: string;
}

export interface MediaEntry {
  url: string;
  type: "image" | "video";
  width: number;
  height: number;
  contentType: string;
  /** Same value as contentType, under the name the YouTube adapter reads. */
  mimeType: string;
  sha256: string;
  bytes: number;
  rights: RightsEntry[];
  /** Media form id (src/media/specs.ts). */
  form: string;
  /** Media store kind and object key. */
  store: string;
  key: string;
  origin: "layout" | "text_video" | "clip";
  seconds?: number;
  hasAudio?: boolean;
  /** Every text drawn on the image or frames (layout text; for a clip, its burned-in captions are in `captions`). */
  imageText: string[];
  captions?: CaptionSegment[];
  kit: { id: string; neutralDefault: boolean };
  sourceId?: string | null;
}
