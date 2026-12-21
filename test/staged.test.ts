import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { checkStaged } from "../src/run.ts";

test("--staged checks the index, not the working tree", () => {
  const cwd = mkdtempSync(join(tmpdir(), "seo-neo-doctor-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd, stdio: "pipe" });
  const write = (file: string, text: string) => {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), text);
  };
  try {
    git("init", "-q");
    write("package.json", `{"dependencies":{"next":"16"}}`);
    write("app/layout.tsx", "export const metadata = {};");
    write("app/старая/page.tsx", "export const metadata = {};");
    git("add", ".");
    git("commit", "-qm", "init", "--no-verify");
    assert.deepEqual(checkStaged(cwd).findings, []);

    // A staged layout breaks a page that is not staged itself.
    write("app/layout.tsx", `export const metadata = { alternates: { canonical: "/" } };`);
    git("add", ".");
    write("app/layout.tsx", "export const metadata = {};");
    assert.deepEqual(checkStaged(cwd).findings.map((f) => f.location?.file), ["app/старая/page.tsx"]);
    git("commit", "-qm", "x", "--no-verify");

    // An old problem does not block an unrelated commit.
    write("README.md", "x");
    write("app/new/page.tsx", `export const metadata = { alternates: { canonical: "/new" } };`);
    git("add", "README.md", "app/new");
    assert.deepEqual(checkStaged(cwd).findings, []);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
