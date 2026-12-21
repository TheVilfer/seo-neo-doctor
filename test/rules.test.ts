import assert from "node:assert/strict";
import { test } from "node:test";

import { parseHtml } from "../src/html.ts";
import type { Page, Site } from "../src/model.ts";
import { checkSite, rules } from "../src/rules/index.ts";

const ORIGIN = "https://a.ru";
const TEXT = "Полезный текст страницы, который виден без JavaScript. ".repeat(4);

interface Options { path?: string; head?: string; body?: string; title?: string; description?: string; canonical?: string; html?: string }

/** A page that breaks no rule unless an option says so. */
function page({ path = "/", head = "", body = "", ...o }: Options = {}): Page {
  const title = o.title ?? `Title ${path}`;
  const html = `<html${o.html ?? ' lang="ru"'}><head>${title && `<title>${title}</title>`}
    <meta name="viewport" content="width=device-width"><meta name="description" content="${o.description ?? `About ${path}`}">
    <link rel="canonical" href="${o.canonical ?? ORIGIN + path}">${head}</head>
    <body><h1>Heading</h1><p>${TEXT}</p><a href="/">home</a><a href="/b">b</a>${body}</body></html>`;
  return { path, status: 200, html: parseHtml(html), xRobotsTag: [] };
}

function site(pages: Page[], over: Partial<Site> = {}): Site {
  const map = new Map(pages.map((p) => [p.path, p]));
  return {
    layer: "build", pages: map, notChecked: [], complete: true, resolve: (path) => map.has(path),
    robots: { text: `User-agent: *\nDisallow: /api/\nSitemap: ${ORIGIN}/sitemap.xml` },
    sitemap: { urls: pages.map((p) => ORIGIN + p.path), lastmods: ["2026-01-02"], invalid: [] },
    ...over,
  };
}
const two = (a: Options, b: Options = {}, over: Partial<Site> = {}) => site([page(a), page({ path: "/b", ...b })], over);
const ld = (data: unknown) => `<script type="application/ld+json">${JSON.stringify(typeof data === "object" ? { "@context": "https://schema.org", ...data } : data)}</script>`;
const robots = (text: string) => ({ robots: { text: `${text}\nSitemap: ${ORIGIN}/sitemap.xml` } });
const sitemap = (over: Partial<NonNullable<Site["sitemap"]>>) => ({ sitemap: { urls: [`${ORIGIN}/`, `${ORIGIN}/b`], lastmods: [], invalid: [], ...over } });
const alternate = (lang: string, path: string) => `<link rel="alternate" hreflang="${lang}" href="${ORIGIN}${path}">`;

