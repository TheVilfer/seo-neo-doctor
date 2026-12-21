import { parseHtml } from "../html.ts";
import { toPath, type Page, type Site, type SitemapFile } from "../model.ts";
import { checkRobots, parseRobots } from "../robots.ts";
import { internalLinks } from "../rules/links.ts";
import { parseSitemap } from "../sitemap.ts";
import { mergeSitemaps } from "./static-build.ts";

export interface LiveOptions {
  maxPages: number;
  /** Paths to request in addition to the sitemap. */
  extraPaths?: Iterable<string>;
  timeoutMs?: number;
}

type Result =
  | { ok: true; status: number; text: string; headers: Headers }
  | { ok: false; reason: string };

const USER_AGENT = "seo-neo-doctor/0.1 (site audit run by its developer)";
const CONCURRENCY = 4;
const MAX_REDIRECTS = 5;
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_CHILD_SITEMAPS = 10;

export async function readLive(url: string, options: LiveOptions): Promise<Site> {
  const base = new URL(url);
  const site: Site = { layer: "live", origin: base.origin, pages: new Map(), notChecked: [], complete: false };
  const statuses = new Map<string, number>();
  site.resolve = (path) => {
    const status = statuses.get(path);
    return status === undefined ? undefined : status < 400;
  };
  const skip = (target: string, reason: string) =>
    site.notChecked.push({ layer: "live", target, reason });
  // Only this origin is requested, also for sitemap URLs with another host.
  const load = (path: string) => request(onOrigin(base, path), options.timeoutMs ?? 10_000);
  const addPage = async (target: string, isLink = false): Promise<boolean> => {
    const path = toPath(target);
    const result = await load(target);
    if (!result.ok) {
      skip(target, result.reason);
      return false;
    }
    statuses.set(path, result.status);
    const isHtml = result.headers.get("content-type")?.includes("html");
    if (result.status === 200 && !isHtml) {
      if (!isLink) skip(target, "not an HTML page");
      return true;
    }
    // A linked page that is missing is a broken link, not a page of the site.
    if (isLink && result.status !== 200) return true;
    const page: Page = {
      path,
      status: result.status,
      html: parseHtml(result.text),
      xRobotsTag: [result.headers.get("x-robots-tag") ?? []].flat(),
      redirectTo: result.headers.get("location") ?? undefined,
    };
    site.pages.set(path, page);
    if (page.status !== 200) skip(target, `HTTP ${page.status}, the content was not checked`);
    return true;
  };

  // One request decides whether the site can be read at all.
  if (!(await addPage("/"))) return site;

  const robots = await load("/robots.txt");
  let sitemapPath = "/sitemap.xml";
  if (!robots.ok) skip("/robots.txt", robots.reason);
  else if (robots.status >= 500) skip("/robots.txt", `HTTP ${robots.status}`);
  else {
    const isText = robots.status === 200 && !/^\s*</.test(robots.text);
    site.robots = { text: isText ? robots.text : "" };
    const declared = parseRobots(site.robots.text).sitemaps.find((s) => URL.canParse(s));
    if (declared) sitemapPath = pathAndQuery(declared);
  }

  site.sitemap = await readSitemap(sitemapPath, load, skip);
  const urls = site.sitemap?.urls;

  // Request URLs as written: a missing trailing slash would cost a redirect.
  const wanted = new Map<string, string>();
  for (const url of urls ?? []) wanted.set(toPath(url), pathAndQuery(url));
  for (const path of options.extraPaths ?? []) if (!wanted.has(path)) wanted.set(path, path);
  const paths = [...wanted].filter(([path]) => !site.pages.has(path)).map(([, target]) => target);
  const fetchAll = async (targets: string[], isLink: boolean) => {
    const queue = targets.slice(0, Math.max(0, options.maxPages - statuses.size));
    const rest = targets.length - queue.length;
    await Promise.all(
      Array.from({ length: CONCURRENCY }, async () => {
        for (let next = queue.shift(); next !== undefined; next = queue.shift()) await addPage(next, isLink);
      })
    );
    if (rest > 0) skip(`${rest} more ${isLink ? "linked address(es)" : "page(s)"}`, `limit of ${options.maxPages}; use --max-pages`);
    return rest === 0;
  };
  const allPages = await fetchAll(paths, false);
  if (allPages) {
    const rules = parseRobots(site.robots?.text ?? "");
    const linked = new Set([...site.pages.values()].filter((page) => page.status === 200).flatMap((page) => [...internalLinks(site, page)]));
    // Opening these addresses could change something or is not wanted by the owner.
    const isSafe = (path: string) => !/log-?out|sign-?out|delete|unsubscribe/i.test(path) && checkRobots(rules, [], path).allowed;
    const targets = [...linked].filter((path) => !statuses.has(path) && isSafe(path));
    site.complete = (await fetchAll(targets, true)) && Boolean(urls);
  }
  const probe = await load("/seo-neo-doctor-missing-page");
  site.softNotFound = probe.ok && probe.status === 200;
  return site;
}

