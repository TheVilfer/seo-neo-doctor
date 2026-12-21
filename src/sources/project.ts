import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { Site } from "../model.ts";
import { fileReader, readIndex, readWorktree, type Files } from "./files.ts";
import { readNextBuild } from "./next-build.ts";
import { readNextSource, type Segment, type SourceModel } from "./next-source.ts";
import { readStaticBuild, staleness } from "./static-build.ts";

export type Framework = "next" | "astro" | "static";

const STATIC_DIRS = ["dist", "out", "build", "_site"];

export function detectFramework(cwd: string): Framework {
  const file = join(cwd, "package.json");
  if (!existsSync(file)) return "static";
  const { dependencies, devDependencies } = JSON.parse(readFileSync(file, "utf8")) as Record<string, Record<string, string> | undefined>;
  const names = { ...dependencies, ...devDependencies };
  if ("next" in names) return "next";
  return "astro" in names ? "astro" : "static";
}

export function readSource(cwd: string, from: "worktree" | "index"): SourceModel {
  const framework = detectFramework(cwd);
  const files = from === "index" ? readIndex(cwd) : readWorktree(cwd);
  const model = framework === "next"
    ? readNextSource(files, fileReader(cwd, from))
    : { segments: [], files, parseErrors: [] };
  if (framework === "next") model.segments.push(...pageRoutes(files, /^(?:src\/)?pages\/(.+)\.(?:tsx|ts|jsx|js|mdx?)$/));
  if (framework === "astro") model.segments.push(...pageRoutes(files, /^src\/pages\/(.+)\.(?:astro|mdx?|html)$/));
  return model;
}

/** Folder-based routes whose metadata is ordinary markup, known only in a build. */
function pageRoutes(files: Files, pattern: RegExp): Segment[] {
  return [...files.keys()].flatMap((file): Segment[] => {
    const name = pattern.exec(file)?.[1];
    if (!name || /(?:^|\/)_|^(?:404|500|api\/)/.test(name)) return [];
    const route = `/${name.replace(/(?:^|\/)index$/, "")}`;
    return [{ file, kind: "page", route, canonical: { state: "unknown" }, robots: { state: "unknown" } }];
  });
}

export function readBuild(cwd: string, source: SourceModel, dist?: string): Site | undefined {
  const framework = detectFramework(cwd);
  if (framework === "next" && !dist) {
    const site = readNextBuild(cwd, source);
    if (site) return site;
  }
  const dir = (dist ? [dist] : framework === "astro" ? ["dist/client", "dist"] : STATIC_DIRS).find((name) => hasHtml(join(cwd, name)));
  if (!dir) return undefined;
  const routes = source.segments.filter((segment) => segment.kind === "page").map((segment) => segment.route);
  // Astro marks pages that are rendered on request in the file itself.
  const onRequest = source.segments
    .filter(({ file }) => file.endsWith(".astro") && /export\s+const\s+prerender\s*=\s*false/.test(readFileSync(join(cwd, file), "utf8")))
    .map((segment) => segment.route);
  const site = readStaticBuild(join(cwd, dir), routes, onRequest);
  const file = ["robots.txt", "sitemap.xml"].map((name) => (existsSync(join(cwd, "public", name)) ? `public/${name}` : undefined));
  if (site.robots) site.robots.file = file[0];
  if (site.sitemap) site.sitemap.file = file[1];
  const index = join(cwd, dir, "index.html");
  const stale = existsSync(index) && staleness(cwd, index, source.files.keys());
  if (stale) site.notChecked.push({ layer: "build", target: dir, reason: stale });
  return site;
}

const hasHtml = (dir: string): boolean =>
  existsSync(dir) && (existsSync(join(dir, "index.html")) || readdirSync(dir).some((file) => file.endsWith(".html")));
