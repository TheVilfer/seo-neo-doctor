import { sitemapPaths } from "../model.ts";
import { directives, noindexAgents } from "./agents.ts";
import { evidence, GOOGLE, locatePage, perPage, type RawFinding, type Rule } from "./context.ts";

export const noindex: Rule = {
  id: "indexing/noindex",
  title: "A page meant for search is closed from indexing",
  engines: ["google", "bing", "yandex"],
  evidence: [
    {
      url: "https://developers.google.com/search/docs/crawling-indexing/block-indexing",
      quote: "Google will drop that page entirely from Google Search results, regardless of whether other sites link to it.",
      checkedAt: "2026-12-22",
    },
    {
      url: "https://developers.google.com/search/docs/crawling-indexing/sitemaps/build-sitemap",
      quote: "Include the URLs in your sitemap that you want to see in Google's search results.",
      checkedAt: "2026-12-22",
    },
  ],
  source(model) {
    return model.segments.flatMap((segment): RawFinding[] => {
      const isRootLayout = segment.kind === "layout" && segment.route === "/";
      const isHome = segment.kind === "page" && segment.route === "/";
      const { robots } = segment;
      if (!(isRootLayout || isHome) || robots.state !== "set" || robots.value !== "noindex") return [];
      return [
        {
          severity: "error",
          message: isRootLayout
            ? "The root layout closes every page from search unless the page overrides it"
            : "The home page is closed from search",
          actual: "noindex",
          expected: "indexing allowed",
          fix: `Remove index: false from ${segment.file}, or make it depend on the preview environment.`,
          location: { file: segment.file, line: robots.line, confidence: "exact" },
          pages: [segment.route],
        },
      ];
    });
  },
  site(site, source) {
    const listed = sitemapPaths(site);
    return [...site.pages.values()].flatMap((page): RawFinding[] => {
      const agents = noindexAgents(page);
      const isHome = page.path === "/";
      if (page.status !== 200 || agents.length === 0 || !(isHome || listed.has(page.path))) return [];
      return [
        {
          severity: "error",
          message: isHome ? "The home page has noindex" : "A sitemap page has noindex",
          actual: `noindex for ${agents.join(", ")}`,
          expected: "indexing allowed",
          fix: "Remove noindex if the page should be in search. Otherwise remove the page from the sitemap.",
          location: locatePage(source, page, "robots"),
          pages: [page.path],
        },
      ];
    });
  },
};

export const nosnippet: Rule = {
  id: "indexing/nosnippet",
  title: "A sitemap page forbids snippets and so cannot be a source in AI answers",
  engines: ["google"],
  evidence: [
    evidence(
      `${GOOGLE}/fundamentals/ai-optimization-guide`,
      "To be eligible to be shown in generative AI features on Google Search, a page must be indexed and eligible to be shown in Google Search with a snippet"
    ),
  ],
  site(site, source) {
    const listed = sitemapPaths(site);
    const pages = [...site.pages.values()].filter((page) => page.status === 200 && listed.has(page.path));
    return perPage(pages, source, "warning", (page) => {
      const found = directives(page).find(({ value }) => value === "nosnippet" || value === "max-snippet:0");
      return found && {
        message: "The page forbids text snippets",
        actual: `${found.value} for ${found.agent}`,
        expected: "snippets allowed",
        fix: "Remove nosnippet or max-snippet:0, or keep it if the page must not appear in AI answers.",
      };
    });
  },
};