const CASES: Record<string, { bad: Site[]; good?: Site[] }> = {
  "canonical/target": { bad: [two({ canonical: `${ORIGIN}/b` })] },
  "canonical/chain": {
    bad: [two({}, { canonical: `${ORIGIN}/gone` }, sitemap({ urls: [`${ORIGIN}/`] })), site([page(), page({ path: "/b", canonical: `${ORIGIN}/c` }), page({ path: "/c", canonical: `${ORIGIN}/` })], sitemap({ urls: [`${ORIGIN}/`] }))],
    good: [two({}, { canonical: `${ORIGIN}/` }, sitemap({ urls: [`${ORIGIN}/`] }))],
  },
  "indexing/noindex": { bad: [two({ head: '<meta name="robots" content="noindex">' })] },
  "indexing/nosnippet": { bad: [two({ head: '<meta name="robots" content="max-snippet: 0">' })], good: [two({ head: '<meta name="robots" content="max-snippet:-1, max-image-preview:large">' })] },
  "robots/blocks-search": { bad: [two({}, {}, robots("User-agent: *\nDisallow: /b")), two({}, {}, robots("User-agent: PerplexityBot\nDisallow: /"))] },
  "robots/group-override": {
    bad: [two({}, {}, robots("User-agent: *\nDisallow: /api/\nUser-agent: Yandex\nDisallow: /x"))],
    good: [two({}, {}, robots("User-agent: *\nDisallow: /api/\nUser-agent: Yandex\nDisallow: /api/\nDisallow: /x")), two({}, {}, robots("User-agent: *\nDisallow: /api/\nUser-agent: Googlebot\nAllow: /"))],
  },
  "robots/syntax": {
    bad: ["Disalow: /x", "User-agent: *\nDisallow x", "Disallow: /x", "User-agent: *\nDisallow: x", "User-agent: *\nNoindex: /x", "Clean-param: a, b /"].map((text) => two({}, {}, robots(text))),
    good: [two({}, {}, robots("# c\nUser-agent: *\nDisallow:\nCrawl-delay: 1\nClean-param: a&b /x*\nClean-param: ref\nContent-Signal: search=yes"))],
  },
  "sitemap/status": { bad: [two({}, {}, sitemap({ urls: [`${ORIGIN}/`, `${ORIGIN}/gone`] })), site([page(), { ...page({ path: "/b" }), status: 301, redirectTo: "/" }])] },
  "sitemap/valid": {
    bad: [sitemap({ invalid: ["/b"] }), sitemap({ urls: [`${ORIGIN}/`, "https://www.a.ru/b"] }), sitemap({ lastmods: ["22.12.2026"] }), sitemap({ lastmods: ["2999-01-01"] })].map((over) => two({}, {}, over)),
    good: [two({}, {}, sitemap({ lastmods: ["2026-12-01T10:00:00.000Z", "2026-12-01T10:00:00+03:00", "2026-12"] }))],
  },
  "sitemap/missing-page": { bad: [two({}, {}, sitemap({ urls: [`${ORIGIN}/`] }))] },
  "sitemap/declared": { bad: [two({}, {}, { robots: { text: "" } })] },
  "hreflang/valid": {
    bad: [two({ head: alternate("en-UK", "/") }), two({ head: alternate("xx", "/") }), two({ head: '<link rel="alternate" hreflang="en" href="/b">' }), two({ head: alternate("en", "/b") }, { head: alternate("en", "/") + alternate("ru", "/b") })],
    good: [two({ head: alternate("ru", "/") + alternate("zh-Hant-TW", "/b") + alternate("x-default", "/") }, { head: alternate("ru", "/") + alternate("en-GB", "/b") })],
  },
  "hreflang/reciprocal": { bad: [two({ head: alternate("ru", "/") + alternate("en", "/b") })] },
  "jsonld/valid": { bad: [two({ head: '<script type="application/ld+json">{</script>' })] },
  "jsonld/vocabulary": {
    bad: [two({ head: ld({ "@type": "Organisation" }) }), two({ head: ld({ "@type": "WebSite", titel: "x" }) })],
    good: [two({ head: ld({ "@type": "WebSite", potentialAction: { "@type": "SearchAction", "query-input": "required name=q" } }) })],
  },
  "jsonld/required": {
    bad: [
      two({ head: ld({ "@type": "Product", name: "Heading" }) }),
      two({ head: ld({ "@type": "Dentist", name: "x" }) }),
      two({ head: ld({ "@type": "BreadcrumbList", itemListElement: [{ "@type": "ListItem", position: 1, name: "a" }, { "@type": "ListItem", position: 2, name: "b" }] }) }),
    ],
    good: [
      two({ head: ld({ "@type": "ProductGroup", name: "Heading", hasVariant: [{ "@type": "Product", name: "x" }] }) }),
      two({ head: ld({ "@type": "BreadcrumbList", itemListElement: [{ "@type": "ListItem", position: 1, item: { "@id": "/", name: "a" } }, { "@type": "ListItem", position: 2, name: "b" }] }) }),
      two({ head: ld({ "@type": "Article", about: { "@type": "Product", name: "x" } }) }),
      two({ head: ld({ "@graph": [{ "@id": "#o", "@type": "Store", name: "x", address: "y" }, { "@id": "#o", "@type": "Store" }] }) }),
    ],
  },
  "jsonld/visible": {
    bad: [two({ head: ld({ "@type": "FAQPage", mainEntity: [{ "@type": "Question", name: "Скрытый вопрос?" }] }) })],
    good: [two({ head: ld({ "@type": "FAQPage", mainEntity: [{ "@type": "Question", name: "Сколько  стоит «Про»?" }] }), body: "<h2>Сколько <b>стоит</b> &laquo;Про&raquo;?</h2>" })],
  },
  "meta/title": { bad: [two({ title: "" })] },
  "meta/title-duplicate": { bad: [two({ title: "Same" }, { title: "Same" })], good: [two({ title: "Same" }, { title: "Same", canonical: `${ORIGIN}/` }, sitemap({ urls: [`${ORIGIN}/`] }))] },
  "meta/description": { bad: [two({ description: "" })] },
  "meta/description-duplicate": { bad: [two({ description: "Same" }, { description: "Same" })] },
  "content/h1": { bad: [site([{ ...page(), html: { ...page().html, h1: [] } }])] },
  "html/lang": { bad: [two({ html: "" })] },
  "mobile/viewport": { bad: [site([{ ...page(), html: { ...page().html, viewport: false } }])] },
  "images/alt": { bad: [two({ body: '<img src="/x.png">' })], good: [two({ body: '<img src="/x.png" alt=""><img src="/y.png" aria-hidden="true">' })] },
  "render/empty-html": { bad: [site([{ ...page(), html: parseHtml('<html lang="ru"><title>x</title><div id="root"></div><script>var long="' + "x".repeat(500) + '"</script></html>') }])] },
  "links/broken": { bad: [two({ body: '<a href="/gone?x=1#y">x</a>' }), two({ body: `<a href="${ORIGIN}/gone">x</a>` })], good: [two({ body: '<a href="https://other.ru/gone">x</a><a href="mailto:a@a.ru">m</a><a href="#x">y</a><a href="tel:1">t</a>' })] },
  "links/orphan": { bad: [site([page(), page({ path: "/b" }), page({ path: "/c", body: '<a href="/c">self</a>' })])], good: [site([page(), page({ path: "/c" })], { complete: false })] },
  "links/crawlable": { bad: [two({ body: "<a href=\"javascript:go('/x')\">x</a>" })], good: [two({ body: '<a href="javascript:void(0)">menu</a><a>anchor</a>' })] },
  "links/text": { bad: [two({ body: '<a href="/b"><svg></svg></a>' })], good: [two({ body: '<a href="/b"><img src="x" alt="B"></a><a href="/b" aria-label="B"></a><a href="/b"><svg><title>B</title></svg></a>' })] },
  "http/soft-404": { bad: [two({}, {}, { softNotFound: true })] },
};

