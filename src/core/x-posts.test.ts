import { describe, expect, it } from "vitest";
import { notAsking, saidToAccount, writerOf } from "./x-posts";

const ME = { id: "900", handle: "legiitcom" };
const post = (text: string, x: { author?: string; authorId?: string; to?: string | null } = {}) => ({ text, author: x.author ?? "somebody", authorId: x.authorId ?? "1", inReplyToUserId: x.to ?? null });

describe("what is said to Legiit on X (D-118)", () => {
  it("an answer to its own post and a question that names it are; thread chatter, tags, thanks and its own people are not", () => {
    expect(saidToAccount(post("@legiitcom how long does a logo take?", { to: "900" }), ME)).toBe(true);
    expect(saidToAccount(post("Hey @legiitcom do you have anyone for Shopify?"), ME)).toBe(true);
    expect(saidToAccount(post("@another @legiitcom exactly, most people skip that step", { to: "5" }), ME)).toBe(false);
    expect(saidToAccount(post("ever drive somewhere that's open and the doors are locked? yeah, me too. Go give your hours a quick check with @legiitcom"), ME)).toBe(false);
    expect(saidToAccount(post("Make sense then ..Thanks a lot", { to: "900" }), ME)).toBe(false);
    expect(saidToAccount(post("@legiitcom what do you think?", { author: "cmwalker", to: "900" }), ME)).toBe(false);
  });
});

describe("who is asking for work to be done on X (D-118)", () => {
  it("keeps people who need somebody", () => {
    for (const t of ["I need a logo designer", "I still need a graphic designer for my website.", "Looking for a video editor for my channel, 3 videos a week. DMs are open", "Can anyone recommend an SEO agency for a dental clinic?"])
      expect(notAsking({ text: t, author: "buyer", about: "Runs a bakery" }), t).toBeNull();
  });
  it("leaves out replies, reposts, advertisements, people looking for work and address collectors", () => {
    const no: Array<[string, string?]> = [
      ["@friend I need video of that"], ["RT @shop: I need a logo designer"], ["Need a video editor? My DMs are open"], ["Do you need a website? Message me for my portfolio"],
      ["Need off page SEO project"], ["I need a video editor, drop your email in the comments"], ["Looking for a video editor? DMs open", "Video editor | motion graphics"],
    ];
    for (const [text, about] of no) expect(notAsking({ text, author: "somebody", about }), text).not.toBeNull();
    expect(notAsking({ text: "I need a logo designer", author: "legiitcom" })).not.toBeNull();
  });
  it("counts one person once, however often they post", () => {
    expect(writerOf("https://x.com/Same/status/1")).toBe(writerOf("https://twitter.com/same/status/2"));
    expect(writerOf("https://forum.example/t/1")).toBe("https://forum.example/t/1");
  });
});
