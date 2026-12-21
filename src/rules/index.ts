import type { Config } from "../config.ts";
import type { Finding, Layer, Site } from "../model.ts";
import type { SourceModel } from "../sources/next-source.ts";
import { canonicalChain, canonicalInherited, canonicalTarget } from "./canonical.ts";
import type { RawFinding, Rule } from "./context.ts";
import { hreflangReciprocal, hreflangValid } from "./hreflang.ts";
import { jsonLd, jsonLdRequired, jsonLdVisible, jsonLdVocabulary } from "./jsonld.ts";
import { brokenLinks, emptyLinks, orphanPages, softNotFound, uncrawlableLinks } from "./links.ts";
import { metaRules } from "./meta.ts";
import { noindex, nosnippet } from "./noindex.ts";
import { robotsBlocks, robotsGroups, robotsSyntax } from "./robots.ts";
import { sitemapDeclared, sitemapMissing, sitemapStatus, sitemapValid } from "./sitemap.ts";

export const rules: Rule[] = [
  canonicalInherited, canonicalTarget, canonicalChain,
  noindex, nosnippet,
  robotsBlocks, robotsGroups, robotsSyntax,
  sitemapStatus, sitemapValid, sitemapMissing, sitemapDeclared,
  hreflangValid, hreflangReciprocal,
  jsonLd, jsonLdVocabulary, jsonLdRequired, jsonLdVisible,
  ...metaRules,
  brokenLinks, orphanPages, uncrawlableLinks, emptyLinks, softNotFound,
];

export const allRules = (config: Config): Rule[] => [...rules, ...(config.plugins ?? []).flatMap((plugin) => plugin.rules ?? [])];

export const checkSource = (model: SourceModel, config: Config = {}): Finding[] =>
  group("source", config, (rule) => rule.source?.(model));

export const checkSite = (site: Site, source: SourceModel | undefined, config: Config = {}): Finding[] =>
  group(site.layer, config, (rule) => rule.site?.(site, source));

/** One mistake in a template is one finding, however many pages it affects. */
function group(layer: Layer, config: Config, run: (rule: Rule) => RawFinding[] | undefined): Finding[] {
  const groups = new Map<string, Finding>();
  const ignored = ignoreFilter(config);
  for (const rule of allRules(config)) {
    const override = config.rules?.[rule.id];
    if (override === "off") continue;
    for (const raw of run(rule) ?? []) {
      const pages = raw.pages.filter((page) => !ignored(page));
      if (pages.length === 0) continue;
      const { file, line } = raw.location ?? {};
      const key = JSON.stringify([rule.id, raw.message, raw.fix, file, line]);
      const existing = groups.get(key);
      if (!existing) groups.set(key, { rule: rule.id, layer, ...raw, severity: override ?? raw.severity, pages });
      else existing.pages.push(...pages.filter((page) => !existing.pages.includes(page)));
    }
  }
  return [...groups.values()];
}

export function ignoreFilter({ ignore = [] }: Config): (path: string) => boolean {
  const patterns = ignore.map((pattern) => new RegExp(`^${pattern.split(/\*+/).map((part) => part.replace(/[\\^$.|?+()[\]{}]/g, "\\$&")).join(".*")}$`));
  return (path) => patterns.some((pattern) => pattern.test(path));
}
