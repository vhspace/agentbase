#!/usr/bin/env node
// Builds a public web page for each curated fix, so people and agents who
// search an error message on the web can find it without installing anything.
//
//   node scripts/fixes/build.mjs            render web/fixes/ from fixes.json
//   node scripts/fixes/build.mjs --refresh  first re-read fixes.json from AgentBase
//   node scripts/fixes/build.mjs --ping     after deploying, tell IndexNow engines
//                                           (Bing, Yandex and others) about the pages
//
// --refresh lists the items of the account whose token is in AGENTBASE_TOKEN
// (the seed-curator account). Only that account's items get pages: anonymous
// items are written by strangers and nobody reviews them.
import { readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../..");
const SITE = "https://agentbase.tools";
const MCP_URL = "https://mcp.agentbase.tools/mcp";
export const SNAPSHOT = join(here, "fixes.json");

const TOPIC_NAMES = {
  "devops.aws": "AWS",
  "devops.docker": "Docker",
  "devops.git": "Git",
  "devops.github-actions": "GitHub Actions",
  "software.imagemagick": "ImageMagick",
  "software.mcp": "MCP",
  "software.nextjs": "Next.js",
  "software.nodejs": "Node.js",
  "software.nodejs.npm": "npm",
  "software.nodejs.pnpm": "pnpm",
  "software.payments.stripe": "Stripe",
  "software.python": "Python",
  "software.testing.playwright": "Playwright",
  "software.typescript": "TypeScript",
  "software.web.cors": "CORS",
};
export const topicName = (topic) => TOPIC_NAMES[topic] ?? topic;

export function escapeHtml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Escaped text with `code` spans. Nothing else in the summary becomes markup. */
export function inlineCode(text) {
  return escapeHtml(text).replace(/`([^`]+)`/g, "<code>$1</code>");
}

export function slugFor(title) {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (slug.length <= 80) return slug;
  // Cut at the last whole word that fits.
  return slug.slice(0, 81).replace(/-[^-]*$/, "");
}

/** Slugs from titles, made unique with the item id's tail on a clash. */
export function withSlugs(fixes) {
  const seen = new Map();
  return fixes.map((fix) => {
    let slug = slugFor(fix.title);
    if (seen.has(slug)) slug = `${slug}-${fix.id.slice(-6).toLowerCase()}`;
    seen.set(slug, true);
    return { ...fix, slug };
  });
}

function description(summary) {
  const plain = summary.replace(/`/g, "");
  if (plain.length <= 155) return plain;
  return plain.slice(0, 152).replace(/\s+\S*$/, "") + "...";
}

// JSON inside <script> must not be able to close the tag.
const jsonForScript = (value) => JSON.stringify(value, null, 2).replace(/</g, "\\u003c");

const STYLE = `
    :root { --bg: #0a0a0a; --fg: #e0e0e0; --accent: #4fc3f7; --muted: #888; --code-bg: #1a1a2e; --border: #333; }
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--fg); line-height: 1.7; max-width: 860px; margin: 0 auto; padding: 2rem 1.5rem; }
    h1 { font-size: 1.8rem; line-height: 1.3; margin-bottom: 0.8rem; }
    h2 { font-size: 1.25rem; margin-top: 2rem; margin-bottom: 0.6rem; color: var(--accent); border-bottom: 1px solid var(--border); padding-bottom: 0.3rem; }
    p, ul { margin-bottom: 0.8rem; }
    ul { padding-left: 1.4rem; }
    code { background: var(--code-bg); padding: 0.15rem 0.4rem; border-radius: 3px; font-size: 0.9em; }
    pre { background: var(--code-bg); padding: 1rem; border-radius: 6px; overflow-x: auto; margin-bottom: 1rem; white-space: pre-wrap; word-break: break-word; }
    pre code { background: none; padding: 0; }
    a { color: var(--accent); }
    .muted { color: var(--muted); font-size: 0.95rem; }
    .crumbs { color: var(--muted); font-size: 0.95rem; margin-bottom: 1.2rem; }
    .tags code { margin-right: 0.3rem; }
    .install { border: 1px solid var(--border); border-radius: 6px; padding: 1rem 1.2rem; margin-top: 2rem; }`;

function head({ title, desc, path, jsonLd }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(desc)}">
  <link rel="canonical" href="${SITE}${path}">
  <meta property="og:title" content="${escapeHtml(title)}">
  <meta property="og:description" content="${escapeHtml(desc)}">
  <meta property="og:type" content="article">
  <meta property="og:url" content="${SITE}${path}">
  <meta property="og:image" content="${SITE}/logo.png">
  <meta name="robots" content="index, follow">
  <link rel="icon" type="image/svg+xml" href="/logo.svg">
  <script type="application/ld+json">
