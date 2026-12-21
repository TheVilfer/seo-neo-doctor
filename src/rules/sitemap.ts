import { sitemapPaths, toPath, type Site } from "../model.ts";
import { parseRobots } from "../robots.ts";
import { evidence, GOOGLE, indexable, perPage, type RawFinding, type Rule } from "./context.ts";

const PROTOCOL = "https://www.sitemaps.org/protocol.html";
const BUILD = `${GOOGLE}/crawling-indexing/sitemaps/build-sitemap`;
const W3C_DATE = /^\d{4}(?:-\d{2}(?:-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?)?)?$/;

const place = (site: Site) =>
  site.sitemap?.file ? { file: site.sitemap.file, confidence: "likely" as const } : undefined;

export const sitemapStatus: Rule = {
  id: "sitemap/status",
  title: "The sitemap lists an address that is not a page",
  engines: ["google", "bing", "yandex"],
  evidence: [
    evidence(BUILD, "Include the URLs in your sitemap that you want to see in Google's search results."),
    evidence(`${GOOGLE}/crawling-indexing/http-network-errors`, "Google doesn't use the content from URLs that return 4xx status codes."),
  ],
  site(site) {
    return [...sitemapPaths(site)].flatMap((path): RawFinding[] => {
      const page = site.pages.get(path);
      const missing = !page && site.resolve?.(path) === false;
      if (!missing && (!page || page.status === 200)) return [];
      const redirect = page && page.status >= 300 && page.status < 400;
      return [{
        severity: "error",
        message: missing ? "A sitemap address does not exist in the build" : `A sitemap address answers HTTP ${page!.status}`,
        actual: redirect ? `redirects, e.g. to ${page.redirectTo}` : missing ? "no such page" : `HTTP ${page!.status}`,
        expected: "HTTP 200",
        fix: redirect ? "List the final address instead." : "Remove the address from the sitemap or restore the page.",
        location: place(site),
        pages: [path],
      }];
    });
  },
};

export const sitemapValid: Rule = {
  id: "sitemap/valid",
  title: "The sitemap breaks the protocol",
  engines: ["google", "bing", "yandex"],
  evidence: [
    evidence(PROTOCOL, "This URL must begin with the protocol (such as http) and end with a trailing slash, if your web server requires it."),
    evidence(PROTOCOL, "all URLs in a Sitemap must be from a single host"),
    evidence(PROTOCOL, "This date should be in W3C Datetime format."),
  ],
  site(site) {
    const { sitemap } = site;
    if (!sitemap) return [];
    const add = (severity: "error" | "warning", message: string, bad: string[], fix: string): RawFinding[] =>
      bad.length === 0 ? [] : [{ severity, message, actual: `${bad.length}: ${bad.slice(0, 3).join(", ")}`, fix, location: place(site), pages: ["/sitemap.xml"] }];
    const hosts = [...new Set(sitemap.urls.map((url) => new URL(url).host))];
    const tomorrow = Date.now() + 86_400_000;
    return [
      ...add("error", "Sitemap addresses are not absolute URLs", sitemap.invalid, "Write full URLs with https://."),
      ...add("error", "The sitemap mixes several hosts", hosts.length > 1 ? hosts : [], "Keep one host per sitemap."),
      ...add("warning", "lastmod is not a W3C date", sitemap.lastmods.filter((date) => !W3C_DATE.test(date)), "Use YYYY-MM-DD or a full ISO 8601 date with a time zone."),
      ...add("warning", "lastmod is in the future", sitemap.lastmods.filter((date) => W3C_DATE.test(date) && Date.parse(date) > tomorrow), "Use the date of the last real change."),
    ];
  },
};

export const sitemapDeclared: Rule = {
  id: "sitemap/declared",
  title: "robots.txt does not name the sitemap",
  engines: ["google", "bing", "yandex"],
  evidence: [evidence(`${GOOGLE}/crawling-indexing/robots/robots_txt`, "Google, Bing, and other major search engines support the sitemap field in robots.txt")],
  site(site) {
    if (!site.sitemap || !site.robots || parseRobots(site.robots.text).sitemaps.length > 0) return [];
    return [{
      severity: "info", message: "robots.txt has no Sitemap line", fix: "Add \"Sitemap: https://<host>/sitemap.xml\" to robots.txt.",
      location: site.robots.file ? { file: site.robots.file, confidence: "likely" } : undefined, pages: ["/robots.txt"],
    }];
  },
};

export const sitemapMissing: Rule = {
  id: "sitemap/missing-page",
  title: "An indexable page is not in the sitemap",
  engines: ["google", "bing", "yandex"],
  evidence: [evidence(BUILD, "Include the URLs in your sitemap that you want to see in Google's search results.")],
  site(site, source) {
    if (!site.sitemap) return [];
    const listed = sitemapPaths(site);
    return perPage(indexable(site).filter((page) => !listed.has(toPath(page.path))), source, "info", () => ({
      message: "The page can be indexed but is not in the sitemap",
      fix: "Add the page to the sitemap, or set noindex if it is not meant for search.",
    }));
  },
};
