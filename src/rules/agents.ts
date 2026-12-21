import type { Page } from "../model.ts";

/** Robots directives of the page from meta tags and X-Robots-Tag, by crawler. */
export function directives(page: Page): { agent: string; value: string }[] {
  const split = (agent: string, content: string) =>
    content.toLowerCase().split(",").map((part) => ({ agent, value: part.trim().replace(/\s*:\s*/, ":") }));
  return [
    ...page.html.robots.flatMap(({ agent, content }) => split(agent === "robots" ? "all" : agent, content)),
    ...page.xRobotsTag.flatMap((header) => {
      const match = /^\s*([\w-]+)\s*:\s*(.*)$/.exec(header);
      // "unavailable_after: date" is a directive, not a crawler name.
      const named = match && !/^(?:unavailable_after|max-)/i.test(match[1]!);
      return named ? split(match[1]!.toLowerCase(), match[2]!) : split("all", header);
    }),
  ];
}

/** Crawlers that are told not to index the page, "all" for a general rule. */
export const noindexAgents = (page: Page): string[] => [
  ...new Set(directives(page).filter(({ value }) => /^(?:noindex|none)$/.test(value)).map(({ agent }) => agent)),
];
