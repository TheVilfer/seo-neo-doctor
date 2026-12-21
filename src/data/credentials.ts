import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface SiteCredentials {
  gsc?: { keyFile: string; property: string };
  bing?: { apiKey: string; siteUrl: string };
}

type Store = Record<string, SiteCredentials>;

/** Outside any repository, so keys cannot be committed. */
export const credentialsFile = (): string =>
  join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "seo-neo-doctor", "credentials.json");

const read = (): Store => (existsSync(credentialsFile()) ? (JSON.parse(readFileSync(credentialsFile(), "utf8")) as Store) : {});

/** Environment variables win over the file, which suits CI. */
export function credentialsFor(siteUrl: string): SiteCredentials {
  const stored = read()[new URL(siteUrl).host] ?? {};
  const { SEO_NEO_DOCTOR_GSC_KEY_FILE: keyFile, SEO_NEO_DOCTOR_GSC_PROPERTY: property, SEO_NEO_DOCTOR_BING_KEY: apiKey } = process.env;
  return {
    gsc: keyFile ? { keyFile, property: property || stored.gsc?.property || `sc-domain:${bareHost(siteUrl)}` } : stored.gsc,
    bing: apiKey ? { apiKey, siteUrl: stored.bing?.siteUrl ?? `${new URL(siteUrl).origin}/` } : stored.bing,
  };
}

export function saveCredentials(siteUrl: string, added: SiteCredentials): void {
  const file = credentialsFile();
  const store = read();
  const { host } = new URL(siteUrl);
  store[host] = { ...store[host], ...added };
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 });
  // The mode above applies only to a new file.
  chmodSync(file, 0o600);
}

export const bareHost = (url: string): string => new URL(url).hostname.replace(/^www\./, "");
