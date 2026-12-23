/** One outline icon set for the whole dashboard: 24-unit grid, 1.75 stroke, drawn in the current text colour. */
import { BRAND_ICONS } from "./brand-icons";

const PATHS = {
  overview: "M4 4h6v7H4zM14 4h6v4h-6zM14 12h6v8h-6zM4 15h6v5H4z",
  inbox: "M4 13l2.5-8h11L20 13v6H4zM4 13h4.5l1.5 2.5h4l1.5-2.5H20",
  compass: "M12 3a9 9 0 100 18 9 9 0 000-18zM15.5 8.5l-2 5-5 2 2-5z",
  file: "M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6",
  pulse: "M3 12h4l2.5-7 5 14 2.5-7h4",
  bars: "M5 20V11M12 20V4M19 20v-6",
  bulb: "M9 18h6M10 21h4M12 3a6 6 0 00-3.6 10.8c.7.6 1.1 1.300 1.1 2.200h5c0-.9.400-1.600 1.100-2.200A6 6 0 0012 3z",
  wallet: "M4 7a2 2 0 012-2h11v3M4 7v10a2 2 0 002 2h14V8H6a2 2 0 01-2-1zM16.500 13.500h.01",
  plug: "M9 3v5M15 3v5M6.500 8h11v3a5.500 5.500 0 01-11 0zM12 16.500V21",
  gear: "M12 9a3 3 0 100 6 3 3 0 000-6zM19.400 13.500l1.600 1.200-2 3.400-1.900-.8-1.600 1-.3 2.100h-4l-.3-2.100-1.600-1-1.900.8-2-3.400 1.600-1.200v-3L3.400 9.300l2-3.400 1.900.8 1.600-1 .3-2.100h4l.3 2.100 1.600 1 1.900-.8 2 3.400-1.600 1.200z",
  pause: "M8 5v14M16 5v14",
  play: "M7 4.500v15l12-7.500z",
  sparkle: "M12 3l1.900 5.600L19.500 10.500l-5.600 1.900L12 18l-1.900-5.600L4.500 10.500l5.600-1.900zM19 16v4M17 18h4",
  lock: "M6 11h12v9H6zM8.500 11V8a3.500 3.500 0 017 0v3",
  chevron: "M9 5l7 7-7 7",
  down: "M5 9l7 7 7-7",
  back: "M15 5l-7 7 7 7",
  arrow: "M4 12h16M14 6l6 6-6 6",
  external: "M14 4h6v6M20 4l-9 9M18 14v6H4V6h6",
  check: "M4.500 12.500l5 5 10-11",
  done: "M12 3a9 9 0 100 18 9 9 0 000-18zM8 12.500l2.700 2.700L16 9.500",
  alert: "M12 4l9.500 16h-19zM12 10v4M12 17h.01",
  info: "M12 3a9 9 0 100 18 9 9 0 000-18zM12 11v5M12 8h.01",
  clock: "M12 3a9 9 0 100 18 9 9 0 000-18zM12 7v5l3.500 2",
  search: "M10.500 4a6.500 6.500 0 100 13 6.500 6.500 0 000-13zM15.500 15.500L20 20",
  copy: "M9 9h11v11H9zM5 15H4V4h11v1",
  menu: "M4 6.500h16M4 12h16M4 17.500h16",
  close: "M6 6l12 12M18 6L6 18",
  calendar: "M4 6h16v14H4zM4 10h16M8 3v4M16 3v4",
  send: "M4 12l16-8-6 16-3-6z",
  mail: "M3.500 6h17v12.500h-17zM4 7l8 6 8-6",
  refresh: "M20 11a8 8 0 00-14.500-3.500L4 9M4 4v5h5M4 13a8 8 0 0014.500 3.500L20 15M20 20v-5h-5",
  link: "M10 14a4 4 0 005.700 0l3-3A4 4 0 0013 5.300l-1 1M14 10a4 4 0 00-5.700 0l-3 3A4 4 0 0011 18.700l1-1",
  key: "M8 11a4 4 0 100 8 4 4 0 000-8zM11 12l8-8M16 7l3 3",
  megaphone: "M4 10v4h3l8 4.500v-13L7 10zM18.500 9.500a4 4 0 010 5",
  globe: "M12 3a9 9 0 100 18 9 9 0 000-18zM3 12h18M12 3c5 5 5 13 0 18M12 3c-5 5-5 13 0 18",
  bell: "M6 16V11a6 6 0 0112 0v5l1.500 2h-15zM10 21h4",
  cpu: "M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4",
  download: "M12 4v11M7.500 10.500L12 15l4.500-4.500M4 20h16",
  shield: "M12 3l8 3v6c0 5-3.500 8-8 9-4.500-1-8-4-8-9V6z",
  user: "M12 4a4 4 0 100 8 4 4 0 000-8zM4.500 20a7.500 7.500 0 0115 0",
  users: "M9 5a3.500 3.500 0 100 7 3.500 3.500 0 000-7zM2.500 20a6.500 6.500 0 0113 0M16 5.500a3.500 3.500 0 010 6.500M18 14.500a6.500 6.500 0 013.500 5.500",
  chat: "M4 5h16v11H10l-5 4v-4H4z",
  cart: "M3 4h3l2.500 11h9L20 8H7M9.500 19.500h.01M16.500 19.500h.01",
  target: "M12 3a9 9 0 100 18 9 9 0 000-18zM12 8a4 4 0 100 8 4 4 0 000-8z",
  code: "M8 7l-5 5 5 5M16 7l5 5-5 5",
  flask: "M9 3h6M10 3v6L4.500 19a1.300 1.300 0 001.200 2h12.600a1.300 1.300 0 001.200-2L14 9V3M7.500 15h9",
  tag: "M4 4h8l8 8-8 8-8-8zM8 8h.01",
  plus: "M12 5v14M5 12h14",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13",
} as const;
export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={PATHS[name]} />
    </svg>
  );
}

