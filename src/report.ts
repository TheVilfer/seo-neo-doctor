import type { Insights } from "./insights.ts";
import type { Finding, NotChecked, Severity } from "./model.ts";
import { rules } from "./rules/index.ts";

export interface Report {
  /** What was read, for example "source: 12 routes". */
  checked: string[];
  findings: Finding[];
  notChecked: NotChecked[];
  insights?: Insights;
}

const ORDER: Record<Severity, number> = { error: 0, warning: 1, info: 2 };
const SHOWN_PAGES = 5;
const SHOWN_SKIPPED = 10;

export const count = (report: Report, severity: Severity): number =>
  report.findings.filter((finding) => finding.severity === severity).length;

/** Site content must not control the terminal or start a new line in a CI log. */
export const printable = (text: string): string =>
  text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);

const sorted = (findings: Finding[]): Finding[] =>
  findings.toSorted((a, b) => ORDER[a.severity] - ORDER[b.severity] || (b.impact?.impressions ?? 0) - (a.impact?.impressions ?? 0) || a.rule.localeCompare(b.rule));

const sourceUrl = (rule: string): string | undefined =>
  rules.find(({ id }) => id === rule)?.evidence[0]?.url;

export function toJson(report: Report): string {
  return JSON.stringify(
    {
      schemaVersion: 1,
      summary: { errors: count(report, "error"), warnings: count(report, "warning"), info: count(report, "info") },
      checked: report.checked,
      findings: sorted(report.findings).map(({ related: _, ...finding }) => ({ ...finding, source: sourceUrl(finding.rule) })),
      notChecked: report.notChecked,
      insights: report.insights,
    },
    null,
    2
  );
}

export function toText(report: Report, showInfo = false): string {
  const lines: string[] = [];
  for (const finding of sorted(report.findings)) {
    if (finding.severity === "info" && !showInfo) continue;
    const { location } = finding;
    const place = location
      ? `${location.file}${location.line ? `:${location.line}` : ""}${location.confidence === "likely" ? " (likely)" : ""}`
      : finding.pages[0];
    lines.push(`${finding.severity.toUpperCase()} ${finding.rule} [${finding.layer}] ${place}`);
    lines.push(`  ${finding.message}`);
    if (finding.actual !== undefined) lines.push(`  actual:   ${finding.actual}`);
    if (finding.expected !== undefined) lines.push(`  expected: ${finding.expected}`);
    lines.push(`  fix:      ${finding.fix}`);
    const more = finding.pages.length - SHOWN_PAGES;
    lines.push(`  pages (${finding.pages.length}): ${finding.pages.slice(0, SHOWN_PAGES).join(", ")}${more > 0 ? `, +${more}` : ""}`);
    if (finding.impact) lines.push(`  traffic:  ${finding.impact.impressions} impressions, ${finding.impact.clicks} clicks in 28 days`);
    const source = sourceUrl(finding.rule);
    if (source) lines.push(`  source:   ${source}`);
    lines.push("");
  }
  if (report.insights) {
    const { period, sources, losing, notIndexed } = report.insights;
    lines.push(`Search data: ${sources.join(", ")}, ${period.from} to ${period.to}`);
    for (const { path, before, now } of losing) lines.push(`  losing clicks: ${path}, ${before.clicks} -> ${now.clicks}`);
    for (const { url, state } of notIndexed) lines.push(`  not indexed: ${url}, ${state}`);
    lines.push("");
  }
  if (report.notChecked.length > 0) {
    lines.push("Not checked:");
    for (const item of report.notChecked.slice(0, SHOWN_SKIPPED)) {
      lines.push(`  [${item.layer}] ${item.target}: ${item.reason}`);
    }
    const more = report.notChecked.length - SHOWN_SKIPPED;
    if (more > 0) lines.push(`  +${more} more, see --json`);
    lines.push("");
  }
  const notes = count(report, "info");
  lines.push(`Checked ${report.checked.join(", ") || "nothing"}. ${count(report, "error")} error(s), ${count(report, "warning")} warning(s)${notes > 0 && !showInfo ? `, ${notes} note(s), see --info` : ""}.`);
  return lines.map(printable).join("\n");
}
