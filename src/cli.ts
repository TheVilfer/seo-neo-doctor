#!/usr/bin/env node
import { resolve } from "node:path";
import { text } from "node:stream/consumers";
import { parseArgs } from "node:util";

import { loadConfig, type Config } from "./config.ts";
import { findBingSite } from "./data/bing.ts";
import { credentialsFile, saveCredentials } from "./data/credentials.ts";
import { findProperty } from "./data/gsc.ts";
import { init } from "./init.ts";
import { count, printable, toJson, toText, type Report } from "./report.ts";
import { allRules } from "./rules/index.ts";
import { CannotRun, checkProject, checkStaged, checkUrl, diffProduction, withInsights } from "./run.ts";

const HELP = `seo-neo-doctor: SEO checks for source code, builds and production

  seo-neo-doctor init                 create the config and set up a commit hook
  seo-neo-doctor check                check the source and the existing build
  seo-neo-doctor check --staged       check staged source files (for a commit hook)
  seo-neo-doctor check --url <url>    check a running site
  seo-neo-doctor diff --prod <url>    compare the build with production
  seo-neo-doctor insights             rank problems by search traffic
  seo-neo-doctor connect gsc --key <service-account.json> --site <url>
  seo-neo-doctor connect bing --site <url>       the API key is read from stdin
  seo-neo-doctor explain [rule]       show a rule and its sources

Options
  --json             machine-readable report
  --info             also show notes
  --dist <dir>       folder with the built HTML
  --max-pages <n>    limit for --url and --prod, 50 by default
  --inspect <n>      insights: ask Google for the index status of the top pages
  --agents           init: add instructions to AGENTS.md
  --cwd <dir>        project folder

Exit codes: 0 no errors, 1 errors found, 2 the check could not run`;

const OPTIONS = {
  staged: { type: "boolean" }, json: { type: "boolean" }, info: { type: "boolean" }, agents: { type: "boolean" },
  help: { type: "boolean", short: "h" }, version: { type: "boolean", short: "v" },
  url: { type: "string" }, prod: { type: "string" }, site: { type: "string" }, key: { type: "string" }, dist: { type: "string" },
  cwd: { type: "string", default: "." }, "max-pages": { type: "string", default: "50" }, inspect: { type: "string", default: "0" },
} as const;

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: OPTIONS });
  const [command, argument] = positionals;
  if (values.version) {
    const { default: pkg } = (await import("../package.json", { with: { type: "json" } })) as { default: { version: string } };
    console.log(pkg.version);
    return 0;
  }
  if (values.help || !command) {
    console.log(HELP);
    return values.help ? 0 : 2;
  }
  const cwd = resolve(values.cwd);
  const maxPages = integer("--max-pages", values["max-pages"], 1);

  if (command === "init") {
    for (const line of init(cwd, { siteUrl: values.site && webUrl(values.site), agents: values.agents })) console.log(printableLines(line));
    return 0;
  }
  if (command === "connect") return connect(argument, values.site, values.key);

  const config = await loadConfig(cwd);
  if (command === "explain") return explain(argument, config);
  let report: Report;
  if (command === "check") {
    if (values.staged && values.url) throw new CannotRun("Use either --staged or --url.");
    if (values.staged) report = checkStaged(cwd, config);
    else if (values.url) report = await checkUrl(cwd, webUrl(values.url), maxPages, config);
    else report = checkProject(cwd, config, values.dist);
  } else if (command === "diff") {
    report = await diffProduction(cwd, siteOption(values.prod, config, "--prod"), maxPages, config, values.dist);
  } else if (command === "insights") {
    const site = siteOption(values.site, config, "--site");
    const checked = values.url ? await checkUrl(cwd, webUrl(values.url), maxPages, config) : checkProject(cwd, config, values.dist);
    report = await withInsights(checked, site, config, integer("--inspect", values.inspect, 0));
  } else throw new CannotRun(`Unknown command "${command}". Run seo-neo-doctor --help.`);

  console.log(values.json ? toJson(report) : toText(report, values.info));
  return count(report, "error") > 0 ? 1 : 0;
}

async function connect(service: string | undefined, site: string | undefined, keyFile: string | undefined): Promise<number> {
  if (service !== "gsc" && service !== "bing") throw new CannotRun("Use connect gsc or connect bing.");
  if (!site) throw new CannotRun("Name the site with --site https://example.com.");
  const siteUrl = webUrl(site);
  if (service === "gsc") {
    if (!keyFile) throw new CannotRun("Name the service account key with --key <file>.");
    const path = resolve(keyFile);
    const property = await findProperty(path, siteUrl);
    saveCredentials(siteUrl, { gsc: { keyFile: path, property } });
    console.log(printable(`Connected to ${property}. Only the path of the key is stored.`));
  } else {
    if (process.stdin.isTTY) console.error("Paste the Bing API key, then press Enter and Ctrl+D:");
    const apiKey = (await text(process.stdin)).trim();
    if (!apiKey) throw new CannotRun("No API key on stdin.");
    const bingSite = await findBingSite(apiKey, siteUrl);
    saveCredentials(siteUrl, { bing: { apiKey, siteUrl: bingSite } });
    console.log(printable(`Connected to ${bingSite}. The key is stored in ${credentialsFile()}, readable only by you.`));
  }
  return 0;
}

function explain(id: string | undefined, config: Config): number {
  const rules = allRules(config);
  if (!id) {
    for (const rule of rules) console.log(`${rule.id.padEnd(28)} ${rule.title}`);
    return 0;
  }
  const rule = rules.find((candidate) => candidate.id === id);
  if (!rule) throw new CannotRun(`Unknown rule "${id}". Run seo-neo-doctor explain.`);
  console.log(`${rule.id}\n${rule.title}\nApplies to: ${rule.engines.join(", ")}\n\nSources:`);
  for (const { url, quote, checkedAt } of rule.evidence) console.log(`- "${quote}"\n  ${url} (checked ${checkedAt})`);
  return 0;
}

const printableLines = (value: string): string => value.split("\n").map(printable).join("\n");

function siteOption(value: string | undefined, config: Config, name: string): string {
  const site = value ?? config.siteUrl;
  if (!site) throw new CannotRun(`Name the site with ${name} <url> or siteUrl in the config.`);
  return webUrl(site);
}

function integer(name: string, value: string, min: number): number {
  const number = Number(value);
  if (!Number.isInteger(number) || number < min) throw new CannotRun(`${name} must be an integer of at least ${min}.`);
  return number;
}

function webUrl(value: string): string {
  if (!URL.canParse(value) || !/^https?:$/.test(new URL(value).protocol)) throw new CannotRun(`"${value}" is not an http(s) URL.`);
  return value;
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(`seo-neo-doctor: ${printable((error as Error).message)}`);
  process.exitCode = 2;
}
