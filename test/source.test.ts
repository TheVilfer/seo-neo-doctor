import assert from "node:assert/strict";
import { test } from "node:test";

import { checkSource } from "../src/rules/index.ts";
import { readNextSource } from "../src/sources/next-source.ts";

const LAYOUT = `export const metadata = { alternates: { canonical: "/" } };`;

function run(files: Record<string, string>) {
  const map = new Map(Object.entries(files));
  const model = readNextSource(new Map([...map].filter(([f]) => /^(app|src\/app|public)\//.test(f))), (f) => map.get(f));
  return checkSource(model).map((f) => `${f.rule} ${f.location?.file}${f.location?.line ? `:${f.location.line}` : ""}`);
}

test("a page without a canonical inherits the one of the layout", () => {
  assert.deepEqual(
    run({ "app/layout.tsx": LAYOUT, "app/page.tsx": "", "app/(site)/about/page.tsx": `export const metadata = { title: "x" };` }),
    ["canonical/inherited app/(site)/about/page.tsx"]
  );
});

test("correct canonicals are not reported", () => {
  const ok = {
    literal: `export const metadata: Metadata = { alternates: { canonical: "/about" } };`,
    computed: "export const metadata = { alternates: { canonical: `${URL}/about` } } satisfies Metadata;",
    reset: `export const metadata = { alternates: { canonical: null } };`,
    languages: `export const metadata = { alternates: { languages: { en: "/en" } } };`,
    fn: `export async function generateMetadata() { if (!x) { return {}; } return { alternates: { canonical } }; }`,
    noindex: `export const metadata = { robots: { index: false } };`,
    reexport: `export { metadata } from "./meta";`,
    spread: `export const metadata = { ...unknown };`,
  };
  for (const [name, code] of Object.entries(ok)) {
    assert.deepEqual(run({ "app/layout.tsx": LAYOUT, "app/about/page.tsx": code }), [], name);
  }
});

test('"./" is resolved per page and may be shared', () => {
  assert.deepEqual(
    run({ "app/layout.tsx": `export const metadata = { alternates: { canonical: "./" } };`, "app/about/page.tsx": "" }),
    []
  );
});

test("an imported helper is opened to see what it sets", () => {
  const files = (helper: string) => ({
    "tsconfig.json": `{ /* c */ "compilerOptions": { "paths": { "@/*": ["./*"], }, } }`,
    "lib/social.ts": helper,
    "app/layout.tsx": LAYOUT,
    "app/about/page.tsx": `import { social } from "@/lib/social";\nexport const metadata = { title: "x", ...social({}) };`,
  });
  assert.equal(run(files("export const social = () => ({ openGraph: {} });")).length, 1);
  assert.equal(run(files("export const social = () => ({ alternates: { canonical: u } });")).length, 0);
});

test("noindex in the root layout, only when it is literal", () => {
  assert.deepEqual(run({ "app/layout.tsx": `export const metadata = {\n  robots: {\n    index: false } };` }), ["indexing/noindex app/layout.tsx:3"]);
  assert.deepEqual(run({ "app/layout.tsx": `export const metadata = { robots: { index: isProd } };` }), []);
  assert.deepEqual(run({ "app/layout.tsx": "", "app/draft/page.tsx": `export const metadata = { robots: "noindex" };` }), []);
});

test("public/robots.txt", () => {
  assert.equal(run({ "public/robots.txt": "User-agent: *\nDisallow: /" }).length, 1);
  assert.deepEqual(run({ "public/robots.txt": "User-agent: GPTBot\nDisallow: /" }), []);
});
