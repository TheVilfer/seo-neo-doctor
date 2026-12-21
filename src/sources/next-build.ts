import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { parseHtml } from "../html.ts";
import { toPath, type Site } from "../model.ts";
import { parseSitemap } from "../sitemap.ts";
import type { SourceModel } from "./next-source.ts";
import { routePattern } from "./routes.ts";
import { mergeSitemaps, safeDecode, staleness } from "./static-build.ts";

interface PrerenderManifest {
  routes: Record<string, { srcRoute: string | null; initialStatus?: number }>;
}
interface Matcher { regex: string; internal?: boolean }
interface RoutesManifest {
  basePath?: string;
  headers?: (Matcher & { headers: { key: string; value: string }[]; has?: unknown; missing?: unknown })[];
  redirects?: Matcher[];
  rewrites?: Matcher[] | Record<string, Matcher[]>;
}

const INTERNAL = /^\/(?:_not-found|_global-error|_error|_app|_document|404|500)$/;

/** Reads prerendered output of both Next.js routers. Undefined without a build. */
export function readNextBuild(cwd: string, source: SourceModel): Site | undefined {
  const dist = join(cwd, ".next");
  const buildId = join(dist, "BUILD_ID");
  if (!existsSync(join(dist, "prerender-manifest.json")) || !existsSync(buildId)) return undefined;
  const json = <T>(name: string, fallback: T): T =>
    existsSync(join(dist, name)) ? (JSON.parse(readFileSync(join(dist, name), "utf8")) as T) : fallback;

  const prerendered = json<PrerenderManifest>("prerender-manifest.json", { routes: {} }).routes;
  const manifest = json<RoutesManifest>("routes-manifest.json", {});
  const basePath = manifest.basePath ?? "";
  const site: Site = { layer: "build", pages: new Map(), notChecked: [], complete: true };
  // Conditional headers depend on the request, so they are left to the live check.
  const headers = (manifest.headers ?? [])
    .filter((rule) => !rule.has && !rule.missing)
    .map((rule) => ({
      pattern: new RegExp(rule.regex),
      values: rule.headers.filter(({ key }) => key.toLowerCase() === "x-robots-tag").map(({ value }) => value),
    }))
    .filter(({ values }) => values.length > 0);

  const add = (route: string, base: string, srcRoute: string, initialStatus = 200) => {
    if (INTERNAL.test(route) || !existsSync(`${base}.html`)) return;
    const meta = existsSync(`${base}.meta`)
      ? (JSON.parse(readFileSync(`${base}.meta`, "utf8")) as { status?: number; headers?: Record<string, string | string[]> })
      : {};
    const path = toPath(basePath + route);
    site.pages.set(path, {
      path,
      status: meta.status ?? initialStatus,
      html: parseHtml(readFileSync(`${base}.html`, "utf8")),
      xRobotsTag: [
        ...[meta.headers?.["x-robots-tag"] ?? []].flat(),
        ...headers.filter(({ pattern }) => pattern.test(basePath + route)).flatMap(({ values }) => values),
      ],
      route: srcRoute,
    });
  };
  const app = join(dist, "server/app");
  const pagesDir = join(dist, "server/pages");
  for (const [route, info] of Object.entries(prerendered)) {
    const file = route === "/" ? "index" : route;
    const dir = existsSync(join(app, `${file}.html`)) ? app : pagesDir;
    add(route, join(dir, file), info.srcRoute ?? route, info.initialStatus);
  }
  // Pages Router pages without data are plain HTML and are not in the manifest.
  for (const [route, file] of Object.entries(json<Record<string, string>>("server/pages-manifest.json", {}))) {
    if (file.endsWith(".html") && !site.pages.has(toPath(basePath + route))) {
      add(route, join(dist, "server", file.slice(0, -".html".length)), route);
    }
  }

  const read = (name: string) => {
    const body = join(app, `${name}.body`);
    if (existsSync(body)) return { text: readFileSync(body, "utf8"), file: generator(cwd, name) };
    const file = `public/${name}`;
    return existsSync(join(cwd, file)) ? { text: readFileSync(join(cwd, file), "utf8"), file } : undefined;
  };
  site.robots = read("robots.txt");
  if (!site.robots) site.notChecked.push({ layer: "build", target: "/robots.txt", reason: "not in the build output; use --url" });
  const xml = read("sitemap.xml") ?? read("sitemap-index.xml");
  const sitemap = mergeSitemaps(xml && parseSitemap(xml.text), (url) => read(new URL(url).pathname.slice(1))?.text);
  if (sitemap) site.sitemap = { ...sitemap, file: xml?.file };
  else site.notChecked.push({ layer: "build", target: "/sitemap.xml", reason: "no readable sitemap in the build output; use --url" });

  const built = new Set([...site.pages.values()].map((page) => page.route));
  for (const segment of source.segments) {
    if (segment.kind === "page" && !built.has(segment.route)) {
      site.complete = false;
      site.notChecked.push({ layer: "build", target: segment.route, reason: "rendered on request; use --url" });
    }
  }
  const stale = staleness(cwd, buildId, source.files.keys());
  if (stale) site.notChecked.push({ layer: "build", target: ".next", reason: stale });

  site.resolve = resolver(cwd, site, basePath, manifest, [
    ...Object.values(json<Record<string, string>>("app-path-routes-manifest.json", {})),
    ...Object.keys(json<Record<string, string>>("server/pages-manifest.json", {})),
  ]);
  return site;
}

function resolver(cwd: string, site: Site, basePath: string, manifest: RoutesManifest, routes: string[]) {
  const publicDir = join(cwd, "public");
  const files = new Set(
    existsSync(publicDir) ? readdirSync(publicDir, { recursive: true }).map((file) => `/${String(file).replaceAll("\\", "/")}`) : []
  );
  const patterns = routes.filter((route) => !INTERNAL.test(route)).map(routePattern);
  const rewrites = Array.isArray(manifest.rewrites) ? manifest.rewrites : Object.values(manifest.rewrites ?? {}).flat();
  const moved = [...(manifest.redirects ?? []), ...rewrites].filter((rule) => !rule.internal).map((rule) => new RegExp(rule.regex));
  return (path: string): boolean | undefined => {
    if (site.pages.has(path)) return true;
    // Outside basePath another application may answer.
    if (basePath && path !== basePath && !path.startsWith(`${basePath}/`)) return undefined;
    const local = safeDecode(path.slice(basePath.length) || "/");
    if (files.has(local) || local.startsWith("/_next/")) return true;
    // The manifest writes redirects, rewrites and headers with basePath, routes without it.
    const onRequest = patterns.some((pattern) => pattern.test(local)) || moved.some((pattern) => pattern.test(safeDecode(path)));
    return onRequest ? undefined : false;
  };
}

/** The source file that produces robots.txt or sitemap.xml. */
function generator(cwd: string, name: string): string | undefined {
  const stem = name.replace(/\.\w+$/, "");
  return ["app", "src/app"]
    .flatMap((root) => [`${root}/${name}`, `${root}/${stem}.ts`, `${root}/${stem}.js`, `${root}/${name}/route.ts`, `${root}/${name}/route.js`])
    .find((file) => existsSync(join(cwd, file)) && statSync(join(cwd, file)).isFile());
}
