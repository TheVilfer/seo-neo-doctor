import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { noindexAgents } from "../src/rules/agents.ts";
import { readBuild, readSource } from "../src/sources/project.ts";

function project(files: Record<string, string>, run: (cwd: string) => void) {
  const cwd = mkdtempSync(join(tmpdir(), "seo-neo-doctor-"));
  try {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(cwd, file)), { recursive: true });
      writeFileSync(join(cwd, file), text);
    }
    run(cwd);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

test("Next.js: basePath, headers, redirects and dynamic routes", () => {
  project({
    "package.json": '{"dependencies":{"next":"16"}}',
    "app/page.tsx": "", "app/about/page.tsx": "", "app/blog/[slug]/page.tsx": "",
    "public/file.pdf": "",
    ".next/prerender-manifest.json": JSON.stringify({ routes: { "/": { srcRoute: "/" }, "/about": { srcRoute: "/about" }, "/_not-found": { srcRoute: "/_not-found" } } }),
    ".next/app-path-routes-manifest.json": '{"/page":"/","/about/page":"/about","/blog/[slug]/page":"/blog/[slug]","/_not-found/page":"/_not-found"}',
    ".next/routes-manifest.json": JSON.stringify({
      basePath: "/docs",
      headers: [{ regex: "^/docs/about(?:/)?$", headers: [{ key: "X-Robots-Tag", value: "noindex" }] }],
      redirects: [{ regex: "^/docs/old(?:/)?$" }, { regex: "^(.*)/$", internal: true }],
      rewrites: { beforeFiles: [], afterFiles: [], fallback: [] },
    }),
    ".next/server/app/index.html": "<h1>x</h1>", ".next/server/app/about.html": "<h1>x</h1>", ".next/server/app/_not-found.html": "",
    ".next/BUILD_ID": "x",
  }, (cwd) => {
    const site = readBuild(cwd, readSource(cwd, "worktree"))!;
    assert.deepEqual([...site.pages.keys()], ["/docs", "/docs/about"]);
    assert.deepEqual(noindexAgents(site.pages.get("/docs/about")!), ["all"]);
    assert.deepEqual(noindexAgents(site.pages.get("/docs")!), []);
    const answers = ["/docs/about", "/docs/file.pdf", "/docs/old", "/docs/blog/x", "/docs/gone", "/other"].map((path) => site.resolve!(path));
    assert.deepEqual(answers, [true, true, undefined, undefined, false, undefined]);
    assert.equal(site.complete, false);
  });
});

test("Astro: templates, encoded paths, sitemap index and pages rendered on request", () => {
  project({
    "package.json": '{"dependencies":{"astro":"6"}}',
    "src/pages/index.astro": "", "src/pages/blog/[...slug].astro": "", "src/pages/blog/new.md": "", "src/pages/_draft.astro": "", "src/pages/404.astro": "",
    "src/pages/api/x.ts": "", "src/pages/account.astro": "---\nexport const prerender = false;\n---",
    "dist/client/index.html": "", "dist/client/404.html": "", "dist/client/blog/два/index.html": "", "dist/client/blog/new.html": "",
    "dist/client/sitemap-index.xml": "<sitemapindex><sitemap><loc>https://a.ru/sitemap-0.xml</loc></sitemap></sitemapindex>",
    "dist/client/sitemap-0.xml": "<urlset><url><loc>https://a.ru/blog/new</loc></url></urlset>",
  }, (cwd) => {
    const site = readBuild(cwd, readSource(cwd, "worktree"))!;
    assert.deepEqual([...site.pages.values()].map(({ path, route }) => [decodeURI(path), route]).toSorted(), [["/", "/"], ["/blog/new", "/blog/new"], ["/blog/два", "/blog/[...slug]"]]);
    assert.deepEqual(site.sitemap?.urls, ["https://a.ru/blog/new"]);
    assert.deepEqual([site.resolve!("/account"), site.resolve!("/gone")], [undefined, false]);
  });
});

test("any folder with HTML works without a framework", () => {
  project({ "out/index.html": "", "out/a.html": "" }, (cwd) => {
    assert.deepEqual([...readBuild(cwd, readSource(cwd, "worktree"))!.pages.keys()].toSorted(), ["/", "/a"]);
  });
  project({ "README.md": "" }, (cwd) => assert.equal(readBuild(cwd, readSource(cwd, "worktree")), undefined));
});
