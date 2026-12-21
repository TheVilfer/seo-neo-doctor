import { Parser } from "htmlparser2";

import type { HtmlFacts } from "./model.ts";

const ROBOTS_META = new Set(["robots", "googlebot", "bingbot", "yandex"]);
const INVISIBLE = new Set(["script", "style", "noscript", "template", "svg", "head"]);

export function parseHtml(html: string): HtmlFacts {
  const facts: HtmlFacts = {
    canonicals: [], robots: [], h1: [], jsonLd: [], viewport: false, hreflang: [], links: [], images: [], text: "",
  };
  const hidden: string[] = [];
  const text: string[] = [];
  let capture: { tag: string; text: string } | undefined;
  let link: { href?: string; text: string; nofollow: boolean } | undefined;

  const parser = new Parser({
    onopentag(tag, attrs) {
      if (tag === "html") facts.lang = attrs.lang?.trim();
      if (tag === "meta") {
        const name = attrs.name?.toLowerCase();
        if (name && ROBOTS_META.has(name)) facts.robots.push({ agent: name, content: attrs.content ?? "" });
        if (name === "description") facts.description ??= clean(attrs.content ?? "");
        if (name === "viewport") facts.viewport = true;
      }
      if (tag === "link") {
        const rel = attrs.rel?.toLowerCase().split(/\s+/) ?? [];
        if (rel.includes("canonical")) facts.canonicals.push(attrs.href ?? "");
        if (rel.includes("alternate") && attrs.hreflang) {
          facts.hreflang.push({ lang: attrs.hreflang.trim(), href: attrs.href ?? "" });
        }
      }
      if (tag === "a" && !hidden.length) {
        link = {
          href: attrs.href?.trim(),
          text: `${attrs["aria-label"] ?? ""}${attrs.title ?? ""}`,
          nofollow: /\bnofollow\b/i.test(attrs.rel ?? ""),
        };
        facts.links.push(link);
      }
      if (tag === "img" && !hidden.length) {
        const decorative = attrs.role === "presentation" || attrs["aria-hidden"] === "true";
        facts.images.push({ src: attrs.src ?? "", alt: decorative ? "" : attrs.alt });
        if (link) link.text += attrs.alt ?? "";
      }
      if (link && tag === "svg") link.text += attrs["aria-label"] ?? "";
      const isJsonLd = tag === "script" && attrs.type?.trim().toLowerCase() === "application/ld+json";
      // <title> is also a valid SVG element, so only the document title counts.
      if (tag === "h1" || isJsonLd || (tag === "title" && !hidden.includes("svg"))) capture = { tag, text: "" };
      if (INVISIBLE.has(tag)) hidden.push(tag);
    },
    ontext(chunk) {
      if (capture) capture.text += chunk;
      // An SVG title names an icon link.
      if (link && (!hidden.length || hidden.at(-1) === "svg")) link.text += chunk;
      if (!hidden.length) text.push(chunk);
    },
    onclosetag(tag) {
      if (hidden.at(-1) === tag) hidden.pop();
      if (tag === "a") link = undefined;
      if (!hidden.length) text.push(" ");
      if (capture?.tag !== tag) return;
      const value = capture.text;
      capture = undefined;
      if (tag === "script") facts.jsonLd.push({ raw: value });
      if (tag === "title") facts.title ??= clean(value);
      if (tag === "h1") facts.h1.push(clean(value));
    },
  });
  parser.end(html);
  facts.text = clean(text.join(""));
  for (const item of facts.links) item.text = clean(item.text);
  return facts;
}

const clean = (text: string): string => text.replace(/\s+/g, " ").trim();
