import assert from "node:assert/strict";
import { test } from "node:test";

import { diffSites } from "../src/diff.ts";
import { parseHtml } from "../src/html.ts";
import type { Site } from "../src/model.ts";
import { checkRobots, parseRobots } from "../src/robots.ts";
import { toText } from "../src/report.ts";
import { checkSite } from "../src/rules/index.ts";
import { parseSitemap } from "../src/sitemap.ts";

const ORIGIN = "https://a.ru";
const head = (path: string, extra = "") => `<head><link rel="canonical" href="${ORIGIN}${path}">${extra}</head>`;
const CORE = /^(?:canonical\/target|indexing\/noindex|robots\/blocks-search|jsonld\/valid)$/;
const core = (s: Site) => checkSite(s, undefined).filter((f) => CORE.test(f.rule));

function site(pages: Record<string, string>, options: { robots?: string; listed?: string[]; layer?: "build" | "live"; origin?: string; header?: string } = {}): Site {
  return {
    layer: options.layer ?? "build",
    origin: options.origin,
    pages: new Map(Object.entries(pages).map(([path, html]) => [path, { path, status: 200, html: parseHtml(html), xRobotsTag: options.header ? [options.header] : [] }])),
    robots: { text: options.robots ?? "" },
    sitemap: { urls: (options.listed ?? Object.keys(pages)).map((path) => ORIGIN + path), lastmods: [], invalid: [] },
    complete: false,
    notChecked: [],
  };
}
const ids = (s: Site) => core(s).map((f) => `${f.severity} ${f.rule}`);

test("a healthy site has no findings", () => {
  assert.deepEqual(ids(site({ "/": head(""), "/a": head("/a/", `<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"WebSite"}]}</script>`) })), []);
});

test("canonical/target", () => {
  const html = (href: string) => `<link rel="canonical" href="${href}">`;
  const of = (href: string, options = {}) => ids(site({ "/a": html(href) }, options));
  assert.deepEqual(of("http://localhost:3000/a"), ["error canonical/target"]);
  assert.deepEqual(of("https://x.vercel.app/a"), ["error canonical/target"]);
  assert.deepEqual(of(`${ORIGIN}/b`), ["error canonical/target"]);
  assert.deepEqual(of("https://www.a.ru/a"), ["error canonical/target"]);
  assert.deepEqual(of("/a"), ["warning canonical/target"]);
  // A duplicate that is not in the sitemap may point elsewhere.
  assert.deepEqual(of(`${ORIGIN}/b`, { listed: ["/b"] }), []);
});

test("indexing/noindex", () => {
  const meta = head("/a", `<meta name="googlebot" content="NOINDEX, follow">`);
  assert.deepEqual(ids(site({ "/a": meta })), ["error indexing/noindex"]);
  assert.deepEqual(ids(site({ "/a": meta }, { listed: ["/"] })), []);
  assert.deepEqual(ids(site({ "/a": head("/a") }, { header: "noindex" })), ["error indexing/noindex"]);
  assert.deepEqual(ids(site({ "/a": head("/a") }, { header: "unavailable_after: 25 Jun 2030" })), []);
});

test("jsonld/valid", () => {
  const ld = (json: string) => ids(site({ "/a": head("/a", `<script type="application/ld+json">${json}</script>`) }));
  assert.deepEqual(ld(`{"@context":"https://schema.org","@type":"Article",}`), ["error jsonld/valid"]);
  assert.deepEqual(ld(`{"@type":"Article"}`), ["error jsonld/valid"]);
  assert.deepEqual(ld(`[{"@context":"http://schema.org/","@type":["Article"]}]`), []);
});

test("robots.txt groups follow RFC 9309", () => {
  const robots = parseRobots("User-agent: *\nDisallow: /\n\nUser-agent: Googlebot\nClean-param: a /\nDisallow: /x\nAllow: /x/open$\nDisallow:\n");
  assert.equal(checkRobots(robots, ["Googlebot"], "/").allowed, true);
  assert.equal(checkRobots(robots, ["Googlebot"], "/x/1").allowed, false);
  assert.equal(checkRobots(robots, ["Googlebot"], "/x/open").allowed, true);
  assert.equal(checkRobots(robots, ["YandexBot", "Yandex"], "/").allowed, false);
  assert.equal(checkRobots(parseRobots("User-agent: a\nUser-agent: b\nDisallow: /"), ["a"], "/").allowed, false);
});

