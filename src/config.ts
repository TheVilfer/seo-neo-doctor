import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import type { Severity } from "./model.ts";
import type { Rule } from "./rules/context.ts";

export interface PageStats {
  clicks: number;
  impressions: number;
}

export interface Period {
  /** YYYY-MM-DD, both inclusive. */
  from: string;
  to: string;
}

export interface DataSource {
  name: string;
  /** Statistics by full page URL. */
  pages(period: Period): Promise<Map<string, PageStats>>;
  /** A short status for each URL that is not indexed. */
  inspect?(urls: string[]): Promise<Map<string, string>>;
}

export interface Plugin {
  name: string;
  rules?: Rule[];
  dataSources?: DataSource[];
}

export interface Config {
  /** Production origin, the default for diff and insights. */
  siteUrl?: string;
  /** Folder with finished HTML when it cannot be found automatically. */
  dist?: string;
  rules?: Record<string, "off" | Severity>;
  /** Paths to skip, for example "/admin/*". */
  ignore?: string[];
  plugins?: Plugin[];
}

export const defineConfig = (config: Config): Config => config;

export const CONFIG_FILES = ["seo-neo-doctor.config.ts", "seo-neo-doctor.config.mjs", "seo-neo-doctor.config.js"];

export async function loadConfig(cwd: string): Promise<Config> {
  const file = CONFIG_FILES.find((name) => existsSync(join(cwd, name)));
  if (!file) return {};
  const { default: config } = (await import(pathToFileURL(join(cwd, file)).href)) as { default?: Config };
  if (!config || typeof config !== "object") throw new Error(`${file} must have a default export with the settings.`);
  const severities = ["off", "error", "warning", "info"];
  for (const [rule, severity] of Object.entries(config.rules ?? {})) {
    if (!severities.includes(severity)) throw new Error(`${file}: rules["${rule}"] must be one of ${severities.join(", ")}.`);
  }
  return config;
}
