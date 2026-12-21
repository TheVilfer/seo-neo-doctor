// Finds rules whose sources changed: the quote is gone or the review is overdue.
// It only reports. A person decides what to do with the rule.
import { rules } from "../src/rules/index.ts";

const REVIEW_DAYS = 180;
const NAMED: Record<string, string> = { lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", amp: "&", rsquo: "’" };

const normalize = (html: string): string =>
  html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ")
    // Tags are dropped without a space, as in "robots<b>.txt</b>".
    .replace(/<\/?(?:p|div|li|td|th|tr|h\d|br|ul|ol|table|section)\b[^>]*>/gi, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (all, dec?: string, hex?: string, name?: string) =>
      dec ? String.fromCodePoint(Number(dec)) : hex ? String.fromCodePoint(Number.parseInt(hex, 16)) : (NAMED[name!.toLowerCase()] ?? all));

/** Applied to quotes too: they may contain a literal <title>, so tags stay. */
const plain = (text: string): string => text.replace(/[`*\\]/g, "").replace(/\s+/g, " ");

const evidence = rules.flatMap((rule) => rule.evidence.map((item) => ({ rule: rule.id, ...item })));
const pages = new Map<string, Promise<string>>();
const load = (url: string): Promise<string> => {
  const key = url.split("#")[0]!;
  if (!pages.has(key)) {
    pages.set(key, (async () => {
      const target = key.includes("developers.google.com") ? `${key}?hl=en` : key;
      const response = await fetch(target, { signal: AbortSignal.timeout(30_000), headers: { "user-agent": "Mozilla/5.0 (compatible; seo-neo-doctor-sources)", "accept-language": "en" } });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return plain(normalize(await response.text()));
    })());
  }
  return pages.get(key)!;
};

const problems = await Promise.all(evidence.map(async ({ rule, url, quote, checkedAt }) => {
  const line = (reason: string) => `- \`${rule}\`: ${reason}\n  > ${quote}\n\n  ${url}`;
  try {
    if (!(await load(url)).includes(plain(quote))) return line("the quote is no longer on the page");
  } catch (error) {
    return line(`the page could not be read (${(error as Error).message})`);
  }
  return Date.now() - Date.parse(checkedAt) > REVIEW_DAYS * 86_400_000 ? line(`last checked on ${checkedAt}`) : undefined;
}));
const found = problems.filter((problem) => problem !== undefined);
console.log(found.length === 0 ? `All ${evidence.length} quotes are in place.` : `${found.length} of ${evidence.length} sources need a review.\n\n${found.join("\n")}`);
process.exitCode = found.length === 0 ? 0 : 1;