test("robots/blocks-search ignores training crawlers", () => {
  const of = (robots: string) => core(site({ "/": head("") }, { robots })).map((f) => f.message);
  assert.deepEqual(of("User-agent: GPTBot\nDisallow: /"), []);
  assert.deepEqual(of("User-agent: OAI-SearchBot\nDisallow: /"), ["robots.txt blocks ChatGPT search"]);
});

test("the same mistake on many pages is one finding", () => {
  const pages = Object.fromEntries(["/a", "/b", "/c"].map((p) => [p, head("/")]));
  const findings = core(site(pages));
  assert.equal(findings.length, 1);
  assert.deepEqual(findings[0]!.pages, ["/a", "/b", "/c"]);
});

test("an SVG title is not the page title and an HTML page is not a sitemap", () => {
  assert.equal(parseHtml("<svg><title>icon</title></svg><title>Page</title>").title, "Page");
  assert.equal(parseSitemap("<!doctype html><html><loc>https://a.ru</loc></html>"), undefined);
});

test("diff ignores the host and reports real differences", () => {
  const build = site({ "/": head(""), "/a": head("/a") });
  const same = site({ "/": head("").replaceAll(ORIGIN, "https://b.ru"), "/a": head("/a") }, { layer: "live" });
  assert.deepEqual(diffSites(build, same, undefined), []);
  const broken = site({ "/": head(""), "/a": head("/", `<meta name="robots" content="noindex">`) }, { layer: "live", robots: "User-agent: Yandex\nUser-agent: YandexBot\nDisallow: /", listed: ["/"] });
  assert.deepEqual(diffSites(build, broken, undefined).map((f) => f.rule), ["diff/noindex", "diff/canonical", "diff/robots.txt", "diff/robots.txt text", "diff/sitemap"]);
});

test("a line number is given only for a static robots.txt", () => {
  const of = (file: string) => {
    const s = site({ "/": head("") });
    s.robots = { text: "User-agent: *\nDisallow: /", file };
    return core(s)[0]!.location;
  };
  assert.deepEqual(of("public/robots.txt"), { file: "public/robots.txt", line: 2, confidence: "exact" });
  assert.deepEqual(of("app/robots.ts"), { file: "app/robots.ts", confidence: "likely" });
});

test("robots.txt patterns: wildcards, anchors and hostile input", () => {
  const blocks = (pattern: string, path: string) =>
    !checkRobots(parseRobots(`User-agent: *\nDisallow: ${pattern}`), [], path).allowed;
  for (const [pattern, path, expected] of [
    ["/*.pdf$", "/a/b.pdf", true], ["/*.pdf$", "/a.pdf?x", false], ["/a*b*c", "/a1b2c3", true],
    ["/a*b*c", "/a1c2b3", false], ["/a$", "/a", true], ["/a$", "/ab", false], ["*", "/x", true],
    ["/a*a$", "/a", false], ["/a*$", "/abc", true], ["/a.b", "/axb", false], ["/a**b", "/a1b", true],
  ] as const) assert.equal(blocks(pattern, path), expected, `${pattern} ${path}`);
  const started = performance.now();
  blocks(`/${"*a".repeat(5000)}$`, `/${"a".repeat(4000)}b`);
  assert.ok(performance.now() - started < 200);
});

test("site content cannot inject terminal codes or log lines", () => {
  const s = site({ "/a": head("/a", `<script type="application/ld+json">\u001b[2J\n::error::x</script>`) });
  const text = toText({ checked: ["\u009b1m"], findings: checkSite(s, undefined), notChecked: [] });
  assert.doesNotMatch(text, /[\u001b\u009b]|^::/m);
});
