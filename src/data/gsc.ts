import { createSign } from "node:crypto";
import { readFileSync } from "node:fs";

import type { DataSource, PageStats, Period } from "../config.ts";
import { bareHost } from "./credentials.ts";
import { requestJson } from "./http.ts";

const NAME = "Google Search Console";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/webmasters.readonly";
const API = "https://www.googleapis.com/webmasters/v3/sites";
const INSPECT = "https://searchconsole.googleapis.com/v1/urlInspection/index:inspect";
const ROWS = 25_000;

interface ServiceAccount { client_email: string; private_key: string }

export function readKey(keyFile: string): ServiceAccount {
  const key = JSON.parse(readFileSync(keyFile, "utf8")) as Partial<ServiceAccount>;
  if (!key.client_email || !key.private_key) throw new Error(`${keyFile} is not a service account key.`);
  return key as ServiceAccount;
}

async function authorize(keyFile: string): Promise<Record<string, string>> {
  const key = readKey(keyFile);
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: key.client_email, scope: SCOPE, aud: TOKEN_URL, iat: now, exp: now + 3600 };
  const unsigned = `${encode({ alg: "RS256", typ: "JWT" })}.${encode(claims)}`;
  const assertion = `${unsigned}.${createSign("RSA-SHA256").update(unsigned).sign(key.private_key, "base64url")}`;
  const { access_token: token } = await requestJson<{ access_token: string }>(NAME, TOKEN_URL, {
    method: "POST",
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
  });
  return { authorization: `Bearer ${token}`, "content-type": "application/json" };
}

/** Picks the property for the site among those the account can read. */
export async function findProperty(keyFile: string, siteUrl: string): Promise<string> {
  const { siteEntry = [] } = await requestJson<{ siteEntry?: { siteUrl: string; permissionLevel: string }[] }>(NAME, API, { headers: await authorize(keyFile) });
  const properties = siteEntry.filter((entry) => entry.permissionLevel !== "siteUnverifiedUser").map((entry) => entry.siteUrl);
  const { hostname, origin } = new URL(siteUrl);
  const domain = properties
    .filter((name) => name.startsWith("sc-domain:"))
    .filter((name) => `.${hostname}`.endsWith(`.${name.slice("sc-domain:".length)}`))
    .toSorted((a, b) => b.length - a.length)[0];
  const property = domain ?? properties.find((name) => name === `${origin}/`);
  if (!property) {
    throw new Error(`${NAME}: no access to ${bareHost(siteUrl)}. Add ${readKey(keyFile).client_email} to the property as a user with restricted access.`);
  }
  return property;
}

export function searchConsole({ keyFile, property }: { keyFile: string; property: string }): DataSource {
  let headers: Promise<Record<string, string>> | undefined;
  const auth = () => (headers ??= authorize(keyFile));
  return {
    name: NAME,
    async pages({ from, to }: Period) {
      const stats = new Map<string, PageStats>();
      for (let startRow = 0; ; startRow += ROWS) {
        const { rows = [] } = await requestJson<{ rows?: { keys: string[]; clicks: number; impressions: number }[] }>(
          NAME, `${API}/${encodeURIComponent(property)}/searchAnalytics/query`,
          { method: "POST", headers: await auth(), body: JSON.stringify({ startDate: from, endDate: to, dimensions: ["page"], rowLimit: ROWS, startRow }) }
        );
        for (const { keys, clicks, impressions } of rows) stats.set(keys[0]!, { clicks, impressions });
        if (rows.length < ROWS) return stats;
      }
    },
    async inspect(urls: string[]) {
      const states = new Map<string, string>();
      for (const inspectionUrl of urls) {
        const { inspectionResult } = await requestJson<{ inspectionResult?: { indexStatusResult?: { verdict?: string; coverageState?: string } } }>(
          NAME, INSPECT, { method: "POST", headers: await auth(), body: JSON.stringify({ inspectionUrl, siteUrl: property }) }
        );
        const { verdict, coverageState } = inspectionResult?.indexStatusResult ?? {};
        if (verdict !== "PASS") states.set(inspectionUrl, coverageState ?? verdict ?? "unknown");
      }
      return states;
    },
  };
}