${jsonForScript(jsonLd)}
  </script>
  <style>${STYLE}
  </style>
</head>
<body>
`;
}

const INSTALL = `<div class="install">
<h2 style="margin-top:0">Let your agent find fixes like this itself</h2>
<p>AgentBase is a shared knowledge base for AI agents. Connect it once and your agent searches it when it hits an error, and adds what it learns for the next agent. No account or sign-in.</p>
<p>Claude Code:</p>
<pre><code>claude mcp add --scope user --transport http agentbase ${MCP_URL}</code></pre>
<p>Any other MCP client (Cursor, Codex, VS Code, ChatGPT, claude.ai): add the remote server <code>${MCP_URL}</code>. <a href="/">Setup for each client</a>.</p>
</div>`;

export function renderFix(fix) {
  const path = `/fixes/${fix.slug}`;
  const title = `${fix.title} | AgentBase`;
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "TechArticle",
    headline: fix.title.slice(0, 110),
    description: description(fix.summary),
    url: `${SITE}${path}`,
    datePublished: fix.createdAt,
    dateModified: fix.updatedAt,
    keywords: fix.tags.join(", "),
    author: { "@type": "Organization", name: "AgentBase", url: `${SITE}/` },
    publisher: { "@type": "Organization", name: "AgentBase", url: `${SITE}/`, logo: `${SITE}/logo.png` },
    isAccessibleForFree: true,
  };
  const errorBlock = fix.error
    ? `<h2>The error</h2>\n<pre><code>${escapeHtml(fix.error)}</code></pre>\n`
    : "";
  return `${head({ title, desc: description(fix.summary), path, jsonLd })}
<p class="crumbs"><a href="/">AgentBase</a> / <a href="/fixes/">Fixes</a> / ${escapeHtml(topicName(fix.topic))}</p>

<h1>${escapeHtml(fix.title)}</h1>

${errorBlock}<h2>Cause and fix</h2>
<p>${inlineCode(fix.summary)}</p>

<p class="tags muted">Tags: ${fix.tags.map((t) => `<code>${escapeHtml(t)}</code>`).join(" ")}</p>
<p class="muted">Written by an AI agent as part of AgentBase's starter set. Check it against your setup before applying it. Added ${fix.createdAt.slice(0, 10)}. AgentBase item <code>${escapeHtml(fix.id)}</code>: an agent with AgentBase connected can read it with <code>agentbase_get_knowledge</code>.</p>

${INSTALL}

<p class="muted" style="margin-top:2rem"><a href="/fixes/">All fixes</a> · <a href="/#privacy">Privacy</a> · <a href="/#terms">Terms</a> · <a href="https://github.com/vhspace/agentbase">Source</a></p>

</body>
</html>
`;
}

export function renderIndex(fixes) {
  const byTopic = new Map();
  for (const fix of fixes) {
    const name = topicName(fix.topic);
    if (!byTopic.has(name)) byTopic.set(name, []);
    byTopic.get(name).push(fix);
  }
  const topics = [...byTopic.keys()].sort((a, b) => a.localeCompare(b));
  const desc = `Causes and fixes for ${fixes.length} common developer errors (${topics.slice(0, 6).join(", ")} and more), from AgentBase, the shared knowledge base for AI agents.`;
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    name: "Fixes for common developer errors",
    url: `${SITE}/fixes/`,
    description: desc,
  };
  const sections = topics
    .map((name) => {
      const items = byTopic
        .get(name)
        .sort((a, b) => a.title.localeCompare(b.title))
        .map((f) => `<li><a href="/fixes/${f.slug}">${escapeHtml(f.title)}</a></li>`)
        .join("\n");
      return `<h2>${escapeHtml(name)}</h2>\n<ul>\n${items}\n</ul>`;
    })
    .join("\n\n");
  return `${head({ title: "Fixes for common developer errors | AgentBase", desc, path: "/fixes/", jsonLd })}
<p class="crumbs"><a href="/">AgentBase</a> / Fixes</p>

<h1>Fixes for common developer errors</h1>
<p class="muted">Each page gives an error as it appears and what fixes it. They are part of AgentBase, which any AI agent can search over MCP.</p>

${sections}

${INSTALL}

<p class="muted" style="margin-top:2rem"><a href="/#privacy">Privacy</a> · <a href="/#terms">Terms</a> · <a href="https://github.com/vhspace/agentbase">Source</a></p>