const OWN: Record<string, IconName> = { clicky: "bars", bing: "search", microsoftads: "megaphone", linkedinads: "megaphone", xads: "megaphone", pinterestads: "megaphone", tiktokads: "megaphone", redditads: "megaphone", getresponse: "mail", activecampaign: "mail", blog: "file", catalog: "tag", placements: "bell", site: "globe", tag: "code", links: "link", web: "search", legiitpages: "globe" };
const ALIAS: Record<string, string> = { linkedinads: "linkedin", xads: "x", pinterestads: "pinterest", tiktokads: "tiktok", redditads: "reddit", meta: "facebook", discourse: "forum", podcasts: "feeds", rss: "feeds" };
const LETTER: Record<string, { text: string; color: string }> = { getresponse: { text: "GR", color: "#00697D" }, activecampaign: { text: "AC", color: "#004CFF" }, bing: { text: "b", color: "#007C80" }, microsoftads: { text: "M", color: "#0067B8" }, clicky: { text: "C", color: "#3B6EA5" } };

/** A provider's mark in a tile. Black marks become the text colour, so they stay visible in dark mode. */
export function ProviderIcon({ id, size = 40 }: { id: string; size?: number }) {
  const b = BRAND_ICONS[id] ?? BRAND_ICONS[ALIAS[id] ?? ""];
  const l = LETTER[id];
  const style = { width: size, height: size };
  if (b) {
    const dark = b.color === "#000000" || b.color === "#101828";
    return (
      <span className="provider-icon" style={style} aria-hidden="true">
        <svg width={size * 0.5} height={size * 0.5} viewBox="0 0 24 24" style={dark ? undefined : { color: b.color }}>
          <path fill="currentColor" d={b.path} />
        </svg>
      </span>
    );
  }
  if (l) return <span className="provider-icon" style={{ ...style, color: "#fff", background: l.color, borderColor: "transparent", fontSize: size * 0.36 }} aria-hidden="true">{l.text}</span>;
  return <span className="provider-icon provider-own" style={style} aria-hidden="true"><Icon name={OWN[id] ?? "globe"} size={Math.round(size * 0.5)} /></span>;
}

/** The product mark: two tilted ellipses, one purple and one outlined. */
export function Mark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <ellipse cx="13" cy="18" rx="7" ry="11" transform="rotate(38 13 18)" fill="#8A12DC" />
      <ellipse cx="19" cy="14" rx="7" ry="11" transform="rotate(38 19 14)" fill="none" stroke="#fff" strokeWidth="2.2" />
    </svg>
  );
}
