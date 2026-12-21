import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { parseHtml } from "../html.ts";
import { toPath, type Site, type SitemapFile } from "../model.ts";
import { parseSitemap, type Sitemap } from "../sitemap.ts";
import { bySpecificity, routePattern } from "./routes.ts";

/** Reads a folder of finished HTML: Astro, a static export or any generator. */
export function readStaticBuild(root: string, routes: string[], onRequest: string[]): Site {
  const site: Site = { layer: "build", pages: new Map(), notChecked: [], complete: onRequest.length === 0 };
  const files = new Set(
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name).slice(root.length).replaceAll("\\", "/"))
  );
  const patterns = routes.toSorted(bySpecificity).map((route) => ({ route, pattern: routePattern(route) }));
  for (const file of files) {
    if (!file.endsWith(".html") || /^\/(?:404|500)(?:\/index)?\.html$/.test(file)) continue;
    const path = toPath(encodeURI(file.replace(/(?:index)?\.html$/, "")) || "/");
    const decoded = decodeURI(path);
    site.pages.set(path, {
      path,
      status: 200,
      html: parseHtml(readFileSync(join(root, file), "utf8")),
      xRobotsTag: [],
      route: patterns.find(({ pattern }) => pattern.test(decoded))?.route,
    });
  }
  const dynamic = onRequest.map(routePattern);
  site.resolve = (path) => {
    const decoded = safeDecode(path);
    if (site.pages.has(path) || files.has(decoded)) return true;
    return dynamic.some((pattern) => pattern.test(decoded)) ? undefined : false;
  };
  const read = (name: string) => (files.has(name) ? readFileSync(join(root, name), "utf8") : undefined);
  const robots = read("/robots.txt");
  if (robots !== undefined) site.robots = { text: robots };
  const name = ["/sitemap.xml", "/sitemap-index.xml"].find((candidate) => files.has(candidate));
  site.sitemap = name ? mergeSitemaps(parseSitemap(read(name)!), (url) => read(new URL(url).pathname)) : undefined;
  if (!robots) site.notChecked.push({ layer: "build", target: "/robots.txt", reason: "not in the build output" });
  if (!site.sitemap) site.notChecked.push({ layer: "build", target: "/sitemap.xml", reason: "no readable sitemap in the build output" });
  for (const route of onRequest) {
    site.notChecked.push({ layer: "build", target: route, reason: "rendered on request; use --url" });
  }
  return site;
}

/** Follows a sitemap index into the files it lists. */
export function mergeSitemaps(main: Sitemap | undefined, read: (url: string) => string | undefined): SitemapFile | undefined {
  if (!main || main.kind === "urlset") return main;
  const parts = main.urls.flatMap((url) => {
    const text = read(url);
    return (text && parseSitemap(text)) || [];
  });
  if (parts.length === 0) return undefined;
  return {
    urls: parts.flatMap((part) => part.urls),
    lastmods: parts.flatMap((part) => part.lastmods),
    invalid: [...main.invalid, ...parts.flatMap((part) => part.invalid)],
  };
}

export function safeDecode(path: string): string {
  try {
    return decodeURI(path);
  } catch {
    // A malformed escape is compared as written.
    return path;
  }
}

/** Newest source files that the build does not contain yet. */
export function staleness(cwd: string, marker: string, files: Iterable<string>): string | undefined {
  const builtAt = statSync(marker).mtimeMs;
  const newer = [...files].filter((file) => existsSync(join(cwd, file)) && statSync(join(cwd, file)).mtimeMs > builtAt);
  return newer.length > 0 ? `the build is older than ${newer.length} file(s), e.g. ${newer[0]}; run the build again` : undefined;
}
