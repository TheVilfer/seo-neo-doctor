import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { ReadFile } from "./resolve.ts";

/** Project-relative POSIX path -> file text. */
export type Files = Map<string, string>;

const ROOTS = ["app", "src/app", "pages", "src/pages"];
const SINGLE = ["public/robots.txt"];
const RELEVANT =
  /^(?:(?:src\/)?app\/(?:.+\/)?(?:page|layout)\.(?:tsx|ts|jsx|js)|(?:src\/)?pages\/.+\.(?:tsx|ts|jsx|js|astro|mdx?|html)|public\/robots\.txt)$/;

export const isRelevant = (file: string): boolean => RELEVANT.test(file);

export function readWorktree(cwd: string): Files {
  const files: Files = new Map();
  const add = (file: string) => {
    if (isRelevant(file)) files.set(file, readFileSync(join(cwd, file), "utf8"));
  };
  for (const root of ROOTS) {
    if (!existsSync(join(cwd, root))) continue;
    for (const entry of readdirSync(join(cwd, root), { recursive: true })) {
      add(`${root}/${String(entry).replaceAll("\\", "/")}`);
    }
  }
  for (const file of SINGLE) if (existsSync(join(cwd, file))) add(file);
  return files;
}

const git = (cwd: string, args: string[], input?: string): Buffer =>
  execFileSync("git", args, {
    cwd,
    input,
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
  });

export const stagedFiles = (cwd: string): Set<string> =>
  new Set(
    git(cwd, ["diff", "--cached", "--name-only", "--relative", "-z"])
      .toString()
      .split("\0")
      .filter(Boolean)
  );

/** Reads what will be committed, not what is in the working tree. */
export function readIndex(cwd: string): Files {
  const entries = git(cwd, ["ls-files", "-s", "-z", "--", ...ROOTS, ...SINGLE])
    .toString()
    .split("\0")
    .flatMap((line) => {
      const match = /^\d+ ([0-9a-f]+) 0\t(.+)$/s.exec(line);
      return match && isRelevant(match[2]!)
        ? [{ sha: match[1]!, file: match[2]! }]
        : [];
    });
  const files: Files = new Map();
  if (entries.length === 0) return files;
  const input = `${entries.map((entry) => entry.sha).join("\n")}\n`;
  const output = git(cwd, ["cat-file", "--batch"], input);
  let offset = 0;
  for (const { file } of entries) {
    const headerEnd = output.indexOf(10, offset);
    const header = output.subarray(offset, headerEnd).toString();
    const size = Number(header.split(" ")[2]);
    if (!Number.isInteger(size)) {
      throw new Error(`git cat-file returned "${header}" for ${file}`);
    }
    files.set(file, output.subarray(headerEnd + 1, headerEnd + 1 + size).toString());
    offset = headerEnd + 1 + size + 1;
  }
  return files;
}

/** Opens any project file, from the index when the commit is being checked. */
export function fileReader(cwd: string, from: "worktree" | "index"): ReadFile {
  const cache = new Map<string, string | undefined>();
  return (file) => {
    if (!cache.has(file)) cache.set(file, attempt(() =>
      from === "index" ? git(cwd, ["show", `:./${file}`]).toString() : readFileSync(join(cwd, file), "utf8")
    ));
    return cache.get(file);
  };
}

function attempt(read: () => string): string | undefined {
  try {
    return read();
  } catch {
    // A missing file is a normal answer while an import path is resolved.
    return undefined;
  }
}
