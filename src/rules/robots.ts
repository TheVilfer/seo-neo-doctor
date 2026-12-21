import { toPath, type Location, type TextFile } from "../model.ts";
import { checkRobots, parseRobots, type Robots } from "../robots.ts";
import { evidence, GOOGLE, type RawFinding, type Rule } from "./context.ts";
import { noindexAgents } from "./agents.ts";

/** Crawlers that put pages into search. Training crawlers are a site owner's choice. */
const SEARCH_CRAWLERS: { engine: string; tokens: string[]; minor?: boolean }[] = [
  { engine: "Google", tokens: ["Googlebot"] },
  { engine: "Yandex", tokens: ["YandexBot", "Yandex"] },
  { engine: "Bing", tokens: ["Bingbot"] },
  { engine: "ChatGPT search", tokens: ["OAI-SearchBot"] },
  { engine: "Perplexity", tokens: ["PerplexityBot"], minor: true },
  { engine: "Claude search", tokens: ["Claude-SearchBot"], minor: true },
];

export const robotsBlocks: Rule = {
  id: "robots/blocks-search",
  title: "robots.txt blocks pages that should be in search",
  engines: ["google", "yandex", "bing", "chatgpt", "perplexity", "claude"],
  evidence: [
    {
      url: "https://www.rfc-editor.org/rfc/rfc9309.html#section-2.2.1",
      quote: 'If no matching group exists, crawlers MUST obey the group with a user-agent line with the "*" value, if present.',
      checkedAt: "2026-12-22",
    },
    {
      url: "https://developers.openai.com/api/docs/bots.md",
      quote: "Sites that are opted out of `OAI-SearchBot` will not be shown in ChatGPT search answers, though can still appear as navigational links.",
      checkedAt: "2026-12-22",
    },
    {
      url: "https://developers.google.com/search/docs/crawling-indexing/block-indexing",
      quote: "For the noindex rule to be effective, the page or resource must not be blocked by a robots.txt file",
      checkedAt: "2026-12-22",
    },
    evidence("https://docs.perplexity.ai/docs/resources/perplexity-crawlers", "To ensure your site appears in search results, we recommend allowing PerplexityBot in your site’s robots.txt file"),
    evidence("https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler", "Disabling Claude-SearchBot on your site prevents our system from indexing your content for search optimization"),
  ],
  source(model) {
    const file = "public/robots.txt";
    const text = model.files.get(file);
    return text === undefined ? [] : blocked({ text, file }, parseRobots(text), ["/"]);
  },
  site(site) {
    if (!site.robots) return [];
    const robots = parseRobots(site.robots.text);
    const paths = new Set(["/", ...(site.sitemap?.urls ?? []).map((url) => toPath(url))]);
    const findings = blocked(site.robots, robots, paths);
    for (const page of site.pages.values()) {
      if (paths.has(page.path) || noindexAgents(page).length === 0) continue;
      const verdict = checkRobots(robots, ["Googlebot"], page.path);
      if (verdict.allowed) continue;
      findings.push({
        severity: "warning",
        message: "Crawlers cannot see noindex because robots.txt blocks the page",
        actual: `Disallow: ${verdict.pattern}`,
        expected: "crawling allowed",
        fix: "Allow crawling so that noindex works, or protect the page with a password.",
        pages: [page.path],
      });
    }
    return findings;
  },
};

function blocked(file: TextFile, robots: Robots, paths: Iterable<string>): RawFinding[] {
  const findings: RawFinding[] = [];
  for (const path of paths) {
    // One Disallow is often repeated for every crawler: report it once.
    const byPattern = new Map<string, { engines: string[]; agents: Set<string>; minor: boolean }>();
    for (const { engine, tokens, minor = false } of SEARCH_CRAWLERS) {
      const verdict = checkRobots(robots, tokens, path);
      if (verdict.allowed) continue;
      const entry = byPattern.get(verdict.pattern!) ?? { engines: [], agents: new Set(), minor: true };
      entry.minor &&= minor;
      entry.engines.push(engine);
      entry.agents.add(verdict.agent!);
      byPattern.set(verdict.pattern!, entry);
    }
    for (const [pattern, { engines, agents, minor }] of byPattern) {
      const groups = [...agents].join(", ");
      findings.push({
        severity: minor ? "warning" : "error",
        message: `robots.txt blocks ${engines.join(", ")}`,
        actual: `Disallow: ${pattern} (User-agent: ${groups})`,
        expected: "crawling allowed",
        fix: `Narrow or remove "Disallow: ${pattern}" for: ${groups}.`,
        location: locateDisallow(file, pattern),
        pages: [path],
      });
    }
  }
  return findings;
}

function locateDisallow({ file, text }: TextFile, pattern: string): Location | undefined {
  if (!file) return undefined;
  // In a generator such as app/robots.ts the line of the output means nothing.
  if (!file.endsWith("robots.txt")) return { file, confidence: "likely" };
  const index = text.split(/\r?\n/).findIndex((line) => {
    const [key, value] = line.split("#")[0]!.split(":");
    return key?.trim().toLowerCase() === "disallow" && value?.trim() === pattern;
  });
  return { file, line: index === -1 ? undefined : index + 1, confidence: "exact" };
}

