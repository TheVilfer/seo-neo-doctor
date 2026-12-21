import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { CONFIG_FILES } from "./config.ts";
import { detectFramework } from "./sources/project.ts";

const COMMAND = "seo-neo-doctor check --staged";
const MARKER = "<!-- seo-neo-doctor -->";

const LOCKS: [string, string][] = [["pnpm-lock.yaml", "pnpm exec"], ["yarn.lock", "yarn"], ["bun.lock", "bunx"], ["bun.lockb", "bunx"]];

/** Creates only what is missing and never rewrites a file of the project. */
export function init(cwd: string, options: { siteUrl?: string; agents?: boolean }): string[] {
  const done: string[] = [`Framework: ${detectFramework(cwd)}`];
  const runner = LOCKS.find(([lock]) => existsSync(join(cwd, lock)))?.[1] ?? "npx";
  const run = `${runner} ${COMMAND}`;

  const existing = CONFIG_FILES.find((file) => existsSync(join(cwd, file)));
  if (existing) done.push(`Kept ${existing}`);
  else {
    const site = options.siteUrl ? `  siteUrl: ${JSON.stringify(new URL(options.siteUrl).origin)},\n` : '  // siteUrl: "https://example.com",\n';
    writeFileSync(join(cwd, CONFIG_FILES[1]!), `/** @type {import("seo-neo-doctor").Config} */\nexport default {\n${site}  rules: {},\n  ignore: [],\n};\n`);
    done.push(`Created ${CONFIG_FILES[1]}`);
  }

  const husky = join(cwd, ".husky/pre-commit");
  const lefthook = ["lefthook.yml", "lefthook.yaml", ".lefthook.yml"].find((file) => existsSync(join(cwd, file)));
  if (lefthook) {
    done.push(
      readFileSync(join(cwd, lefthook), "utf8").includes("seo-neo-doctor")
        ? `Kept the hook in ${lefthook}`
        : `Add this job to pre-commit in ${lefthook}:\n    - name: seo-neo-doctor\n      run: ${run}`
    );
  } else if (existsSync(husky)) {
    if (readFileSync(husky, "utf8").includes("seo-neo-doctor")) done.push("Kept the hook in .husky/pre-commit");
    else {
      appendFileSync(husky, `\n${run}\n`);
      done.push("Added the check to .husky/pre-commit");
    }
  } else done.push(`Run this command in your pre-commit hook:\n    ${run}`);

  if (options.agents) {
    const file = ["AGENTS.md", "CLAUDE.md"].find((name) => existsSync(join(cwd, name))) ?? "AGENTS.md";
    const path = join(cwd, file);
    if (existsSync(path) && readFileSync(path, "utf8").includes(MARKER)) done.push(`Kept the section in ${file}`);
    else {
      appendFileSync(path, `\n${MARKER}\n## SEO checks\n\nAfter changing pages, metadata, robots.txt, the sitemap or JSON-LD, build the site and run \`${runner} seo-neo-doctor check\`. Fix every error at the reported file. Run \`${runner} seo-neo-doctor explain <rule>\` for the reason and the source. Do not turn a rule off without asking.\n`);
      done.push(`Added a section to ${file}`);
    }
  }
  return done;
}
