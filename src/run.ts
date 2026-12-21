import type { Config, DataSource } from "./config.ts";
import { bingWebmaster } from "./data/bing.ts";
import { credentialsFor } from "./data/credentials.ts";
import { searchConsole } from "./data/gsc.ts";
import { diffSites } from "./diff.ts";
import { addInsights } from "./insights.ts";
import type { Finding, Site } from "./model.ts";
import type { Report } from "./report.ts";
import { checkSite, checkSource, ignoreFilter } from "./rules/index.ts";
import { isRelevant, stagedFiles } from "./sources/files.ts";
import { readLive } from "./sources/live.ts";
import { resolveField, type SourceModel } from "./sources/next-source.ts";
import { readBuild, readSource } from "./sources/project.ts";

/** The check could not run at all: exit code 2. */
export class CannotRun extends Error {}

const empty = (): Report => ({ checked: [], findings: [], notChecked: [] });

function addSource(report: Report, model: SourceModel, config: Config): void {
  const pages = model.segments.filter((segment) => segment.kind === "page");
  report.checked.push(`source (${pages.length} routes)`);
  report.findings.push(...checkSource(model, config));
  for (const file of model.parseErrors) {
    report.notChecked.push({ layer: "source", target: file, reason: "syntax error" });
  }
  const computed = pages.filter((page) => resolveField(model, page, "canonical").field.state === "unknown");
  if (computed.length > 0) {
    report.notChecked.push({
      layer: "source",
      target: `canonical of ${computed.length} route(s)`,
      reason: "computed in code; checked in a build or with --url",
    });
  }
}

function addSite(report: Report, site: Site, source: SourceModel, config: Config): void {
  report.checked.push(`${site.layer} (${site.pages.size} pages)`);
  report.findings.push(...checkSite(site, source, config));
  report.notChecked.push(...site.notChecked);
}

export function checkStaged(cwd: string, config: Config = {}): Report {
  const report = empty();
  const staged = stagedFiles(cwd);
  if (![...staged].some(isRelevant)) {
    report.checked.push("staged files (none affect SEO)");
    return report;
  }
  // The whole index is read because a layout affects pages that are not staged.
  addSource(report, readSource(cwd, "index"), config);
  report.findings = report.findings.filter((finding) =>
    [finding.location?.file, ...(finding.related ?? [])].some((file) => file && staged.has(file))
  );
  return report;
}

export function checkProject(cwd: string, config: Config, dist?: string): Report {
  const report = empty();
  const source = readSource(cwd, "worktree");
  const build = readBuild(cwd, source, dist ?? config.dist);
  if (source.segments.length === 0 && !build) {
    throw new CannotRun("No pages found. Build the site, name the folder with --dist, or use --url to check a running site.");
  }
  addSource(report, source, config);
  if (build) {
    addSite(report, build, source, config);
    report.findings = withoutRepeats(report.findings);
  } else report.notChecked.push({ layer: "build", target: "the built site", reason: "no build found; build the site first" });
  return report;
}

export async function checkUrl(cwd: string, url: string, maxPages: number, config: Config): Promise<Report> {
  const report = empty();
  const site = await readLive(url, { maxPages });
  assertRead(site, url);
  addSite(report, site, readSource(cwd, "worktree"), config);
  return report;
}

export async function diffProduction(cwd: string, url: string, maxPages: number, config: Config, dist?: string): Promise<Report> {
  const report = empty();
  const source = readSource(cwd, "worktree");
  const build = readBuild(cwd, source, dist ?? config.dist);
  if (!build) throw new CannotRun("No build found. Build the site first.");
  const live = await readLive(url, { maxPages, extraPaths: build.pages.keys() });
  assertRead(live, url);
  const compared = [...build.pages.keys()].filter((path) => live.pages.has(path));
  const ignored = ignoreFilter(config);
  report.checked.push(`production against the build (${compared.length} of ${build.pages.size} pages)`);
  report.findings.push(...diffSites(build, live, source).filter((finding) => !finding.pages.every(ignored)));
  report.notChecked.push(...build.notChecked, ...live.notChecked);
  return report;
}

/** Ranks the findings of a report by real search traffic. */
export async function withInsights(report: Report, siteUrl: string, config: Config, inspect: number): Promise<Report> {
  const { gsc, bing } = credentialsFor(siteUrl);
  const sources: DataSource[] = [
    ...(gsc ? [searchConsole(gsc)] : []),
    ...(bing ? [bingWebmaster(bing)] : []),
    ...(config.plugins ?? []).flatMap((plugin) => plugin.dataSources ?? []),
  ];
  if (sources.length === 0) throw new CannotRun(`No data source for ${new URL(siteUrl).host}. Run seo-neo-doctor connect gsc or connect bing.`);
  report.insights = await addInsights(report.findings, sources, siteUrl, inspect);
  return report;
}

/** The build repeats an inherited canonical that the source check has explained. */
function withoutRepeats(findings: Finding[]): Finding[] {
  const explained = new Set(
    findings.filter((f) => f.rule === "canonical/inherited").map((f) => f.location?.file)
  );
  return findings.filter((f) => !(/^canonical\/(?:target|chain)$/.test(f.rule) && explained.has(f.location?.file)));
}

function assertRead(site: Site, url: string): void {
  if (![...site.pages.values()].some((page) => page.status === 200)) {
    throw new CannotRun(`${url} was not checked: ${site.notChecked[0]?.reason ?? "no pages"}`);
  }
}
