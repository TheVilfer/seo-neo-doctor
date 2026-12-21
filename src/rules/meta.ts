import type { Page } from "../model.ts";
import { evidence, GOOGLE, groupBy, indexable, perPage, shared, type RawFinding, type Rule } from "./context.ts";

const TITLE = `${GOOGLE}/appearance/title-link`;
const SNIPPET = `${GOOGLE}/appearance/snippet`;

const missing = (id: string, title: string, severity: "error" | "warning", quote: [string, string], has: (page: Page) => boolean, fix: string): Rule => ({
  id, title, engines: ["google", "bing", "yandex"], evidence: [evidence(...quote)],
  site: (site, source) => perPage(indexable(site), source, severity, (page) => (has(page) ? undefined : { message: title, fix })),
});

const duplicate = (id: string, title: string, severity: "warning" | "info", quote: [string, string], read: (page: Page) => string | undefined, name: string): Rule => ({
  id, title, engines: ["google", "bing", "yandex"], evidence: [evidence(...quote)],
  site: (site, source): RawFinding[] =>
    [...groupBy(indexable(site), (page) => read(page) || undefined)]
      .filter(([, pages]) => pages.length > 1)
      .map(([value, pages]) => shared(source, pages, {
        severity, message: `${pages.length} pages share the ${name} "${value.slice(0, 80)}"`, fix: `Write a ${name} that describes each page.`,
      })),
});

const UNIQUE_TITLE = "It's important to have distinct text that describes the content of the page in the <title> element for each page on your site.";
const UNIQUE_DESCRIPTION = "Identical or similar descriptions on every page of a site aren't helpful when individual pages appear in search results.";

export const metaRules: Rule[] = [
  missing("meta/title", "The page has no title", "error", [TITLE, "Make sure every page on your site has a title specified in the <title> element."],
    ({ html }) => Boolean(html.title), "Add a <title> that describes the page."),
  duplicate("meta/title-duplicate", "Several pages share one title", "warning", [TITLE, UNIQUE_TITLE], ({ html }) => html.title, "title"),
  missing("meta/description", "The page has no meta description", "warning", [SNIPPET, "Create unique descriptions for each page on your site"],
    ({ html }) => Boolean(html.description), "Add a meta description that sums up the page."),
  duplicate("meta/description-duplicate", "Several pages share one description", "warning", [SNIPPET, UNIQUE_DESCRIPTION], ({ html }) => html.description, "description"),
  missing("content/h1", "The page has no h1 heading", "warning", [TITLE, "Make it clear which text is the main title for the page"],
    ({ html }) => html.h1.some(Boolean), "Add one visible <h1> with the topic of the page."),
  missing("html/lang", "The html element has no lang attribute", "warning", ["https://html.spec.whatwg.org/multipage/semantics.html#the-html-element", "Authors are encouraged to specify a lang attribute on the root html element, giving the document's language."],
    ({ html }) => Boolean(html.lang), 'Set the language, e.g. <html lang="en">.'),
  missing("mobile/viewport", "The page has no viewport meta tag", "warning", ["https://developer.chrome.com/docs/lighthouse/pwa/viewport", "Without a viewport meta tag, mobile devices render pages at typical desktop screen widths and then scale the pages down, making them difficult to read."],
    ({ html }) => html.viewport, 'Add <meta name="viewport" content="width=device-width, initial-scale=1">.'),
  {
    id: "images/alt",
    title: "Images have no alt attribute",
    engines: ["google", "bing", "yandex"],
    evidence: [evidence(`${GOOGLE}/appearance/google-images`, "The most important attribute when it comes to providing more metadata for an image is the alt text")],
    site: (site, source) =>
      perPage(indexable(site), source, "warning", ({ html }) => {
        // alt="" is correct for decoration.
        const bad = html.images.filter((image) => image.alt === undefined);
        return bad.length === 0 ? undefined : { message: "Images have no alt attribute", actual: `${bad.length}, e.g. ${bad[0]!.src.slice(0, 100)}`, fix: 'Describe the image in alt, or use alt="" for decoration.' };
      }),
  },
  {
    id: "render/empty-html",
    title: "The HTML has almost no text before JavaScript runs",
    engines: ["google", "bing", "yandex", "chatgpt"],
    evidence: [evidence(`${GOOGLE}/crawling-indexing/javascript/javascript-seo-basics`, "not all bots can run JavaScript")],
    site: (site, source) =>
      perPage(indexable(site), source, "warning", ({ html }) =>
        html.text.length >= 100 ? undefined : {
          message: "The HTML has almost no text before JavaScript runs", actual: `${html.text.length} characters`, expected: "the main content in the HTML",
          fix: "Render the page on the server or at build time.",
        }),
  },
];