test("a correct site breaks no rule", () => {
  assert.deepEqual(checkSite(two({}), undefined), []);
});

for (const [id, { bad, good = [] }] of Object.entries(CASES)) {
  test(id, () => {
    const fires = (s: Site) => checkSite(s, undefined).some((finding) => finding.rule === id);
    bad.forEach((s, index) => assert.ok(fires(s), `bad example ${index + 1} is not reported`));
    good.forEach((s, index) => assert.ok(!fires(s), `good example ${index + 1} is reported`));
  });
}

test("every rule has an example and an official source", () => {
  const tested = [...Object.keys(CASES), "canonical/inherited"];
  assert.deepEqual(rules.map((rule) => rule.id).toSorted(), tested.toSorted());
  for (const { id, evidence } of rules) {
    assert.ok(evidence.length > 0, id);
    for (const { url, quote, checkedAt } of evidence) {
      assert.match(url, /^https:\/\/(?:developers\.google\.com|developers\.openai\.com|developer\.chrome\.com|docs\.perplexity\.ai|support\.claude\.com|yandex\.ru|nextjs\.org|schema\.org|www\.(?:w3|sitemaps|rfc-editor)\.org|html\.spec\.whatwg\.org)\//, id);
      assert.ok(quote.length > 15, id);
      assert.match(checkedAt, /^\d{4}-\d{2}-\d{2}$/, id);
    }
  }
});

test("config turns rules off, changes severity, ignores paths and adds rules", () => {
  const broken = two({ title: "" }, { title: "" });
  const of = (config: Parameters<typeof checkSite>[2]) => checkSite(broken, undefined, config).map((f) => `${f.severity} ${f.rule} ${f.pages.join()}`);
  assert.deepEqual(of({}), ["error meta/title /,/b"]);
  assert.deepEqual(of({ rules: { "meta/title": "off" } }), []);
  assert.deepEqual(of({ rules: { "meta/title": "info" }, ignore: ["/b*"] }), ["info meta/title /"]);
  const custom = { id: "my/rule", title: "t", engines: [], evidence: [], site: () => [{ severity: "warning" as const, message: "m", fix: "f", pages: ["/"] }] };
  assert.ok(of({ plugins: [{ name: "p", rules: [custom] }] }).includes("warning my/rule /"));
});
