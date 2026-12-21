import { sitemapPaths, toPath, type Site } from "../model.ts";
import { noindexAgents } from "./agents.ts";
import { evidence, GOOGLE as DOCS, locate, locatePage, resolveField, routeOf, type RawFinding, type Rule } from "./context.ts";

const GOOGLE = "https://developers.google.com/search/docs/crawling-indexing/consolidate-duplicate-urls";

export const canonicalInherited: Rule = {
  id: "canonical/inherited",
  title: "A page inherits the canonical URL of its layout",
  engines: ["google", "bing", "yandex"],
  evidence: [
    {
      url: "https://nextjs.org/docs/app/api-reference/functions/generate-metadata#merging",
      quote: "Duplicate keys are replaced based on their ordering.",
      checkedAt: "2026-12-22",
    },
    {
      url: GOOGLE,
      quote: 'Do include a rel="canonical" link on the canonical page itself (also known as a self-referential canonical).',
      checkedAt: "2026-12-22",
    },
  ],
  source(model) {
    return model.segments.flatMap((page): RawFinding[] => {
      if (page.kind !== "page") return [];
      const { field, from } = resolveField(model, page, "canonical");
      if (field.state !== "set" || from === page || !field.value) return [];
      // "./" is resolved against each page, so it is a correct shared value.
      if (field.value.startsWith(".")) return [];
      const robots = resolveField(model, page, "robots").field;
      if (robots.state === "set" && robots.value === "noindex") return [];
      if (toPath(field.value) === page.route) return [];
      return [
        {
          severity: "error",
          message: `${page.route} has no canonical and inherits "${field.value}" from ${from.file}:${field.line}`,
          actual: field.value,
          expected: page.route,
          fix: page.route.includes("[")
            ? `Return alternates: { canonical: <URL of this page> } from generateMetadata in ${page.file}.`
            : `Add alternates: { canonical: "${page.route}" } to the metadata in ${page.file}.`,
          location: { file: page.file, confidence: "exact" },
          pages: [page.route],
          related: [from.file],
        },
      ];
    });
  },
};

const PREVIEW_HOST = /\.(?:vercel\.app|netlify\.app|pages\.dev)$/;
const LOCAL_HOST = /^(?:localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\]|.+\.local(?:host)?)$/;

export const canonicalTarget: Rule = {
  id: "canonical/target",
  title: "The canonical URL of a sitemap page points somewhere else",
  engines: ["google", "bing", "yandex"],
  evidence: [
    {
      url: GOOGLE,
      quote: "don't specify one URL in a sitemap, but a different URL for that same page using rel=\"canonical\"",
      checkedAt: "2026-12-22",
    },
    {
      url: GOOGLE,
      quote: 'Use absolute paths rather than relative paths with the rel="canonical" link element.',
      checkedAt: "2026-12-22",
    },
  ],
  site(site, source) {
    const listed = sitemapPaths(site);
    const siteHost = mainHost(site);
    const localRun = site.origin !== undefined && LOCAL_HOST.test(new URL(site.origin).hostname);
    const findings: RawFinding[] = [];
    for (const page of site.pages.values()) {
      if (page.status !== 200) continue;
      const route = page.route ?? routeOf(source, page.path);
      const add = (severity: "error" | "warning", message: string, actual: string, expected: string, fix: string) =>
        findings.push({
          severity, message, actual, expected, fix,
          location: locate(source, route, "canonical"),
          pages: [page.path],
        });
      const values = [...new Set(page.html.canonicals)];
      const own = `the URL of the page, path ${page.path}`;
      if (values.length > 1) {
        add("error", "The page has several different canonical URLs", values.join(", "), own, "Keep one rel=canonical link.");
        continue;
      }
      const value = values[0];
      if (!value) {
        if (listed.has(page.path)) {
          add("warning", "A sitemap page has no canonical URL", "none", own, "Set a self-referencing canonical URL.");
        }
        continue;
      }
      if (!URL.canParse(value)) {
        add("warning", "The canonical URL is not absolute", value, own, "Use an absolute URL. In Next.js set metadataBase.");
        continue;
      }
      const { hostname, host } = new URL(value);
      if (LOCAL_HOST.test(hostname) && !localRun) {
        add("error", "The canonical URL points to a local address", value, own, "Set the production origin during the build (site URL variable or metadataBase).");
      } else if (PREVIEW_HOST.test(hostname) && siteHost && siteHost !== host) {
        add("error", "The canonical URL points to a preview host", value, `host ${siteHost}`, "Set the production origin during the build.");
      } else if (listed.has(page.path) && siteHost && host !== siteHost) {
        add("error", "The sitemap and the canonical URL use different hosts", host, siteHost, "Use one origin for the sitemap and canonical URLs.");
      } else if (listed.has(page.path) && toPath(value) !== page.path) {
        add("error", "A sitemap page declares another page as canonical", value, own, "Point the canonical URL to the page itself, or remove the page from the sitemap.");
      }
    }
    return findings;
  },
};

function mainHost(site: Site): string | undefined {
  const first = site.sitemap?.urls[0];
  return first && new URL(first).host;
}

export const canonicalChain: Rule = {
  id: "canonical/chain",
  title: "The canonical URL leads to a page that is not canonical itself",
  engines: ["google", "bing", "yandex"],
  evidence: [evidence(`${DOCS}/crawling-indexing/canonicalization-troubleshooting`, "can make incorrect use of canonicalization techniques to point to undesired URLs")],
  site(site, source) {
    return [...site.pages.values()].flatMap((page): RawFinding[] => {
      const value = page.html.canonicals[0];
      if (page.status !== 200 || !value || !URL.canParse(value) || toPath(value) === page.path) return [];
      const target = site.pages.get(toPath(value));
      const next = target?.html.canonicals[0];
      const problem = !target
        ? site.resolve?.(toPath(value)) === false && "does not exist"
        : target.status !== 200
          ? `answers HTTP ${target.status}`
          : noindexAgents(target).length > 0
            ? "has noindex"
            : next && URL.canParse(next) && toPath(next) !== target.path && `names another canonical URL, ${next}`;
      if (!problem) return [];
      return [{
        severity: "error", message: "The canonical URL leads to an unsuitable page", actual: `${value} ${problem}`,
        expected: "an indexable page that is canonical to itself", fix: "Point the canonical URL to the final page.",
        location: locatePage(source, page, "canonical"), pages: [page.path],
      }];
    });
  },
};
