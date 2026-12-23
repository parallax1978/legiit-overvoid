/** The settings screens, in one place: the menu, the index and the links all read this list. */
export const SETTINGS: Array<{ href: string; label: string; what: string; owner?: boolean; group: "What it works toward" | "Limits and look" | "People and upkeep" }> = [
  { href: "/settings/direction", label: "Direction", what: "Tell Overvoid what to focus on.", group: "What it works toward" },
  { href: "/settings/instructions", label: "Instructions", what: "Standing rules for style and approach.", group: "What it works toward" },
  { href: "/settings/priorities", label: "Priorities", what: "Which products come first.", group: "What it works toward" },
  { href: "/settings/facts", label: "Facts and events", what: "Claims it may make and events it may promote.", group: "What it works toward" },
  { href: "/settings/lists", label: "Discovery lists", what: "Extra searches, pages and shows to watch.", group: "What it works toward" },
  { href: "/settings/controls", label: "Reviews and pauses", what: "What waits for a person, and pausing part of the work.", group: "Limits and look" },
  { href: "/settings/brand", label: "Brand and sender", what: "Colors and logo for images, and who outreach comes from.", group: "Limits and look" },
  { href: "/settings/people", label: "People", what: "Who can sign in and what each may do.", owner: true, group: "People and upkeep" },
  { href: "/settings/developers", label: "Developer tickets", what: "Fixes on legiit.com for your developers.", group: "People and upkeep" },
  { href: "/settings/diagnostics", label: "Diagnostics", what: "Scheduler, stopped jobs and technical detail.", group: "People and upkeep" },
];
