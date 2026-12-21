import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, mock, test } from "node:test";

import { bingWebmaster, findBingSite } from "../src/data/bing.ts";
import { credentialsFile, credentialsFor, saveCredentials } from "../src/data/credentials.ts";
import { findProperty, searchConsole } from "../src/data/gsc.ts";
import { init } from "../src/init.ts";
import { addInsights, periods } from "../src/insights.ts";
import type { Finding } from "../src/model.ts";

const dir = mkdtempSync(join(tmpdir(), "seo-neo-doctor-"));
process.env.XDG_CONFIG_HOME = dir;
after(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => mock.restoreAll());

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const keyFile = join(dir, "key.json");
writeFileSync(keyFile, JSON.stringify({ client_email: "bot@x.iam.gserviceaccount.com", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) }));

function answer(reply: (url: string, init: RequestInit) => unknown) {
  const calls: string[] = [];
  mock.method(globalThis, "fetch", async (url: string, init: RequestInit = {}) => {
    calls.push(url);
    const body = url.includes("oauth2") ? token(init) : reply(url, init);
    return body instanceof Response ? body : Response.json(body);
  });
  return calls;
}

function token(init: RequestInit) {
  const assertion = (init.body as URLSearchParams).get("assertion")!;
  const [header, claims, signature] = assertion.split(".");
  assert.ok(verify("RSA-SHA256", Buffer.from(`${header}.${claims}`), publicKey, Buffer.from(signature!, "base64url")));
  const { iss, scope, aud } = JSON.parse(Buffer.from(claims!, "base64url").toString());
  assert.deepEqual([iss, scope, aud], ["bot@x.iam.gserviceaccount.com", "https://www.googleapis.com/auth/webmasters.readonly", "https://oauth2.googleapis.com/token"]);
  return { access_token: "t" };
}

test("Search Console: signs in once, reads all rows, inspects", async () => {
  const calls = answer((url, init) => {
    assert.equal((init.headers as Record<string, string>).authorization, "Bearer t");
    const body = JSON.parse(init.body as string);
    if (url.includes(":inspect")) return { inspectionResult: { indexStatusResult: body.inspectionUrl.endsWith("/a") ? { verdict: "PASS" } : { verdict: "NEUTRAL", coverageState: "Crawled - currently not indexed" } } };
    assert.match(url, /sites\/sc-domain%3Aa\.ru\/searchAnalytics\/query$/);
    const size = body.startRow === 0 ? 25_000 : 1;
    return { rows: Array.from({ length: size }, (_, i) => ({ keys: [`https://a.ru/${body.startRow + i}`], clicks: 1, impressions: 2 })) };
  });
  const source = searchConsole({ keyFile, property: "sc-domain:a.ru" });
  assert.equal((await source.pages({ from: "2026-01-01", to: "2026-01-28" })).size, 25_001);
  assert.deepEqual([...(await source.inspect!(["https://a.ru/a", "https://a.ru/b"]))], [["https://a.ru/b", "Crawled - currently not indexed"]]);
  assert.equal(calls.filter((url) => url.includes("oauth2")).length, 1);
});

test("Search Console: finds the closest property, explains missing access", async () => {
  const entries = ["sc-domain:ru", "sc-domain:a.ru", "https://a.ru/", "sc-domain:notblog.a.ru"].map((siteUrl) => ({ siteUrl, permissionLevel: "siteRestrictedUser" }));
  answer(() => ({ siteEntry: entries }));
  assert.equal(await findProperty(keyFile, "https://blog.a.ru"), "sc-domain:a.ru");
  mock.restoreAll();
  answer(() => ({}));
  await assert.rejects(findProperty(keyFile, "https://a.ru"), /Add bot@x\.iam/);
});

