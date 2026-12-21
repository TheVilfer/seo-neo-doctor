import { sitemapPaths, toPath, type Page, type Site } from "../model.ts";
import { evidence, GOOGLE, groupBy, indexable, perPage, shared, type RawFinding, type Rule } from "./context.ts";

const DOC = `${GOOGLE}/crawling-indexing/links-crawlable`;

/** Paths of the site that the page links to. */
export function internalLinks(site: Site, page: Page): Set<string> {
  const own = page.html.canonicals.find((url) => URL.canParse(url));
  const origins = [site.origin, own && new URL(own).origin, site.sitemap?.urls[0] && new URL(site.sitemap.urls[0]).origin];
  const base = new URL(page.path, "https://base.invalid");
  const paths = new Set<string>();
  for (const { href } of page.html.links) {
    if (!href || href.startsWith("#") || !URL.canParse(href, base.href)) continue;
    const url = new URL(href, base);
    if (/^https?:$/.test(url.protocol) && (url.origin === base.origin || origins.includes(url.origin))) paths.add(toPath(url.href));
  }
  return paths;
}

const okPages = (site: Site): Page[] => [...site.pages.values()].filter((page) => page.status === 200);

export const brokenLinks: Rule = {
  id: "links/broken",
  title: "Internal links lead to a missing page",
  engines: ["google", "bing", "yandex"],
  evidence: [evidence(`${GOOGLE}/crawling-indexing/http-network-errors`, "Google doesn't use the content from URLs that return 4xx status codes.")],
  site(site, source) {
    const sources = new Map<string, Page[]>();
    for (const page of okPages(site)) {
      for (const path of internalLinks(site, page)) {
        if (site.resolve?.(path) === false) sources.set(path, [...(sources.get(path) ?? []), page]);
      }
    }
    return [...sources].map(([path, pages]): RawFinding => shared(source, pages, {
      severity: "error", message: `Links lead to the missing page ${path}`, actual: site.layer === "build" ? "no such page in the build" : "HTTP 4xx or 5xx",
      expected: "an existing page", fix: "Correct the address, or remove the link.",
    }));
  },
};

export const orphanPages: Rule = {
  id: "links/orphan",
  title: "No page links to a sitemap page",
  engines: ["google", "bing", "yandex"],
  evidence: [evidence(DOC, "Every page you care about should have a link from at least one other page on your site.")],
  site(site, source) {
    // Without all pages the missing link may be on a page that was not read.
    if (!site.complete) return [];
    const linked = new Set(okPages(site).flatMap((page) => [...internalLinks(site, page)].filter((path) => path !== page.path)));
    const listed = sitemapPaths(site);
    return perPage(indexable(site).filter((page) => page.path !== "/" && listed.has(page.path) && !linked.has(page.path)), source, "warning", () => ({
      message: "No other page links to this page", fix: "Link to the page from a related page, a list or the navigation.",
    }));
  },
};

export const uncrawlableLinks: Rule = {
  id: "links/crawlable",
  title: "Links that crawlers cannot follow",
  engines: ["google", "bing", "yandex"],
  evidence: [evidence(DOC, "Google can't reliably extract URLs from <a> elements that don't have an href attribute")],
  site: (site, source) =>
    perPage(indexable(site), source, "warning", ({ html }) => {
      const bad = html.links.filter(({ href }) => /^javascript:/i.test(href ?? "") && !/^javascript:\s*(?:void|;|$)/i.test(href ?? ""));
      return bad.length === 0 ? undefined : { message: "Links use javascript: instead of an address", actual: `${bad.length}, e.g. "${bad[0]!.text.slice(0, 60)}"`, fix: "Put the address into href." };
    }),
};

export const emptyLinks: Rule = {
  id: "links/text",
  title: "Internal links have no text",
  engines: ["google", "bing", "yandex"],
  evidence: [evidence(DOC, "This text tells people and Google something about the page you're linking to.")],
  site(site, source) {
    const empty = okPages(site).flatMap((page) =>
      page.html.links.filter(({ href, text }) => href && !text && /^(?:\/(?!\/)|https?:)/.test(href)).map(({ href }) => ({ href: href!, page }))
    );
    return [...groupBy(empty, ({ href }) => href)].map(([href, items]) => shared(source, [...new Set(items.map(({ page }) => page))], {
      severity: "warning", message: `The link to ${href.slice(0, 120)} has no text`, expected: "text, an image with alt, or aria-label", fix: "Name the target inside the link or in aria-label.",
    }));
  },
};

export const softNotFound: Rule = {
  id: "http/soft-404",
  title: "Missing pages answer 200",
  engines: ["google", "bing", "yandex"],
  evidence: [evidence(`${GOOGLE}/crawling-indexing/troubleshoot-crawling-errors`, "soft 404 pages: Return a 404 code when a page no longer exists.")],
  site: (site) =>
    site.softNotFound
      ? [{ severity: "error", message: "A random address answers HTTP 200", actual: "HTTP 200", expected: "HTTP 404", fix: "Return status 404 for unknown addresses.", pages: ["/*"] }]
      : [],
};
