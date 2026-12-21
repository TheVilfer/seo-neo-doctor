import { toPath } from "../model.ts";
import { evidence, GOOGLE, perPage, type Rule } from "./context.ts";

const DOC = `${GOOGLE}/specialty/international/localized-versions`;
const languages = new Intl.DisplayNames(["en"], { type: "language", fallback: "none" });
const regions = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });

function isLanguageTag(tag: string): boolean {
  if (tag.toLowerCase() === "x-default") return true;
  const match = /^([a-z]{2})(?:-([a-z]{4}))?(?:-([a-z]{2}))?$/i.exec(tag);
  return Boolean(match && languages.of(match[1]!) && (!match[3] || (regions.of(match[3].toUpperCase()) && !/^(?:UK|EU)$/i.test(match[3]))));
}

export const hreflangValid: Rule = {
  id: "hreflang/valid",
  title: "An hreflang annotation cannot be used",
  engines: ["google", "yandex"],
  evidence: [
    evidence(DOC, "Alternate URLs must be fully-qualified, including the transport method (http/https)"),
    evidence(DOC, "Each language version must list itself as well as all other language versions."),
  ],
  site: (site, source) =>
    perPage([...site.pages.values()].filter((page) => page.status === 200 && page.html.hreflang.length > 0), source, "error", ({ html, path }) => {
      const code = html.hreflang.find(({ lang }) => !isLanguageTag(lang));
      if (code) return { message: `hreflang "${code.lang}" is not a valid language or region code`, actual: code.lang, expected: "ISO 639-1, optionally with ISO 3166-1, e.g. en-GB", fix: "Correct the code." };
      const relative = html.hreflang.find(({ href }) => !/^https?:\/\//i.test(href) || !URL.canParse(href));
      if (relative) return { message: "An hreflang address is not absolute", actual: relative.href, fix: "Use the full URL with https://." };
      if (html.hreflang.some(({ href }) => toPath(href) === path)) return undefined;
      return { message: "The page does not list itself among its hreflang versions", actual: html.hreflang.map(({ lang }) => lang).join(", "), fix: "Add an hreflang link to the page itself." };
    }),
};

export const hreflangReciprocal: Rule = {
  id: "hreflang/reciprocal",
  title: "Language versions do not link back to each other",
  engines: ["google", "yandex"],
  evidence: [evidence(DOC, "If two pages don't both point to each other, the tags will be ignored.")],
  site: (site, source) =>
    perPage([...site.pages.values()].filter((page) => page.status === 200), source, "error", ({ html, path }) => {
      for (const { href } of html.hreflang) {
        const target = URL.canParse(href) ? site.pages.get(toPath(href)) : undefined;
        if (!target || target.path === path || target.status !== 200) continue;
        if (!target.html.hreflang.some((back) => URL.canParse(back.href) && toPath(back.href) === path)) {
          return { message: "A language version does not link back", actual: `${target.path} has no hreflang link to this page`, fix: "Output the same set of hreflang links on every language version." };
        }
      }
      return undefined;
    }),
};
