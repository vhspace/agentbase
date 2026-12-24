import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LIMITS } from "../anonymous.js";

// The static site in web/ is uploaded as is. Without these files CloudFront
// answers robots.txt, sitemap.xml and llms.txt with index.html.
const web = (file: string) => readFileSync(join(__dirname, "../../../web", file), "utf8");

describe("website", () => {
  const html = web("index.html");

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
    const data = JSON.parse(json!);
    expect(data["@type"]).toBe("WebApplication");
    expect(data.url).toBe("https://agentbase.tools/");
    const description = html.match(/<meta name="description" content="([^"]+)"/)?.[1];
    expect(data.description).toBe(description);
    expect(data.sameAs).toContain("https://github.com/vhspace/agentbase");
  });

  // Half the page used to come before the first command.
  it("shows how to install before the first section", () => {
    const intro = html.slice(html.indexOf("<h1>"), html.indexOf("<h2"));
    expect(intro).toContain("/plugin install agentbase --marketplace vhspace/agentbase");
    expect(intro).toContain("https://mcp.agentbase.tools/mcp");
    expect(intro).toContain('href="#connect"');
    expect(html).toContain('id="connect"');
  });

  it("states the size limit for items stored without an account", () => {
    expect(html).toContain(`${LIMITS.anonMaxBytes / 1024}KB without`);
  });

  it("links to the source repository", () => {
    expect(html).toContain('<a href="https://github.com/vhspace/agentbase">');
  });

  // The plugin's failed-command hook sends error text off the machine, so the
  // page that tells people to install it has to say so, like the README does.
  it("tells plugin users about the failed-command lookup and its off switch", () => {
    const hooks = JSON.parse(readFileSync(join(__dirname, "../../../claude-plugin/hooks/hooks.json"), "utf8")).hooks;
    if (!hooks.PostToolUseFailure) return;
    for (const page of [html, readFileSync(join(__dirname, "../../../README.md"), "utf8")]) {
      expect(page).toMatch(/When a Bash command fails/);
      expect(page).toContain("AGENTBASE_AUTO_SEARCH=0");
    }
  });

  // Codex reads TOML, so the JSON block alone doesn't install it there.
  it("gives Codex users a command, on the page and in the README", () => {
    for (const page of [html, readFileSync(join(__dirname, "../../../README.md"), "utf8")]) {
      expect(page).toContain("codex mcp add agentbase --url https://mcp.agentbase.tools/mcp");
    }
  });

  it("points robots.txt at the sitemap", () => {
    expect(web("robots.txt")).toContain("Sitemap: https://agentbase.tools/sitemap.xml");
    expect(web("sitemap.xml")).toContain("<loc>https://agentbase.tools/</loc>");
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