async function readSitemap(
  path: string,
  load: (path: string) => Promise<Result>,
  skip: (target: string, reason: string) => void
): Promise<SitemapFile | undefined> {
  const result = await load(path);
  const sitemap = result.ok && result.status === 200 ? parseSitemap(result.text) : undefined;
  if (!sitemap) {
    skip(path, result.ok ? `no readable sitemap (HTTP ${result.status})` : result.reason);
    return undefined;
  }
  if (sitemap.kind === "urlset") return sitemap;
  const texts = new Map<string, string>();
  for (const child of sitemap.urls.slice(0, MAX_CHILD_SITEMAPS)) {
    const loaded = await load(pathAndQuery(child));
    if (loaded.ok && loaded.status === 200 && parseSitemap(loaded.text)?.kind === "urlset") texts.set(child, loaded.text);
    else skip(pathAndQuery(child), loaded.ok ? `no readable sitemap (HTTP ${loaded.status})` : loaded.reason);
  }
  const rest = sitemap.urls.length - MAX_CHILD_SITEMAPS;
  if (rest > 0) skip(`${rest} more sitemap(s)`, `limit of ${MAX_CHILD_SITEMAPS}`);
  return mergeSitemaps(sitemap, (url) => texts.get(url));
}

const pathAndQuery = (url: string): string => {
  const { pathname, search } = new URL(url);
  return pathname + search;
};

/** A path such as "//10.0.0.1/" must stay a path and not become a host. */
function onOrigin(base: URL, pathWithQuery: string): URL {
  const [path, ...query] = pathWithQuery.split("?");
  const url = new URL(base.origin);
  url.pathname = path!;
  url.search = query.join("?");
  return url;
}

async function request(start: URL, timeoutMs: number): Promise<Result> {
  let url = start;
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const response = await fetch(url, {
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
        headers: { "user-agent": USER_AGENT, accept: "text/html,application/xml,text/plain;q=0.9,*/*;q=0.8" },
      });
      const location = response.headers.get("location");
      if (response.status >= 300 && response.status < 400 && location) {
        await response.body?.cancel();
        const next = new URL(location, url);
        if (/captcha|challenge/i.test(next.pathname)) return { ok: false, reason: "the site asks for a captcha" };
        // Never follow a public site to another host, including internal ones.
        if (bareHost(next) !== bareHost(start)) {
          return { ok: false, reason: `redirects to another host: ${next.host}` };
        }
        if (toPath(next.href) !== toPath(start.href)) {
          return { ok: true, status: response.status, text: "", headers: response.headers };
        }
        url = next;
        continue;
      }
      if (response.headers.get("cf-mitigated") === "challenge") {
        await response.body?.cancel();
        return { ok: false, reason: "the site asks for a captcha" };
      }
      if ([401, 403, 429, 503].includes(response.status)) {
        await response.body?.cancel();
        return { ok: false, reason: `the server refused the request: HTTP ${response.status}` };
      }
      const type = response.headers.get("content-type") ?? "text/";
      if (!/text|xml|html/i.test(type)) {
        await response.body?.cancel();
        return { ok: true, status: response.status, text: "", headers: response.headers };
      }
      return { ok: true, status: response.status, text: await readBody(response), headers: response.headers };
    }
    return { ok: false, reason: "too many redirects" };
  } catch (error) {
    const { name, message, cause } = error as Error & { cause?: { code?: string } };
    if (name === "TimeoutError") return { ok: false, reason: `no response in ${timeoutMs / 1000} s` };
    return { ok: false, reason: cause?.code ?? message };
  }
}

const bareHost = (url: URL): string =>
  `${url.hostname.replace(/^www\./, "")}:${/^(?:80|443)?$/.test(url.port) ? "" : url.port}`;

async function readBody(response: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new Error("the response is larger than 5 MB");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}