test("Bing: sums dated rows of the period and never shows the key", async () => {
  answer((url) => url.includes("GetUserSites")
    ? { d: [{ Url: "https://www.a.ru/", IsVerified: true }] }
    : { d: [["2026-01-05", 1], ["2026-01-12", 2], ["2025-01-01", 50]].map(([day, clicks]) => ({ Query: "https://a.ru/x", Clicks: clicks, Impressions: 10, Date: `/Date(${Date.parse(day as string)}-0700)/` })) });
  assert.equal(await findBingSite("SECRET", "https://a.ru"), "https://www.a.ru/");
  const stats = await bingWebmaster({ apiKey: "SECRET", siteUrl: "https://a.ru/" }).pages({ from: "2026-01-01", to: "2026-01-28" });
  assert.deepEqual([...stats], [["https://a.ru/x", { clicks: 3, impressions: 20 }]]);
  mock.restoreAll();
  mock.method(globalThis, "fetch", async (url: string) => { throw new TypeError(`fetch failed ${url}`); });
  await assert.rejects(findBingSite("SECRET", "https://a.ru"), (error: Error) => !`${error.stack}${String(error.cause)}`.includes("SECRET"));
});

test("credentials are private and stay per site", () => {
  saveCredentials("https://a.ru", { bing: { apiKey: "k", siteUrl: "https://a.ru/" } });
  saveCredentials("https://a.ru/x", { gsc: { keyFile, property: "sc-domain:a.ru" } });
  assert.equal(statSync(credentialsFile()).mode & 0o777, 0o600);
  assert.deepEqual(Object.keys(credentialsFor("https://a.ru")).toSorted(), ["bing", "gsc"]);
  assert.equal(credentialsFor("https://b.ru").bing, undefined);
});

test("insights: traffic of dynamic routes, falling pages, index status", async () => {
  const { now, before } = periods(Date.parse("2026-12-22T12:00:00Z"));
  assert.deepEqual([before, now], [{ from: "2026-10-25", to: "2026-11-21" }, { from: "2026-11-22", to: "2026-12-19" }]);
  let call = 0;
  const source = {
    name: "s",
    pages: async () => new Map([["https://a.ru/blog/x/", { clicks: call++ === 0 ? 2 : 40, impressions: 100 }], ["https://www.a.ru/blog/x", { clicks: 0, impressions: 5 }], ["https://a.ru/z", { clicks: 1, impressions: 1 }]]),
    inspect: async (urls: string[]) => new Map(urls.map((url) => [url, "bad"])),
  };
  const finding: Finding = { rule: "r", severity: "error", layer: "source", message: "m", fix: "f", pages: ["/blog/[slug]"] };
  const result = await addInsights([finding], [source], "https://a.ru", 1);
  assert.deepEqual(finding.impact, { clicks: 2, impressions: 105 });
  assert.deepEqual(result.losing.map(({ path }) => path), ["/blog/x"]);
  assert.deepEqual(result.notIndexed, [{ url: "https://a.ru/blog/x", state: "bad" }]);
});

test("init adds only what is missing and can run twice", () => {
  const cwd = join(dir, "project");
  mkdirSync(join(cwd, ".husky"), { recursive: true });
  writeFileSync(join(cwd, "package.json"), '{"dependencies":{"astro":"6"}}');
  writeFileSync(join(cwd, "pnpm-lock.yaml"), "");
  writeFileSync(join(cwd, ".husky/pre-commit"), "pnpm test\n");
  writeFileSync(join(cwd, "AGENTS.md"), "# Rules\n");
  assert.equal(init(cwd, { siteUrl: "https://a.ru/x", agents: true })[0], "Framework: astro");
  const read = () => ["seo-neo-doctor.config.mjs", ".husky/pre-commit", "AGENTS.md"].map((file) => readFileSync(join(cwd, file), "utf8"));
  const first = read();
  assert.match(first[0]!, /siteUrl: "https:\/\/a\.ru"/);
  assert.equal(first[1], "pnpm test\n\npnpm exec seo-neo-doctor check --staged\n");
  assert.match(first[2]!, /^# Rules\n\n<!-- seo-neo-doctor -->/);
  init(cwd, { agents: true });
  assert.deepEqual(read(), first);
});
