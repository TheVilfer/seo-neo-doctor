import type { DataSource, PageStats, Period } from "../config.ts";
import { bareHost } from "./credentials.ts";
import { requestJson } from "./http.ts";

const NAME = "Bing Webmaster Tools";
const API = "https://ssl.bing.com/webmaster/api.svc/json";

const call = async <T>(method: string, parameters: Record<string, string>): Promise<T> =>
  (await requestJson<{ d: T }>(NAME, `${API}/${method}?${new URLSearchParams(parameters)}`)).d;

export async function findBingSite(apiKey: string, siteUrl: string): Promise<string> {
  const sites = (await call<{ Url: string; IsVerified: boolean }[] | null>("GetUserSites", { apikey: apiKey })) ?? [];
  const site = sites.find(({ Url, IsVerified }) => IsVerified && bareHost(Url) === bareHost(siteUrl));
  if (!site) throw new Error(`${NAME}: ${bareHost(siteUrl)} is not among the verified sites of this key.`);
  return site.Url;
}

export function bingWebmaster({ apiKey, siteUrl }: { apiKey: string; siteUrl: string }): DataSource {
  let loaded: Promise<{ Query: string; Clicks: number; Impressions: number; Date: string }[] | null> | undefined;
  return {
    name: NAME,
    async pages({ from, to }: Period) {
      // The method has no period: it returns dated rows, with the page in "Query".
      loaded ??= call("GetPageStats", { siteUrl, apikey: apiKey });
      const stats = new Map<string, PageStats>();
      for (const row of (await loaded) ?? []) {
        const time = Number(/^\/Date\((-?\d+)/.exec(row.Date)?.[1]);
        const day = Number.isFinite(time) ? new Date(time).toISOString().slice(0, 10) : "";
        if (day < from || day > to) continue;
        const sum = stats.get(row.Query) ?? { clicks: 0, impressions: 0 };
        stats.set(row.Query, { clicks: sum.clicks + row.Clicks, impressions: sum.impressions + row.Impressions });
      }
      return stats;
    },
  };
}
