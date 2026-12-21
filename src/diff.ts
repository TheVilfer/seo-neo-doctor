import { sitemapPaths, toPath, type Finding, type Page, type Severity, type Site } from "./model.ts";
import { checkRobots, parseRobots } from "./robots.ts";
import { locate } from "./rules/context.ts";
import { noindexAgents } from "./rules/agents.ts";
import type { SourceModel } from "./sources/next-source.ts";

const FIX = "Deploy the current build, or find what changes the response: proxy, CDN, headers or environment.";

/** Compares what was built with what production serves. Hosts are ignored. */
export function diffSites(build: Site, live: Site, source: SourceModel | undefined): Finding[] {
  const findings: Finding[] = [];
  const add = (
    severity: Severity, field: string, actual: string, expected: string, pages: string[], route?: string
  ) => {
    findings.push({
      rule: `diff/${field}`, layer: "live", severity,
      message: `Production differs from the build: ${field}`,
      actual, expected, fix: FIX, pages, location: locate(source, route),
    });
  };

  for (const [path, built] of build.pages) {
    const served = live.pages.get(path);
    if (!served) continue;
    if (served.status !== built.status) {
      add("error", "status", String(served.status), String(built.status), [path], built.route);
      continue;
    }
    for (const [field, severity, read] of FIELDS) {
      const actual = read(served);
      const expected = read(built);
      if (actual !== expected) add(severity, field, actual, expected, [path], built.route);
    }
  }

  if (build.robots && live.robots) {
    const [before, after] = [parseRobots(build.robots.text), parseRobots(live.robots.text)];
    const paths = new Set(["/", ...sitemapPaths(build)]);
    for (const token of ["Googlebot", "YandexBot", "Bingbot", "OAI-SearchBot"]) {
      const changed = [...paths].filter(
        (path) => checkRobots(before, [token], path).allowed !== checkRobots(after, [token], path).allowed
      );
      if (changed.length > 0) add("error", "robots.txt", `different access for ${token}`, "the same access", changed);
    }
    if (normalizeText(build.robots.text) !== normalizeText(live.robots.text)) {
      add("info", "robots.txt text", "different text", "the same text", ["/robots.txt"]);
    }
  }
  if (build.sitemap && live.sitemap) {
    const [before, after] = [sitemapPaths(build), sitemapPaths(live)];
    const missing = [...before].filter((path) => !after.has(path));
    const extra = [...after].filter((path) => !before.has(path));
    if (missing.length > 0) add("warning", "sitemap", "missing in production", "listed", missing);
    if (extra.length > 0) add("warning", "sitemap", "only in production", "not listed", extra);
  }
  return findings;
}

const FIELDS: [string, Severity, (page: Page) => string][] = [
  ["noindex", "error", (page) => noindexAgents(page).toSorted().join(", ") || "none"],
  ["canonical", "error", (page) => page.html.canonicals.map((url) => toPath(url)).join(", ") || "none"],
  ["title", "warning", (page) => page.html.title ?? "none"],
  ["description", "warning", (page) => page.html.description ?? "none"],
  ["h1", "warning", (page) => page.html.h1.join(" | ") || "none"],
  ["json-ld types", "warning", (page) => page.html.jsonLd.map(({ raw }) => typeOf(raw)).toSorted().join(", ") || "none"],
];

function typeOf(raw: string): string {
  try {
    const data = JSON.parse(raw) as Record<string, unknown>;
    const nodes = Array.isArray(data["@graph"]) ? (data["@graph"] as Record<string, unknown>[]) : [data].flat();
    return nodes.map((node) => String(node["@type"])).join("+");
  } catch {
    return "invalid";
  }
}

const normalizeText = (text: string): string =>
  text.replace(/https?:\/\/[^\s/]+/g, "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean).join("\n");
