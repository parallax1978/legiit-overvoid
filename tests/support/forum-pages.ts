/**
 * Pages in the markup public forums actually serve to crawlers, with invented people and words. The Discourse topic
 * follows the crawler view of a Discourse forum as read in December 2026 (a header link, the breadcrumb, one
 * DiscussionForumPosting scope holding an "AI-generated summary" and the posts, then a "Related topics" table); the
 * Hacker News item follows news.ycombinator.com/item. Tests read these through the same page reader discovery uses.
 */
export interface ForumPost {
  author: string;
  /** ISO time of the post. */
  at: string;
  /** The post's paragraphs. */
  says: string[];
  /** Marked by the asker as the answer (question topics). */
  accepted?: boolean;
}

export interface RelatedTopic {
  title: string;
  board: string;
  activity: string;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

export function discourseTopic(o: { host?: string; id: number; title: string; board: string; posts: ForumPost[]; related?: RelatedTopic[]; summary?: string[]; site?: string; /** A question topic marks its replies as answers; any other marks them as comments. */ question?: boolean }): { url: string; html: string } {
  const host = o.host ?? "community.shopify.com";
  const url = `https://${host}/t/${slug(o.title)}/${o.id}`;
  const first = o.posts[0]!;
  const post = (p: ForumPost, i: number) => `
          <div id='post_${i + 1}' ${!i ? (o.question ? `data-qa-question="true"` : "") : o.question ? `itemprop="${p.accepted ? "acceptedAnswer" : "suggestedAnswer"}" itemscope="itemscope" itemtype="https://schema.org/Answer"` : `itemprop='comment' itemscope itemtype='http://schema.org/Comment'`} class='topic-body crawler-post'>
            <div class='crawler-post-meta'>
              <span class="creator" itemprop="author" itemscope="itemscope" itemtype="http://schema.org/Person">
                <a rel='nofollow' href='https://${host}/u/${esc(p.author)}'><span itemprop="name">${esc(p.author)}</span></a>
                  <meta itemprop='url' content='https://${host}/u/${esc(p.author)}'>
              </span>
              <span class="crawler-post-infos">
                  <time ${i ? "itemprop='datePublished'" : ""} datetime='${p.at}' class='post-time'>
                    ${new Date(p.at).toUTCString()}
                  </time>
                  <meta itemprop='dateModified' content='${p.at}'>
              <span itemprop="position">${i + 1}</span>
              </span>
            </div>
            <div class='post' itemprop="text">
              ${p.says.map((x) => `<p>${esc(x)}</p>`).join("\n")}
            </div>
              <div itemprop="interactionStatistic" itemscope="itemscope" itemtype="http://schema.org/InteractionCounter">
                  <meta itemprop="interactionType" content="http://schema.org/LikeAction"/>
                  <meta itemprop="userInteractionCount" content="0" />
                <span class='post-likes'></span>
              </div>
          </div>`;
  const related = (o.related ?? []).map(
    (r, i) => `
          <tr class="topic-list-item" id="topic-list-item-${5000 + i}">
            <td class="main-link" itemprop='itemListElement' itemscope itemtype='http://schema.org/ListItem'>
              <meta itemprop='position' content='${i + 1}'>
              <span class="link-top-line">
                <a itemprop='url' href='https://${host}/t/${slug(r.title)}/${5000 + i}' class='title raw-link raw-topic-link'>${esc(r.title)}</a>
              </span>
              <div class="link-bottom-line">
                  <a href='/c/${slug(r.board)}/133' class='badge-wrapper bullet'><span class='badge-category clear-badge'><span class='category-name'>${esc(r.board)}</span></span></a>
              </div>
            </td>
            <td class="replies"><span class='posts' title='posts'>2</span></td>
            <td class="views"><span class='views' title='views'>173</span></td>
            <td>${esc(r.activity)}</td>
          </tr>`,
  );
  const html = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <title>${esc(o.title)} - ${esc(o.board)} - ${esc(o.site ?? "Shopify Community")}</title>
    <meta name="description" content="${esc(first.says[0] ?? "")}">
    <meta property="og:site_name" content="${esc(o.site ?? "Shopify Community")}" />
    <meta property="og:url" content="${url}" />
    <meta property="og:title" content="${esc(o.title)}" />
    <meta property="og:article:section" content="${esc(o.board)}" />
    <meta property="article:published_time" content="${first.at.replace("Z", "+00:00")}" />
    <link rel="canonical" href="${url}" />
  </head>
  <body class="crawler ">
    <header>
  <a href="/">${esc(o.site ?? "Shopify Community")}</a>
</header>
    <div id="main-outlet" class="wrap" role="main">
        <div id="topic-title">
    <h1>
      <a href="/t/${slug(o.title)}/${o.id}">${esc(o.title)}</a>
    </h1>
      <div class="topic-category" itemscope itemtype="http://schema.org/BreadcrumbList">
          <span itemprop="itemListElement" itemscope itemtype="http://schema.org/ListItem">
            <a href="/c/${slug(o.board)}/294" class="badge-wrapper bullet" itemprop="item">
              <span class='badge-category clear-badge'><span class='category-name' itemprop='name'>${esc(o.board)}</span></span>
            </a>
            <meta itemprop="position" content="1" />
          </span>
      </div>
  </div>
    <div itemscope="itemscope" itemtype="http://schema.org/DiscussionForumPosting">
      <meta itemprop='headline' content='${esc(o.title)}'>
      <link itemprop='url' href='${url}'>
      <meta itemprop='datePublished' content='${first.at}'>
          <meta itemprop='articleSection' content='${esc(o.board)}'>
        <div itemprop='publisher' itemscope itemtype="http://schema.org/Organization">
          <meta itemprop='name' content='${esc(o.site ?? "Shopify")}'>
        </div>${
          o.summary
            ? `
      <section class="ai-published-summary">
  <h2>AI-generated summary</h2>
  <div class="ai-published-summary__text" itemprop="abstract">
    ${o.summary.map((x) => `<p>${esc(x)}</p>`).join("\n")}
  </div>
</section>`
            : ""
        }
${o.posts.map(post).join("\n")}
    </div>${
      related.length
        ? `
    <div id="related-topics" class="more-topics__list " role="complementary" aria-labelledby="related-topics-title">
  <h3 id="related-topics-title" class="more-topics__list-title">
    Related topics
  </h3>
  <div class="topic-list-container" itemscope itemtype='http://schema.org/ItemList'>
    <table class='topic-list'>
      <thead><tr><th>Topic</th><th></th><th class="replies">Replies</th><th class="views">Views</th><th>Activity</th></tr></thead>
      <tbody>${related.join("")}
      </tbody>
    </table>
  </div>
</div>`
        : ""
    }
    </div>
    <footer class="container wrap">
      <nav class='crawler-nav'>
        <ul>
        <li itemscope itemtype='http://schema.org/SiteNavigationElement'><span itemprop='name'><a href='/' itemprop="url">Home </a></span></li>
        <li itemscope itemtype='http://schema.org/SiteNavigationElement'><span itemprop='name'><a href='/categories' itemprop="url">Categories </a></span></li>
        <li itemscope itemtype='http://schema.org/SiteNavigationElement'><span itemprop='name'><a href='/guidelines' itemprop="url">Guidelines </a></span></li>
        </ul>
      </nav>
      <p class='powered-by-link'>Powered by <a href="https://www.discourse.org">Discourse</a>, best viewed with JavaScript enabled</p>
    </footer>
  </body>
</html>`;
  return { url, html };
}

/** One comment's own page on Hacker News, as its item view serves it: the comment, and the story it was posted on. */
export function hackerNewsComment(o: { id: number; author: string; at: string; says: string; on: { id: number; title: string } }): { url: string; html: string } {
  const url = `https://news.ycombinator.com/item?id=${o.id}`;
  const html = `<html lang="en" op="item"><head><meta name="referrer" content="origin"><link rel="canonical" href="${url}"><title>${esc(o.says.slice(0, 50))}… | Hacker News</title></head><body><center><table id="hnmain" border="0" cellpadding="0" cellspacing="0" width="85%"><tr><td bgcolor="#ff6600"><table border="0" style="padding:2px"><tr><td style="line-height:12pt; height:10px;"><span class="pagetop"><b class="hnname"><a href="news">Hacker News</a></b><a href="newest">new</a> | <a href="front">past</a> | <a href="newcomments">comments</a> | <a href="ask">ask</a> | <a href="show">show</a> | <a href="jobs">jobs</a> | <a href="submit" rel="nofollow">submit</a></span></td><td style="text-align:right;padding-right:4px;"><span class="pagetop"><a href="login?goto=item%3Fid%3D${o.id}">login</a></span></td></tr></table></td></tr><tr id="bigbox"><td><table class="fatitem" border="0"><tr class="athing" id="${o.id}"><td class="ind"></td><td valign="top" class="votelinks"></td><td class="default"><div style="margin-top:2px; margin-bottom:-10px;"><span class="comhead"><a href="user?id=${esc(o.author)}">${esc(o.author)}</a> <span class="age" title="${o.at.replace(/(?:\.\d+)?Z$/, "")}"><a href="item?id=${o.id}">8 days ago</a></span> <span id="unv_${o.id}"></span><span class="navs"> | <a href="item?id=${o.on.id}">parent</a> | <a href="fave?id=${o.id}">favorite</a><span class="onstory"> |  on: <a href="item?id=${o.on.id}" title="${esc(o.on.title)}">${esc(o.on.title)}</a></span></span></span></div><br>
<div class="comment"><div class="commtext c00">${esc(o.says)}</div><div class="reply"></div></div></td></tr><tr><td colspan="2"></td><td><form action="comment" method="post"><input type="hidden" name="parent" value="${o.id}"><textarea name="text" rows="8" cols="80"></textarea>&nbsp;<a href="formatdoc" tabindex="-1">help</a><br><br>
<input type="submit" value="reply"></form></td></tr></table><br>
<table border="0" class="comment-tree"></table><br><br>
</td></tr><tr><td><center><span class="yclinks"><a href="newsguidelines.html">Guidelines</a> | <a href="newsfaq.html">FAQ</a> | <a href="lists">Lists</a> | <a href="security.html">Security</a> | <a href="mailto:hn@ycombinator.com">Contact</a></span><br><br>
<form method="get" action="//hn.algolia.com/">Search: <input type="text" name="q" size="17"></form></center></td></tr></table></center></body></html>`;
  return { url, html };
}

/** An ordinary site page: its own content in `main`, with the menus, side boxes and footer a real page carries around it. */
export function sitePage(o: { title: string; main: string; nav?: string; aside?: string; footer?: string; head?: string; below?: string }): string {
  return `<!DOCTYPE html><html lang="en"><head><title>${esc(o.title)}</title>${o.head ?? ""}</head><body>
<header class="site-header"><nav aria-label="Main">${o.nav ?? `<a href="/">Home</a> <a href="/about">About</a>`}</nav></header>
<div class="layout"><main><h1>${esc(o.title)}</h1>${o.main}</main>
${o.aside ? `<aside class="sidebar">${o.aside}</aside>` : ""}</div>
${o.below ?? ""}
<footer>${o.footer ?? `<p>© Example</p>`}</footer></body></html>`;
}

/** A fetch that serves these pages (and an open robots.txt), recording what was asked for. */
export function serving(pages: Record<string, string>): { fetch: (u: string | URL) => Promise<Response>; asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    fetch: async (u) => {
      const url = String(u);
      if (url.endsWith("/robots.txt")) return new Response("User-agent: *\nAllow: /", { status: 200, headers: { "content-type": "text/plain" } });
      asked.push(url);
      return pages[url] !== undefined ? new Response(pages[url], { status: 200, headers: { "content-type": "text/html; charset=utf-8" } }) : new Response("gone", { status: 404 });
    },
  };
}
