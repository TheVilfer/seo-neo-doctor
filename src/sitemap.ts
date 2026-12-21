import { Parser } from "htmlparser2";

export interface Sitemap {
  kind: "urlset" | "index";
  urls: string[];
  lastmods: string[];
  invalid: string[];
}

/** Returns undefined when the text is not a sitemap, e.g. an HTML 404 page. */
export function parseSitemap(xml: string): Sitemap | undefined {
  let kind: Sitemap["kind"] | undefined;
  const locs: string[] = [];
  const lastmods: string[] = [];
  const stack: string[] = [];
  let text = "";
  const parser = new Parser(
    {
      onopentag(tag) {
        if (stack.length === 0 && tag === "urlset") kind = "urlset";
        if (stack.length === 0 && tag === "sitemapindex") kind = "index";
        stack.push(tag);
        text = "";
      },
      ontext(chunk) {
        text += chunk;
      },
      onclosetag(tag) {
        stack.pop();
        const parent = stack.at(-1);
        // <image:loc> has a different name, <loc> of other parents is ignored.
        if (tag === "loc" && (parent === "url" || parent === "sitemap")) {
          locs.push(text.trim());
        }
        if (tag === "lastmod" && parent) lastmods.push(text.trim());
      },
    },
    { xmlMode: true }
  );
  parser.end(xml);
  const isValid = (url: string) => /^https?:\/\//i.test(url) && URL.canParse(url);
  return kind && { kind, urls: locs.filter(isValid), lastmods, invalid: locs.filter((url) => !isValid(url)) };
}
