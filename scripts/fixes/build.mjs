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
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../..");
const SITE = "https://agentbase.tools";
const MCP_URL = "https://mcp.agentbase.tools/mcp";
const SNAPSHOT = join(here, "fixes.json");

/**
 * @typedef {object} Item What fixes.json holds
 * @property {string} id
 * @property {string} topic
 * @property {string} title
 * @property {string} error
 * @property {string} summary
 * @property {string[]} tags
 * @property {string} createdAt
 * @property {string} updatedAt
 */
/** @typedef {Item & { slug: string }} Fix */

/** @type {Record<string, string>} */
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
/** @param {string} topic */
const topicName = (topic) => TOPIC_NAMES[topic] ?? topic;

/** @param {string} text */
function escapeHtml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Escaped text with `code` spans. Nothing else in the summary becomes markup.
 * @param {string} text
 */
export function inlineCode(text) {
  return escapeHtml(text).replace(/`([^`]+)`/g, "<code>$1</code>");
}

/** @param {string} title */
export function slugFor(title) {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (slug.length <= 80) return slug;
  // Cut at the last whole word that fits.
  return slug.slice(0, 81).replace(/-[^-]*$/, "");
}

/**
 * Slugs from titles, made unique with the item id's tail on a clash.
 * @param {Item[]} fixes
 * @returns {Fix[]}
 */
function withSlugs(fixes) {
  const seen = new Map();
  return fixes.map((fix) => {
    let slug = slugFor(fix.title);
    if (seen.has(slug)) slug = `${slug}-${fix.id.slice(-6).toLowerCase()}`;
    seen.set(slug, true);
    return { ...fix, slug };
  });
}

/**
 * The summary as paragraphs of two or three sentences; it is stored as one block.
 * @param {string} summary
 */
export function paragraphs(summary) {
  const sentences = summary.split(/(?<=[a-z0-9)`'"][.:]) (?=[A-Z])/);
  const groups = [""];
  for (const sentence of sentences) {
    if ((groups.at(-1) ?? "").length > 180) groups.push("");
    groups[groups.length - 1] += `${groups.at(-1) && " "}${sentence}`;
  }
  // `code` that spans a break would lose its backticks, so keep such text whole.
  const whole = groups.every((g) => g.split("`").length % 2);
  return (whole ? groups : [summary]).map((g) => `<p>${inlineCode(g)}</p>`).join("\n");
}

/** @param {string} summary */
function description(summary) {
  const plain = summary.replace(/`/g, "");
  if (plain.length <= 155) return plain;
  return `${plain.slice(0, 152).replace(/\s+\S*$/, "")}...`;
}

// JSON inside <script> must not be able to close the tag.
/** @param {object} value */
const jsonForScript = (value) => JSON.stringify(value, null, 2).replace(/</g, "\\u003c");

/** @param {string} file */
const asset = (file) =>
  readFileSync(join(here, file), "utf8")
    .trimEnd()
    .replace(/^(?=.)/gm, "    ");
const STYLE = `<style>\n${asset("site.css")}\n  </style>`;
const SCRIPT = `<script>\n${asset("copy.mjs")}\n</script>`;

const NAV = [
  ["/docs/", "Docs"],
  ["/fixes/", "Fixes"],
];
/** @param {string} path the page it goes on */
const header = (path) => `<header>
  <a href="/">AgentBase</a>
  <nav aria-label="Site">
${NAV.map(([to, name]) => `    <a href="${to}"${to === path ? ' aria-current="page"' : ""}>${name}</a>`).join("\n")}
    <a href="https://github.com/vhspace/agentbase">GitHub</a>
  </nav>
</header>`;
const FOOTER = `<footer class="wrap">
  <a href="/privacy/">Privacy</a>
  <a href="/terms/">Terms</a>
  <a href="https://github.com/vhspace/agentbase/issues">Contact</a>
  <a href="https://github.com/vhspace/agentbase">Source</a>
</footer>`;

// Written by hand in web/. The build only refreshes the parts every page shares.
const PAGES = {
  "/": "index.html",
  "/docs/": "docs/index.html",
  "/privacy/": "privacy/index.html",
  "/terms/": "terms/index.html",
};

/**
 * Puts the shared style (the first <style>), header, footer and copy script (the last <script>) into a page.
 * @param {string} html
 * @param {string} path
 */
function withShared(html, path) {
  const swap = (/** @type {string} */ text, /** @type {RegExp} */ pattern, /** @type {string} */ part) => {
    if (!pattern.test(text)) throw new Error(`${path}: nothing matches ${pattern}`);
    return text.replace(pattern, () => part);
  };
  html = swap(html, /<style>[\s\S]*?<\/style>/, STYLE);
  html = swap(html, /<header>[\s\S]*?<\/header>/, header(path));
  html = swap(html, /<footer[\s\S]*?<\/footer>/, FOOTER);
  return swap(html, /<script>(?:(?!<\/script>)[\s\S])*<\/script>(?=\s*<\/body>)/, SCRIPT);
}

/** @param {{ title: string, desc: string, path: string, jsonLd: object }} page */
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
  ${STYLE}
</head>
<body>

<div class="band">
${header(path)}
`;
}

const INSTALL = `<h2>Let your agent look these up</h2>
<p>AgentBase is a shared knowledge base for coding agents. Free, no account. In Claude Code:</p>
<div class="box"><pre><code>claude mcp add --scope user --transport http agentbase ${MCP_URL}</code></pre></div>
<p><a href="/#connect">Codex, Cursor and others</a></p>`;

const END = `${FOOTER}

${SCRIPT}
</body>
</html>
`;

/** @param {Fix} fix */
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
  const errorBlock = fix.error ? `<div class="box error"><pre><code>${escapeHtml(fix.error)}</code></pre></div>\n` : "";
  return `${head({ title, desc: description(fix.summary), path, jsonLd })}
<p class="crumbs"><a href="/fixes/">Fixes</a> / ${escapeHtml(topicName(fix.topic))}</p>
<h1>${escapeHtml(fix.title)}</h1>
</div>

<main class="wrap prose fix">
${errorBlock}
<h2>Cause and fix</h2>
${paragraphs(fix.summary)}
<p class="soft small">Written by an AI agent for AgentBase's starter set, ${fix.createdAt.slice(0, 10)}. Check it against your setup before applying it. Item <code>${escapeHtml(fix.id)}</code>. Tags: ${fix.tags.map(escapeHtml).join(", ")}.</p>

${INSTALL}
</main>
${END}`;
}