const ROBOTS_SPEC = `${GOOGLE}/crawling-indexing/robots/robots_txt`;
const KNOWN_FIELDS = new Set([
  "user-agent", "allow", "disallow", "sitemap", "clean-param", "crawl-delay", "host", "content-signal", "noindex", "request-rate", "visit-time",
]);

export const robotsSyntax: Rule = {
  id: "robots/syntax",
  title: "robots.txt has lines that crawlers ignore",
  engines: ["google", "yandex", "bing"],
  evidence: [
    evidence(ROBOTS_SPEC, "It must be a fully qualified URL, including the protocol and host"),
    evidence("https://yandex.ru/support/webmaster/en/robot-workings/clean-param", "In the first field, list the parameters that should be disregarded by the robot, separated by the & character."),
  ],
  source: (model) => {
    const file = "public/robots.txt";
    const text = model.files.get(file);
    return text === undefined ? [] : syntax({ text, file });
  },
  site: (site) => (site.robots ? syntax(site.robots) : []),
};

function syntax({ text, file }: TextFile): RawFinding[] {
  const isStatic = !file || file.endsWith("robots.txt");
  let hasGroup = false;
  return text.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/).flatMap((raw, index): RawFinding[] => {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) return [];
    const [, key, value] = /^([^:]+?)\s*:\s*(.*)$/.exec(line) ?? [];
    const field = key?.toLowerCase();
    if (field === "user-agent") hasGroup = true;
    const problem = !field
      ? ["The line has no colon", "Write it as \"field: value\"."]
      : !KNOWN_FIELDS.has(field)
        ? ["The field is unknown to search engines", "Check the spelling or remove the line."]
        : field === "noindex"
          ? ["noindex is not supported in robots.txt", "Use a robots meta tag or the X-Robots-Tag header."]
          : /^(?:dis)?allow$/.test(field) && !hasGroup
            ? ["The rule stands before any User-agent line", "Put it after a User-agent line."]
            : /^(?:dis)?allow$/.test(field) && value && !/^[/*]/.test(value)
              ? ["The path does not start with /", "Start the path with /."]
              : field === "sitemap" && !/^https?:\/\//i.test(value!)
                ? ["The Sitemap address is not absolute", "Use the full URL with https://."]
                : field === "clean-param" && !/^[^&\s]+(?:&[^&\s]+)*(?:\s+[A-Za-z0-9.\-/*_]+)?$/.test(value!)
                  ? ["Clean-param is malformed", "Write it as \"Clean-param: a&b /path\"."]
                  : undefined;
    return problem
      ? [{
          severity: "warning", message: problem[0]!, actual: line.slice(0, 120), fix: problem[1]!, pages: ["/robots.txt"],
          location: file ? { file, line: isStatic ? index + 1 : undefined, confidence: isStatic ? "exact" : "likely" } : undefined,
        }]
      : [];
  });
}

export const robotsGroups: Rule = {
  id: "robots/group-override",
  title: "A crawler has its own group and skips rules of the * group",
  engines: ["google", "yandex", "bing", "chatgpt"],
  evidence: [
    evidence(ROBOTS_SPEC, "Only one group is valid for a particular crawler."),
    evidence("https://yandex.ru/support/webmaster/en/robot-workings/user-agent", "If the User-agent: Yandex string is detected, the User-agent: * string is ignored."),
  ],
  site(site) {
    if (!site.robots) return [];
    const robots = parseRobots(site.robots.text);
    const rulesOf = (token: string) => robots.groups.filter((group) => group.agents.includes(token)).flatMap((group) => group.rules);
    const common = rulesOf("*").filter((rule) => !rule.allow);
    return SEARCH_CRAWLERS.flatMap(({ engine, tokens }): RawFinding[] => {
      const token = tokens.map((name) => name.toLowerCase()).find((name) => robots.groups.some((group) => group.agents.includes(name)));
      if (!token) return [];
      // A group that opens everything on purpose is a decision, not a slip.
      const own = rulesOf(token).filter((rule) => !rule.allow);
      if (own.length === 0) return [];
      const lost = common.filter((rule) => !own.some((other) => rule.pattern.startsWith(other.pattern.replace(/\*$/, "")))).map((rule) => rule.pattern);
      return lost.length === 0 ? [] : [{
        severity: "warning",
        message: `${engine} does not follow all Disallow rules of the * group`,
        actual: `missing in the group "${token}": ${lost.slice(0, 5).join(", ")}${lost.length > 5 ? `, +${lost.length - 5}` : ""}`,
        expected: "the rules repeated, or no separate group",
        fix: `Copy the rules into the group "${token}" if they should apply to it.`,
        location: site.robots?.file ? { file: site.robots.file, confidence: "likely" } : undefined,
        pages: ["/robots.txt"],
      }];
    });
  },
};
