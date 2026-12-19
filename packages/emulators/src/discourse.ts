/**
 * Discourse emulator for tests and simulation. Implements the request and response shapes of the Discourse API
 * reference (https://docs.discourse.org/, openapi.json read 2026-12-19) that the forum adapter uses:
 * POST /posts.json, GET /latest.json, GET /t/{id}.json, GET /t/{id}/posts.json, GET /t/external_id/{id}.json (301 to
 * /t/{topic_id}.json), GET /posts/{id}.json, GET /notifications.json, GET /categories.json, GET /site.json.
 *
 * Authentication uses the Api-Key and Api-Username headers. Requests without them are anonymous and see only public
 * content (the reference: "Some endpoints do not require any authentication").
 *
 * The reference documents no error responses. Where the emulator must answer an error it uses the shapes reported
 * on meta.discourse.org (unconfirmed by the reference): 403 {errors:[...], error_type:"invalid_access"} for an invalid
 * key, 422 {errors:[...]} for validation, 404 for unknown objects, and {action:"enqueued", pending_post, pending_count}
 * for a post that waits for moderator approval.
 */
import { json, type EmulatedRequest, type EmulatedResponse } from "./router";

export interface DiscourseCategory {
  id: number;
  name: string;
  slug: string;
  description: string | null;
  read_restricted: boolean;
}
export interface DiscourseTopic {
  id: number;
  title: string;
  slug: string;
  category_id: number;
  visible: boolean;
  closed: boolean;
  archived: boolean;
  pinned: boolean;
  deleted_at: string | null;
  views: number;
  created_at: string;
  bumped_at: string;
  last_posted_at: string;
  external_id: string | null;
  postIds: number[];
  archetype: "regular";
}
export interface DiscoursePost {
  id: number;
  topic_id: number;
  post_number: number;
  username: string;
  raw: string;
  cooked: string;
  hidden: boolean;
  deleted_at: string | null;
  user_deleted: boolean;
  created_at: string;
  reply_count: number;
  reply_to_post_number: number | null;
  reads: number;
  likes: number;
}
export interface DiscourseNotification {
  id: number;
  username: string;
  notification_type: number;
  read: boolean;
  created_at: string;
  post_number: number | null;
  topic_id: number | null;
  slug: string | null;
  data: Record<string, unknown>;
}

export interface DiscourseEmulator {
  host: string;
  handle: (req: EmulatedRequest) => EmulatedResponse;
  categories: Map<number, DiscourseCategory>;
  topics: Map<number, DiscourseTopic>;
  posts: Map<number, DiscoursePost>;
  pending: Map<number, { id: number; username: string; raw: string; topic_id: number | null; title: string | null }>;
  notifications: DiscourseNotification[];
  /** Api-Key -> the username it is limited to (null: any user) and whether it may write. */
  apiKeys: Map<string, { username: string | null; readOnly: boolean }>;
  users: Set<string>;
  /** Users whose new posts wait for moderator approval. */
  requireApproval: Set<string>;
  notificationTypes: Record<string, number>;
  addCategory(c: Partial<DiscourseCategory> & { name: string }): DiscourseCategory;
  addTopic(t: { title: string; categoryId: number; by: string; raw: string; views?: number; at?: string; closed?: boolean }): { topic: DiscourseTopic; post: DiscoursePost };
  addReply(topicId: number, by: string, raw: string, replyTo?: number | null): DiscoursePost;
  notify(n: { username: string; type: string; topicId: number; postNumber: number; from: string }): DiscourseNotification;
  like(postId: number, n?: number): void;
}

const NOTIFICATION_TYPES: Record<string, number> = { mentioned: 1, replied: 2, quoted: 3, edited: 4, liked: 5, private_message: 6, invited_to_private_message: 7, invitee_accepted: 8, posted: 9, moved_post: 10, linked: 11, granted_badge: 12 };
const POST_ACTION_TYPES = [
  { id: 2, name_key: "like", name: "Like", is_flag: false },
  { id: 3, name_key: "off_topic", name: "Off-Topic", is_flag: true },
  { id: 8, name_key: "spam", name: "Spam", is_flag: true },
];

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const cook = (raw: string) => raw.split(/\n{2,}/).map((p) => `<p>${esc(p).replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2">$1</a>')}</p>`).join("\n");
const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "topic";

