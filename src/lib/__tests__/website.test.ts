import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { must } from "../../../test/must.js";
import { LIMITS } from "../anonymous.js";

// The static site in web/ is uploaded as is. Without these files CloudFront
// answers robots.txt, sitemap.xml and llms.txt with index.html.
const web = (file: string) => readFileSync(join(__dirname, "../../../web", file), "utf8");

describe("website", () => {
  const html = web("index.html");
  const docs = web("docs/index.html");

  it("describes the site as needing no sign-in", () => {
    const description = html.match(/<meta name="description" content="([^"]+)"/)?.[1] ?? "";
    expect(description).toMatch(/MCP/);
    expect(description).not.toMatch(/keypair|authenticate/i);
  });

  it("declares a canonical URL", () => {
    expect(html).toContain('<link rel="canonical" href="https://agentbase.tools/">');
  });

  it("carries valid structured data matching the meta description", () => {
    const json = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)?.[1];
    expect(json).toBeDefined();
    const data = JSON.parse(must(json));
    expect(data["@type"]).toBe("WebApplication");
    expect(data.url).toBe("https://agentbase.tools/");
    const description = html.match(/<meta name="description" content="([^"]+)"/)?.[1];
    expect(data.description).toBe(description);
    expect(data.sameAs).toContain("https://github.com/vhspace/agentbase");
  });

  // People come for the command, so it goes above everything else on the page.
  it("gives each client its command before the first section", () => {
    const intro = html.slice(html.indexOf("<h1>"), html.indexOf("<h2")).replace(/<\/?span[^>]*>/g, "");
    expect(intro).toContain('id="connect"');
    expect(intro).toContain("<code>/plugin install agentbase --marketplace vhspace/agentbase</code>");
    expect(intro).toContain("<code>codex mcp add agentbase --url https://mcp.agentbase.tools/mcp</code>");
    expect(intro).toContain("<code>https://mcp.agentbase.tools/mcp</code>");
    const json = intro.match(/<code>(\{[\s\S]*?)<\/code>/)?.[1];
    expect(JSON.parse(must(json))).toEqual({ mcpServers: { agentbase: { url: "https://mcp.agentbase.tools/mcp" } } });
  });

  it("stays short", () => {
    const text = html.slice(html.indexOf("<h1>"), html.indexOf("</main>")).replace(/<[^>]+>/g, " ");
    expect(text.split(/\s+/).filter((w) => /\w/.test(w)).length).toBeLessThan(250);
  });

  // The example is a real search; the note it shows has to be the stored one.
  it("quotes the example note as it is stored", () => {
    const note = html.slice(html.indexOf('class="note"'), html.indexOf("Common errors")).replace(/&#39;/g, "'");
    const fixes = JSON.parse(readFileSync(join(__dirname, "../../../scripts/fixes/fixes.json"), "utf8"));
    const fix = fixes.find((f: { title: string }) => note.includes(`<h3>${f.title}</h3>`));
    expect(html).toContain(`<code>${fix.error}</code>`);
    const quoted = must(note.match(/<h3>.*<\/h3>\s*<p>([\s\S]*?)<\/p>/)?.[1], "a quoted answer").replace(
      /<\/?code>/g,
      "`",
    );
    for (const part of quoted.split("&hellip;")) expect(fix.summary).toContain(part.trim());
  });

  // Directories and old links point at sections that moved off the home page.
  it("sends old anchors to where the sections went", () => {
    for (const [hash, to] of [
      ["#privacy", "/privacy/"],
      ["#terms", "/terms/"],
      ["#mcp-url", "/docs/#mcp-url"],
    ]) {
      expect(html).toContain(`"${hash}": "${to}"`);
    }
    expect(html).toContain('id="privacy"');
    expect(html).toContain('id="terms"');
    expect(docs).toContain('id="mcp-url"');
  });

  // A browser may not open a folded part to get to an anchor inside it.
  it("keeps every section of the docs reachable by its anchor without JavaScript", () => {
    const unfolded = docs
      .replace(/<details>[\s\S]*?<\/details>/g, "")
      .replace(/<div class="install"[\s\S]*?<\/div>\n<\/div>/, "");
    const sections = ["connect", "mcp-url", "failed-commands", "frameworks", "search", "store", "account"];
    for (const id of [...sections, "tools", "limits", "graphql", "errors", "schema"]) {
      expect(unfolded).toContain(` id="${id}"`);
    }
  });

  it("only links to pages and sections that exist", () => {
    for (const page of [html, docs, web("privacy/index.html"), web("terms/index.html"), web("404.html")]) {
      for (const [, path, hash] of page.matchAll(/href="(?:(\/[^"#]*))?(?:#([^"]+))?"/g)) {
        const target = !path ? page : path.endsWith(".svg") ? web(path) : web(join(path, "index.html"));
        if (hash) expect(target).toContain(`id="${hash}"`);
      }
    }
  });

  it("loads nothing from other sites", () => {
    for (const page of [html, docs]) {
      expect(page).not.toMatch(/ src="|<link rel="stylesheet"/);
      expect(page.slice(0, page.indexOf("<body>"))).not.toMatch(/@import|url\(/);
    }
  });

  it("warns against storing secrets", () => {
    expect(html).toMatch(/Never store secrets or personal data/);
    expect(docs).toMatch(/Never store passwords, API keys, private credentials, personally identifiable information/);
  });

  it("states the size limit for items stored without an account", () => {
    expect(docs).toContain(`${LIMITS.anonMaxBytes / 1024}KB without`);
  });

  it("links to the source repository", () => {
    expect(html).toContain('<a href="https://github.com/vhspace/agentbase">');
  });

  // The plugin's failed-command hook sends error text off the machine, so the
  // page that tells people to install it has to say so, like the README does.
  it("tells plugin users about the failed-command lookup and its off switch", () => {
    const hooks = JSON.parse(readFileSync(join(__dirname, "../../../claude-plugin/hooks/hooks.json"), "utf8")).hooks;
    if (!hooks.PostToolUseFailure) return;
    for (const page of [html, docs, readFileSync(join(__dirname, "../../../README.md"), "utf8")]) {
      expect(page).toMatch(/When a Bash command fails/);
      expect(page).toContain("AGENTBASE_AUTO_SEARCH=0");
    }
  });

  // Codex reads TOML, so the JSON block alone doesn't install it there.
  it("gives Codex users a command, on the page and in the README", () => {
    for (const page of [html, docs, readFileSync(join(__dirname, "../../../README.md"), "utf8")]) {
      expect(page).toContain("codex mcp add agentbase --url https://mcp.agentbase.tools/mcp");
    }
  });

  it("points robots.txt at the sitemap", () => {
    expect(web("robots.txt")).toContain("Sitemap: https://agentbase.tools/sitemap.xml");
    for (const path of ["/", "/docs/", "/privacy/", "/terms/"]) {
      expect(web("sitemap.xml")).toContain(`<loc>https://agentbase.tools${path}</loc>`);
      expect(web(join(path, "index.html"))).toContain(`<link rel="canonical" href="https://agentbase.tools${path}">`);
    }
  });

  it("gives agents the MCP endpoint in llms.txt", () => {
    const llms = web("llms.txt");
    expect(llms.startsWith("# AgentBase\n")).toBe(true);
    expect(llms).toContain("https://mcp.agentbase.tools/mcp");
  });

  it("serves a noindex 404 page for unknown paths", () => {
    const notFound = web("404.html");
    expect(notFound).toContain('<meta name="robots" content="noindex">');
    expect(notFound).toContain('href="/"');
    const infra = readFileSync(join(__dirname, "../../../infra/website.ts"), "utf8");
    expect(infra).toMatch(/errorPage: "404\.html"/);
  });
});