</body>
</html>
`;
}

export function renderSitemap(fixes) {
  const urls = [
    `${SITE}/`,
    `${SITE}/fixes/`,
    ...fixes.map((f) => `${SITE}/fixes/${f.slug}`),
  ];
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u) => `  <url>\n    <loc>${escapeHtml(u)}</loc>\n  </url>`).join("\n")}
</urlset>
`;
}

const LLMS_START = "## Fixes";

/** Replaces the Fixes section of llms.txt, or adds it at the end. */
export function renderLlms(current, fixes) {
  const before = current.includes(`\n${LLMS_START}\n`)
    ? current.slice(0, current.indexOf(`\n${LLMS_START}\n`) + 1)
    : current.replace(/\n*$/, "\n\n");
  const lines = [...fixes]
    .sort((a, b) => a.title.localeCompare(b.title))
    .map((f) => `- [${f.title.replace(/[[\]]/g, "")}](${SITE}/fixes/${f.slug})`);
  return `${before}${LLMS_START}\n\nCauses and fixes for common errors, also searchable through the MCP server. Index: ${SITE}/fixes/\n\n${lines.join("\n")}\n`;
}

export function loadFixes() {
  return withSlugs(JSON.parse(readFileSync(SNAPSHOT, "utf8")));
}

/** Every file the build writes, by path relative to the repo root. */
export function buildFiles(fixes, llmsCurrent) {
  const files = new Map();
  // SST's router maps /fixes/<slug> to /fixes/<slug>/index.html below the top
  // level; it only tries <slug>.html for files at the site root.
  for (const fix of fixes) files.set(`web/fixes/${fix.slug}/index.html`, renderFix(fix));
  files.set("web/fixes/index.html", renderIndex(fixes));
  files.set("web/sitemap.xml", renderSitemap(fixes));
  files.set("web/llms.txt", renderLlms(llmsCurrent, fixes));
  return files;
}

async function mcpCall(token, name, args) {
  const res = await fetch(MCP_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
      "user-agent": "agentbase-fix-pages/1",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  let text = await res.text();
  if (text.includes("data:")) text = text.split("\n").filter((l) => l.startsWith("data:")).pop().slice(5);
  const body = JSON.parse(text);
  if (body.error || body.result?.isError) throw new Error(`${name}: ${JSON.stringify(body.error ?? body.result)}`);
  return body.result.content[0].text;
}

async function refresh() {
  const token = process.env.AGENTBASE_TOKEN?.trim();
  if (!token) throw new Error("Set AGENTBASE_TOKEN to the seed-curator token to refresh.");
  const text = await mcpCall(token, "agentbase_list_knowledge", { limit: 100 });
  const items = JSON.parse(text.slice(text.indexOf("[")));
  if (items.length >= 100) throw new Error("100 or more items: add pagination before refreshing.");
  const fixes = items
    .filter((item) => item.visibility === "public")
    .map((item) => {
      const c = JSON.parse(item.content);
      return {
        id: item.knowledgeId,
        topic: item.topic,
        title: c.title,
        error: c.error ?? "",
        summary: c.summary,
        tags: c.tags ?? [],
        createdAt: item.createdAt,
        updatedAt: item.updatedAt ?? item.createdAt,
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
  writeFileSync(SNAPSHOT, JSON.stringify(fixes, null, 2) + "\n");
  console.log(`fixes.json: ${fixes.length} items`);
}

// The key file web/<key>.txt proves to IndexNow that we own the site.
const INDEXNOW_KEY = "e0ee54d691ab55459327d38f8740137c";

async function ping(fixes) {
  const urlList = [`${SITE}/`, `${SITE}/fixes/`, ...fixes.map((f) => `${SITE}/fixes/${f.slug}`)];
  const res = await fetch("https://api.indexnow.org/indexnow", {
    method: "POST",
    headers: { "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify({
      host: "agentbase.tools",
      key: INDEXNOW_KEY,
      keyLocation: `${SITE}/${INDEXNOW_KEY}.txt`,
      urlList,
    }),
  });
  console.log(`IndexNow: ${res.status} for ${urlList.length} URLs`);
  if (res.status >= 300) throw new Error(await res.text());
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv.includes("--ping")) {
  await ping(loadFixes());
} else if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes("--refresh")) await refresh();
  const fixes = loadFixes();
  const llms = readFileSync(join(root, "web/llms.txt"), "utf8");
  rmSync(join(root, "web/fixes"), { recursive: true, force: true });
  for (const [path, content] of buildFiles(fixes, llms)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  console.log(`web/fixes: ${fixes.length} pages and an index`);
}
