import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as pages from "../../../scripts/fixes/build.mjs";

const root = join(__dirname, "../../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

describe("fix pages", () => {
  const fixes = pages.loadFixes();

  // web/ is uploaded as is, so the generated pages are committed. They have to
  // match what the script makes from fixes.json, or a rerun would change them.
  it("are up to date with fixes.json", () => {
    const llmsBefore = read("web/llms.txt").split("\n## Fixes\n")[0] + "\n";
    const files: Map<string, string> = pages.buildFiles(fixes, llmsBefore);
    for (const [path, content] of files) expect(read(path), path).toBe(content);
    const onDisk = (readdirSync(join(root, "web/fixes"), { recursive: true }) as string[])
      .filter((f) => f.endsWith(".html"))
      .map((f) => `web/fixes/${f}`)
      .sort();
    expect(onDisk).toEqual([...files.keys()].filter((p) => p.startsWith("web/fixes/")).sort());
  });

  it("give every fix a unique slug in the sitemap and llms.txt", () => {
    const slugs = fixes.map((f: { slug: string }) => f.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    const sitemap = read("web/sitemap.xml");
    const llms = read("web/llms.txt");
    for (const slug of slugs) {
      expect(sitemap).toContain(`<loc>https://agentbase.tools/fixes/${slug}</loc>`);
      expect(llms).toContain(`(https://agentbase.tools/fixes/${slug})`);
    }
    expect(sitemap).toContain("<loc>https://agentbase.tools/</loc>");
  });

  it("escape stored text and keep it out of script tags", () => {
    const html: string = pages.renderFix({
      id: "01TEST",
      slug: "x",
      topic: "software.test",
      title: '<img src=x onerror="alert(1)">',
      error: "</script><script>alert(2)</script>",
      summary: "Run `<b>rm</b>` then </script>",
      tags: ["<t>"],
      createdAt: "2026-12-24T00:00:00.000Z",
      updatedAt: "2026-12-24T00:00:00.000Z",
    });
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<b>");
    expect(html).not.toContain("<t>");
    expect(html).toContain("<code>&lt;b&gt;rm&lt;/b&gt;</code>");
    // The page's own two: structured data and the copy button.
    expect(html.match(/<\/script>/g)).toHaveLength(2);
    expect(html.match(/<script/g)).toHaveLength(2);
  });

  it("split a summary into paragraphs without losing or reordering text", () => {
    for (const fix of fixes) {
      const text = pages
        .paragraphs(fix.summary)
        .replace(/^<p>|<\/p>$/g, "")
        .replaceAll("</p>\n<p>", " ");
      expect(text).toBe(pages.inlineCode(fix.summary));
    }
  });

  it("cut long slugs at a whole word and keep short ones whole", () => {
    expect(pages.slugFor("pip: error: externally-managed-environment (PEP 668)")).toBe(
      "pip-error-externally-managed-environment-pep-668",
    );
    const long = pages.slugFor("word ".repeat(40));
    expect(long.length).toBeLessThanOrEqual(80);
    expect(long.endsWith("word")).toBe(true);
  });

  it("publish the IndexNow key the --ping step uses", () => {
    const key = read("scripts/fixes/build.mjs").match(/INDEXNOW_KEY = "([0-9a-f]{32})"/)?.[1];
    expect(key).toBeDefined();
    expect(read(`web/${key}.txt`)).toBe(key);
  });

  it("are linked from the home page", () => {
    expect(read("web/index.html")).toContain('href="/fixes/"');
  });
});
