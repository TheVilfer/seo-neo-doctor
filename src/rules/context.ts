import type { Evidence, Finding, Location, Page, RuleMeta, Severity, Site } from "../model.ts";
import { sitemapPaths, toPath } from "../model.ts";
import { layoutsOf, resolveField, type SourceModel } from "../sources/next-source.ts";
import { bySpecificity, routePattern } from "../sources/routes.ts";
import { noindexAgents } from "./agents.ts";

export interface Rule extends RuleMeta {
  /** Runs without a build. Must report only what the code states literally. */
  source?(model: SourceModel): RawFinding[];
  /** Runs on a build and on a live site. */
  site?(site: Site, source: SourceModel | undefined): RawFinding[];
}

export type RawFinding = Omit<Finding, "rule" | "layer">;

const CHECKED = "2026-12-22";
export const GOOGLE = "https://developers.google.com/search/docs";
export const evidence = (url: string, quote: string, checkedAt = CHECKED): Evidence => ({ url, quote, checkedAt });

/** Where to fix a problem of a rendered page. */
export function locate(source: SourceModel | undefined, route: string | undefined, field?: "canonical" | "robots"): Location | undefined {
  const page = source?.segments.find((s) => s.kind === "page" && s.route === route);
  if (!source || !page) return undefined;
  if (field) {
    const { field: value, from } = resolveField(source, page, field);
    // An inherited canonical is fixed in the page, an inherited noindex in the layout.
    if (value.state === "set" && !(from !== page && field === "canonical")) {
      return { file: from.file, line: value.line, confidence: "exact" };
    }
  }
  return { file: page.file, confidence: "likely" };
}

/** Live pages have no route, so match the path against the source routes. */
export function routeOf(source: SourceModel | undefined, path: string): string | undefined {
  return (source?.segments ?? [])
    .filter((segment) => segment.kind === "page" && routePattern(segment.route).test(path))
    .map((segment) => segment.route)
    .toSorted(bySpecificity)[0];
}

export const locatePage = (source: SourceModel | undefined, page: Page, field?: "canonical" | "robots"): Location | undefined =>
  locate(source, page.route ?? routeOf(source, page.path), field);

/** Pages that search engines may show: 200, no noindex, canonical to themselves. */
export function indexable(site: Site): Page[] {
  return [...site.pages.values()].filter((page) => {
    const canonical = page.html.canonicals[0];
    const own = !canonical || !URL.canParse(canonical) || toPath(canonical) === page.path;
    return page.status === 200 && own && noindexAgents(page).length === 0;
  });
}

/** One problem per page, for rules that look at pages one by one. */
export function perPage(
  pages: Iterable<Page>,
  source: SourceModel | undefined,
  severity: Severity,
  inspect: (page: Page) => Omit<RawFinding, "severity" | "pages" | "location"> | undefined
): RawFinding[] {
  return [...pages].flatMap((page) => {
    const problem = inspect(page);
    return problem ? [{ severity, ...problem, location: locatePage(source, page), pages: [page.path] }] : [];
  });
}

/** A problem shared by pages. It has a location only when one template causes it. */
export function shared(source: SourceModel | undefined, pages: Page[], problem: Omit<RawFinding, "pages" | "location">): RawFinding {
  const routes = new Set(pages.map((page) => page.route ?? routeOf(source, page.path)));
  return { ...problem, location: routes.size === 1 ? locatePage(source, pages[0]!) : undefined, pages: pages.map((page) => page.path) };
}

export function groupBy<T>(items: Iterable<T>, key: (item: T) => string | undefined): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const name = key(item);
    if (name === undefined) continue;
    const group = groups.get(name);
    if (group) group.push(item);
    else groups.set(name, [item]);
  }
  return groups;
}

export { layoutsOf, resolveField, sitemapPaths };