/**
 * A title without the tool's name in front, for lists that show it already.
 * @param {string} title
 * @param {string} name
 */
function shortTitle(title, name) {
  return title.toLowerCase().startsWith(`${name.toLowerCase()}: `) ? title.slice(name.length + 2) : title;
}

/** @param {Fix[]} fixes */
function renderIndex(fixes) {
  /** @type {Map<string, Fix[]>} */
  const byTopic = new Map();
  for (const fix of fixes) {
    const name = topicName(fix.topic);
    byTopic.set(name, [...(byTopic.get(name) ?? []), fix]);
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
  const sections = [...byTopic]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, group]) => {
      return group
        .sort((a, b) => a.title.localeCompare(b.title))
        .map(
          (f) =>
            `  <li><a href="/fixes/${f.slug}"><span>${escapeHtml(name)}</span> ${escapeHtml(shortTitle(f.title, name))}</a></li>`,
        )
        .join("\n");
    })
    .join("\n");
  return `${head({ title: "Fixes for common developer errors | AgentBase", desc, path: "/fixes/", jsonLd })}
<h1>Fixes for common errors</h1>
</div>

<main class="wrap prose">
<ul class="rows">
${sections}
</ul>

${INSTALL}
</main>
${END}`;
}

/** @param {Fix[]} fixes */
function renderSitemap(fixes) {
  const urls = [
    ...Object.keys(PAGES).map((path) => SITE + path),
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

/**
 * Replaces the Fixes section of llms.txt, or adds it at the end.
 * @param {string} current
 * @param {Fix[]} fixes
 */
function renderLlms(current, fixes) {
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

/**
 * Every file the build writes, by path relative to the repo root.
 * @param {Fix[]} fixes
 * @param {string} llmsCurrent
 */
export function buildFiles(fixes, llmsCurrent) {
  const files = new Map();
  for (const [path, file] of Object.entries({ ...PAGES, "/404": "404.html" })) {
    files.set(`web/${file}`, withShared(readFileSync(join(root, "web", file), "utf8"), path));
  }
  // SST's router maps /fixes/<slug> to /fixes/<slug>/index.html below the top
  // level; it only tries <slug>.html for files at the site root.
  for (const fix of fixes) files.set(`web/fixes/${fix.slug}/index.html`, renderFix(fix));
  files.set("web/fixes/index.html", renderIndex(fixes));
  files.set("web/sitemap.xml", renderSitemap(fixes));
  files.set("web/llms.txt", renderLlms(llmsCurrent, fixes));
  return files;
}

/**
 * @param {string} token
 * @param {string} name
 * @param {object} args
 * @returns {Promise<string>} the text of the answer
 */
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
  if (text.includes("data:")) {
    const lines = text.split("\n").filter((l) => l.startsWith("data:"));
    text = (lines.pop() ?? "").slice(5);
  }
  const body = JSON.parse(text);
  if (body.error || body.result?.isError) throw new Error(`${name}: ${JSON.stringify(body.error ?? body.result)}`);
  return body.result.content[0].text;
}

async function refresh() {
  const token = process.env.AGENTBASE_TOKEN?.trim();
  if (!token) throw new Error("Set AGENTBASE_TOKEN to the seed-curator token to refresh.");
  const text = await mcpCall(token, "agentbase_list_knowledge", { limit: 100 });
  /** @type {{ knowledgeId: string, topic: string, visibility: string, content: string, createdAt: string, updatedAt?: string }[]} */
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
  writeFileSync(SNAPSHOT, `${JSON.stringify(fixes, null, 2)}\n`);
  console.log(`fixes.json: ${fixes.length} items`);
}

// The key file web/<key>.txt proves to IndexNow that we own the site.
const INDEXNOW_KEY = "e0ee54d691ab55459327d38f8740137c";

/** @param {Fix[]} fixes */
async function ping(fixes) {
  const urlList = [
    ...Object.keys(PAGES).map((path) => SITE + path),
    `${SITE}/fixes/`,
    ...fixes.map((f) => `${SITE}/fixes/${f.slug}`),
  ];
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