export function createDiscourseEmulator(opts: { now: () => Date; host?: string }): DiscourseEmulator {
  const host = opts.host ?? "discourse.emulator.local";
  const categories = new Map<number, DiscourseCategory>();
  const topics = new Map<number, DiscourseTopic>();
  const posts = new Map<number, DiscoursePost>();
  const pending = new Map<number, { id: number; username: string; raw: string; topic_id: number | null; title: string | null }>();
  const notifications: DiscourseNotification[] = [];
  const apiKeys = new Map<string, { username: string | null; readOnly: boolean }>();
  const users = new Set<string>();
  const requireApproval = new Set<string>();
  let catSeq = 1;
  let topicSeq = 100;
  let postSeq = 1000;
  let notifSeq = 1;
  let pendingSeq = 1;
  const iso = () => opts.now().toISOString();

  const createPost = (topic: DiscourseTopic, username: string, raw: string, replyTo: number | null): DiscoursePost => {
    const at = iso();
    const p: DiscoursePost = { id: postSeq++, topic_id: topic.id, post_number: topic.postIds.length + 1, username, raw, cooked: cook(raw), hidden: false, deleted_at: null, user_deleted: false, created_at: at, reply_count: 0, reply_to_post_number: replyTo, reads: 1, likes: 0 };
    posts.set(p.id, p);
    topic.postIds.push(p.id);
    topic.bumped_at = at;
    topic.last_posted_at = at;
    if (replyTo) {
      const parent = topic.postIds.map((id) => posts.get(id)!).find((x) => x.post_number === replyTo);
      if (parent) parent.reply_count++;
    }
    return p;
  };
  const createTopic = (title: string, categoryId: number, username: string, raw: string, externalId: string | null): { topic: DiscourseTopic; post: DiscoursePost } => {
    const at = iso();
    const t: DiscourseTopic = { id: topicSeq++, title, slug: slugify(title), category_id: categoryId, visible: true, closed: false, archived: false, pinned: false, deleted_at: null, views: 0, created_at: at, bumped_at: at, last_posted_at: at, external_id: externalId, postIds: [], archetype: "regular" };
    topics.set(t.id, t);
    return { topic: t, post: createPost(t, username, raw, null) };
  };

  const emu: DiscourseEmulator = {
    host, categories, topics, posts, pending, notifications, apiKeys, users, requireApproval, notificationTypes: NOTIFICATION_TYPES,
    addCategory(c) {
      const cat: DiscourseCategory = { id: c.id ?? catSeq++, name: c.name, slug: c.slug ?? slugify(c.name), description: c.description ?? null, read_restricted: c.read_restricted ?? false };
      categories.set(cat.id, cat);
      return cat;
    },
    addTopic(t) {
      users.add(t.by);
      const r = createTopic(t.title, t.categoryId, t.by, t.raw, null);
      if (t.views) r.topic.views = t.views;
      if (t.closed) r.topic.closed = true;
      if (t.at) {
        r.topic.created_at = r.topic.bumped_at = r.topic.last_posted_at = r.post.created_at = t.at;
      }
      return r;
    },
    addReply(topicId, by, raw, replyTo = null) {
      users.add(by);
      return createPost(topics.get(topicId)!, by, raw, replyTo);
    },
    notify(n) {
      const t = topics.get(n.topicId)!;
      const rec: DiscourseNotification = { id: notifSeq++, username: n.username, notification_type: NOTIFICATION_TYPES[n.type]!, read: false, created_at: iso(), post_number: n.postNumber, topic_id: n.topicId, slug: t.slug, data: { topic_title: t.title, display_username: n.from, username: n.from } };
      notifications.push(rec);
      return rec;
    },
    like(postId, n = 1) {
      posts.get(postId)!.likes += n;
    },
    handle: (req) => handle(req),
  };

  // ------------------------------------------------------------------------------------------
  type Who = { kind: "anon" } | { kind: "user"; username: string; readOnly: boolean };
  const invalid = () => json(403, { errors: ["You are not permitted to view the requested resource. The API username or key is invalid."], error_type: "invalid_access" });
  function who(req: EmulatedRequest): Who | EmulatedResponse {
    const key = req.headers.get("api-key");
    if (!key) return { kind: "anon" };
    const k = apiKeys.get(key);
    const username = req.headers.get("api-username") ?? "";
    if (!k || !users.has(username) || (k.username !== null && k.username !== username)) return invalid();
    return { kind: "user", username, readOnly: k.readOnly };
  }
  const isPublic = (t: DiscourseTopic) => !t.deleted_at && !categories.get(t.category_id)?.read_restricted;
  const canSee = (w: Who, t: DiscourseTopic) => (w.kind === "user" ? !t.deleted_at : isPublic(t));
  const postView = (p: DiscoursePost, w: Who) => {
    const t = topics.get(p.topic_id)!;
    const hideBody = p.hidden && !(w.kind === "user" && w.username === p.username);
    return {
      id: p.id, username: p.username, name: p.username, created_at: p.created_at, cooked: hideBody ? "" : p.cooked, post_number: p.post_number, post_type: 1, updated_at: p.created_at, reply_count: p.reply_count, reply_to_post_number: p.reply_to_post_number,
      reads: p.reads, readers_count: Math.max(0, p.reads - 1), topic_id: p.topic_id, topic_slug: t.slug, hidden: p.hidden, deleted_at: p.deleted_at, user_deleted: p.user_deleted, yours: w.kind === "user" && w.username === p.username,
      actions_summary: p.likes ? [{ id: 2, count: p.likes }] : [], post_url: `/t/${t.slug}/${t.id}/${p.post_number}`,
    };
  };
  const visiblePosts = (t: DiscourseTopic, w: Who) => t.postIds.map((id) => posts.get(id)!).filter((p) => !p.deleted_at || (w.kind === "user" && w.username === p.username));
  const topicListItem = (t: DiscourseTopic) => {
    const ps = t.postIds.map((id) => posts.get(id)!).filter((p) => !p.deleted_at);
    const op = ps[0]!;
    return {
      id: t.id, title: t.title, fancy_title: esc(t.title), slug: t.slug, posts_count: ps.length, reply_count: Math.max(0, ps.length - 1), highest_post_number: ps.length ? ps[ps.length - 1]!.post_number : 0, image_url: null,
      created_at: t.created_at, last_posted_at: t.last_posted_at, bumped: true, bumped_at: t.bumped_at, archetype: t.archetype, unseen: false, pinned: t.pinned, unpinned: null, visible: t.visible, closed: t.closed, archived: t.archived,
      bookmarked: null, liked: null, views: t.views, like_count: ps.reduce((n, p) => n + p.likes, 0), has_summary: false, last_poster_username: ps[ps.length - 1]!.username, category_id: t.category_id, op_like_count: op.likes, pinned_globally: false, featured_link: null,
      posters: [{ extras: null, description: "Original Poster", user_id: userId(op.username), primary_group_id: null }],
    };
  };
  const userIds = new Map<string, number>();
  const userId = (u: string) => {
    if (!userIds.has(u)) userIds.set(u, userIds.size + 1);
    return userIds.get(u)!;
  };

  function handle(req: EmulatedRequest): EmulatedResponse {
    const w = who(req);
    if (!("kind" in w)) return w;
    const path = req.url.pathname;
    let m: RegExpExecArray | null;

    if (req.method === "POST" && path === "/posts.json") {
      if (w.kind !== "user" || w.readOnly) return invalid();
      const b = (req.body ?? {}) as Record<string, any>;
      const raw = typeof b.raw === "string" ? b.raw : "";
      if (!raw.trim()) return json(422, { errors: ["Body can't be blank"] });
      if (b.topic_id === undefined || b.topic_id === null || b.topic_id === "") {
        if (typeof b.title !== "string" || !b.title.trim()) return json(422, { errors: ["Title can't be blank"] });
        if (b.external_id && [...topics.values()].some((t) => t.external_id === b.external_id)) return json(422, { errors: ["External ID has already been taken"] });
        const catId = b.category === undefined ? [...categories.values()][0]?.id : Number(b.category);
        if (!catId || !categories.has(catId)) return json(422, { errors: ["Category can't be blank"] });
        if (requireApproval.has(w.username)) {
          const pp = { id: pendingSeq++, username: w.username, raw, topic_id: null, title: b.title };
          pending.set(pp.id, pp);
          return json(200, { action: "enqueued", pending_post: { id: pp.id, raw }, pending_count: pending.size });
        }
        const { topic, post } = createTopic(b.title, catId, w.username, raw, typeof b.external_id === "string" ? b.external_id : null);
        return json(200, { ...postView(post, w), raw: post.raw, topic_id: topic.id, posts_count: 1 });
      }
      const t = topics.get(Number(b.topic_id));
      if (!t || !canSee(w, t)) return json(404, { errors: ["The requested URL or resource could not be found."], error_type: "not_found" });
      if (t.closed || t.archived) return json(403, { errors: ["You are not permitted to view the requested resource."], error_type: "invalid_access" });
      const replyTo = b.reply_to_post_number === undefined || b.reply_to_post_number === null ? null : Number(b.reply_to_post_number);
      if (requireApproval.has(w.username)) {
        const pp = { id: pendingSeq++, username: w.username, raw, topic_id: t.id, title: null };
        pending.set(pp.id, pp);
        return json(200, { action: "enqueued", pending_post: { id: pp.id, raw }, pending_count: pending.size });
      }
      const post = createPost(t, w.username, raw, replyTo);
      return json(200, { ...postView(post, w), raw: post.raw, posts_count: t.postIds.length });
    }
    if (req.method !== "GET") return json(404, { errors: ["The requested URL or resource could not be found."], error_type: "not_found" });

    if (path === "/latest.json") {
      const per = Math.max(1, Math.min(100, Number(req.url.searchParams.get("per_page") ?? 30) || 30));
      const list = [...topics.values()].filter((t) => canSee(w, t) && t.visible).sort((a, b) => b.bumped_at.localeCompare(a.bumped_at)).slice(0, per);
      const usernames = new Set(list.flatMap((t) => t.postIds.map((id) => posts.get(id)!.username)));
      return json(200, { users: [...usernames].map((u) => ({ id: userId(u), username: u, name: u, avatar_template: "" })), primary_groups: [], topic_list: { can_create_topic: w.kind === "user", per_page: per, topics: list.map(topicListItem) } });
    }
    if (path === "/categories.json") {
      const cats = [...categories.values()].filter((c) => w.kind === "user" || !c.read_restricted);
      return json(200, { category_list: { can_create_category: false, can_create_topic: w.kind === "user", categories: cats.map((c) => ({ id: c.id, name: c.name, slug: c.slug, description: c.description, description_text: c.description, description_excerpt: c.description, read_restricted: c.read_restricted, topic_count: [...topics.values()].filter((t) => t.category_id === c.id).length })) } });
    }
    if (path === "/site.json") return json(200, { notification_types: NOTIFICATION_TYPES, post_action_types: POST_ACTION_TYPES, categories: [...categories.values()].filter((c) => w.kind === "user" || !c.read_restricted).map((c) => ({ id: c.id, name: c.name, slug: c.slug })) });
    if (path === "/notifications.json") {
      if (w.kind !== "user") return invalid();
      const mine = notifications.filter((n) => n.username === w.username).sort((a, b) => b.id - a.id);
      return json(200, { notifications: mine.map(({ username: _u, ...n }) => ({ ...n, user_id: userId(w.username) })), seen_notification_id: 0, load_more_notifications: "/notifications?offset=60" });
    }
    if ((m = /^\/t\/external_id\/([^/]+)\.json$/.exec(path))) {
      const t = [...topics.values()].find((x) => x.external_id === decodeURIComponent(m![1]!));
      if (!t || !canSee(w, t)) return json(404, { errors: ["The requested URL or resource could not be found."], error_type: "not_found" });
      return { status: 301, body: "", headers: { location: `https://${host}/t/${t.id}.json` } };
    }
    if ((m = /^\/t\/(\d+)\/posts\.json$/.exec(path))) {
      const t = topics.get(Number(m[1]));
      if (!t || !canSee(w, t)) return json(404, { errors: ["The requested URL or resource could not be found."], error_type: "not_found" });
      const ids = req.url.searchParams.getAll("post_ids[]").flatMap((v) => v.split(",")).map(Number);
      const out = visiblePosts(t, w).filter((p) => ids.includes(p.id)).map((p) => postView(p, w));
      return json(200, { post_stream: { posts: out }, id: t.id });
    }
    if ((m = /^\/t\/(?:[^/]+\/)?(\d+)\.json$/.exec(path))) {
      const t = topics.get(Number(m[1]));
      if (!t || !canSee(w, t)) return json(404, { errors: ["The requested URL or resource could not be found."], error_type: "not_found" });
      const vp = visiblePosts(t, w);
      if (w.kind === "anon") t.views++;
      return json(200, {
        post_stream: { posts: vp.slice(0, 20).map((p) => postView(p, w)), stream: vp.map((p) => p.id) },
        id: t.id, title: t.title, fancy_title: esc(t.title), posts_count: vp.length, created_at: t.created_at, views: t.views, reply_count: Math.max(0, vp.length - 1), like_count: vp.reduce((n, p) => n + p.likes, 0),
        last_posted_at: t.last_posted_at, visible: t.visible, closed: t.closed, archived: t.archived, archetype: t.archetype, slug: t.slug, category_id: t.category_id, deleted_at: t.deleted_at, highest_post_number: vp.length ? vp[vp.length - 1]!.post_number : 0, chunk_size: 20,
      });
    }
    if ((m = /^\/posts\/(\d+)\.json$/.exec(path))) {
      const p = posts.get(Number(m[1]));
      const t = p ? topics.get(p.topic_id) : undefined;
      if (!p || !t || !canSee(w, t) || (p.deleted_at && !(w.kind === "user" && w.username === p.username))) return json(404, { errors: ["The requested URL or resource could not be found."], error_type: "not_found" });
      return json(200, { ...postView(p, w), raw: p.hidden && !(w.kind === "user" && w.username === p.username) ? "" : p.raw });
    }
    return json(404, { errors: ["The requested URL or resource could not be found."], error_type: "not_found" });
  }

  return emu;
}
