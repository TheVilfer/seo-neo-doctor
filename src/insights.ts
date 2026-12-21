import type { DataSource, PageStats, Period } from "./config.ts";
import { toPath, type Finding } from "./model.ts";
import { routePattern } from "./sources/routes.ts";

export interface Insights {
  period: Period;
  sources: string[];
  /** Pages that lost clicks against the previous period. */
  losing: { path: string; before: PageStats; now: PageStats }[];
  notIndexed: { url: string; state: string }[];
}

const DAY = 86_400_000;
const LENGTH = 28;
/** Search Console data for the last days is not final yet. */
const LAG = 3;
const MIN_CLICKS = 10;

export function periods(today = Date.now()): { now: Period; before: Period } {
  const day = (offset: number) => new Date(today - offset * DAY).toISOString().slice(0, 10);
  return {
    now: { from: day(LAG + LENGTH - 1), to: day(LAG) },
    before: { from: day(LAG + 2 * LENGTH - 1), to: day(LAG + LENGTH) },
  };
}

async function byPath(sources: DataSource[], period: Period): Promise<Map<string, PageStats>> {
  const total = new Map<string, PageStats>();
  for (const stats of await Promise.all(sources.map((source) => source.pages(period)))) {
    for (const [url, { clicks, impressions }] of stats) {
      if (!URL.canParse(url)) continue;
      const path = toPath(url);
      const sum = total.get(path) ?? { clicks: 0, impressions: 0 };
      total.set(path, { clicks: sum.clicks + clicks, impressions: sum.impressions + impressions });
    }
  }
  return total;
}

/** Adds real traffic to the findings and lists pages that need attention. */
export async function addInsights(findings: Finding[], sources: DataSource[], siteUrl: string, inspect: number): Promise<Insights> {
  const { now, before } = periods();
  const [current, previous] = await Promise.all([byPath(sources, now), byPath(sources, before)]);
  for (const finding of findings) {
    const patterns = finding.pages.filter((page) => page.includes("[")).map(routePattern);
    const impact = { clicks: 0, impressions: 0 };
    for (const [path, stats] of current) {
      if (!finding.pages.includes(path) && !patterns.some((pattern) => pattern.test(path))) continue;
      impact.clicks += stats.clicks;
      impact.impressions += stats.impressions;
    }
    finding.impact = impact;
  }
  const losing = [...previous]
    .map(([path, stats]) => ({ path, before: stats, now: current.get(path) ?? { clicks: 0, impressions: 0 } }))
    .filter((page) => page.before.clicks >= MIN_CLICKS && page.now.clicks < page.before.clicks * 0.7)
    .toSorted((a, b) => b.before.clicks - b.now.clicks - (a.before.clicks - a.now.clicks))
    .slice(0, 10);
  const top = [...current].toSorted(([, a], [, b]) => b.impressions - a.impressions).slice(0, inspect).map(([path]) => new URL(path, siteUrl).href);
  const notIndexed: Insights["notIndexed"] = [];
  if (top.length > 0) {
    for (const source of sources) {
      for (const [url, state] of (await source.inspect?.(top)) ?? []) notIndexed.push({ url, state });
    }
  }
  return { period: now, sources: sources.map((source) => source.name), losing, notIndexed };
}
