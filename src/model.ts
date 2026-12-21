export type Layer = "source" | "build" | "live";
export type Severity = "error" | "warning" | "info";

export interface Location {
  file: string;
  line?: number;
  /** "exact": the faulty code is here. "likely": this file renders the page. */
  confidence: "exact" | "likely";
}

export interface Evidence {
  url: string;
  quote: string;
  checkedAt: string;
}

export interface RuleMeta {
  id: string;
  title: string;
  engines: string[];
  evidence: Evidence[];
}

export interface Finding {
  rule: string;
  severity: Severity;
  layer: Layer;
  message: string;
  actual?: string;
  expected?: string;
  fix: string;
  location?: Location;
  /** Routes (source layer) or URL paths (build and live layers). */
  pages: string[];
  /** Other files that take part in the problem. Used to scope --staged. */
  related?: string[];
  /** Search traffic of the affected pages, set by insights. */
  impact?: { clicks: number; impressions: number };
}

export interface NotChecked {
  layer: Layer;
  target: string;
  reason: string;
}

export interface JsonLdBlock {
  raw: string;
}

export interface HtmlFacts {
  title?: string;
  description?: string;
  canonicals: string[];
  /** Lower-cased meta name ("robots", "googlebot", "yandex") and its content. */
  robots: { agent: string; content: string }[];
  h1: string[];
  jsonLd: JsonLdBlock[];
  lang?: string;
  viewport: boolean;
  hreflang: { lang: string; href: string }[];
  links: { href?: string; text: string; nofollow: boolean }[];
  images: { src: string; alt?: string }[];
  /** Text a crawler sees without running JavaScript. */
  text: string;
}

export interface Page {
  path: string;
  status: number;
  html: HtmlFacts;
  xRobotsTag: string[];
  /** Target of a redirect answer. */
  redirectTo?: string;
  /** Framework route that rendered the page, for example /blog/[slug]. */
  route?: string;
}

export interface TextFile {
  text: string;
  file?: string;
}

export interface SitemapFile {
  urls: string[];
  lastmods: string[];
  /** <loc> values that are not absolute http(s) URLs. */
  invalid: string[];
  file?: string;
}

/** What a build or a running server actually serves. */
export interface Site {
  layer: "build" | "live";
  origin?: string;
  pages: Map<string, Page>;
  robots?: TextFile;
  sitemap?: SitemapFile;
  /** False: the path surely answers 404. Undefined: not known at this layer. */
  resolve?: (path: string) => boolean | undefined;
  /** Every page that can contain links was read. */
  complete: boolean;
  /** Live only: a random address answers 200. */
  softNotFound?: boolean;
  notChecked: NotChecked[];
}

export function toPath(url: string, base = "https://base.invalid"): string {
  const { pathname } = new URL(url, base);
  return pathname.length > 1 ? pathname.replace(/\/+$/, "") || "/" : "/";
}

export function sitemapPaths(site: Site): Set<string> {
  return new Set((site.sitemap?.urls ?? []).map((url) => toPath(url)));
}
