# seo-neo-doctor

SEO checks for the people and AI agents who build websites. It reads your source code, the finished build and the live site, and says which file to fix and why.

- **Before the deploy.** The commit hook reads staged files without a build or network.
- **Three layers.** `diff` shows where production differs from what you built.
- **Every rule has a source.** `explain` prints the quote from Google, Yandex, Bing, OpenAI or a standard, with the date it was checked.
- **No LLM, no telemetry, no account.** The same input gives the same result.

It finds technical obstacles to indexing. It cannot promise positions, traffic or citations in AI answers.

```text
ERROR canonical/inherited [source] app/about/page.tsx
  /about has no canonical and inherits "/" from app/layout.tsx:69
  actual:   /
  expected: /about
  fix:      Add alternates: { canonical: "/about" } to the metadata in app/about/page.tsx.
  source:   https://nextjs.org/docs/app/api-reference/functions/generate-metadata#merging
```

## Start

Needs Node.js 22.18 or later. The package is not on npm yet, so build it from source and use `node <path>/dist/cli.js` in place of `npx seo-neo-doctor`:

```sh
git clone https://github.com/TheVilfer/seo-neo-doctor.git
cd seo-neo-doctor && pnpm install && pnpm build
```

```sh
npx seo-neo-doctor init --site https://example.com --agents
npx seo-neo-doctor check                             # source and build
npx seo-neo-doctor check --url http://localhost:3000 # a running site
npx seo-neo-doctor diff --prod https://example.com   # build against production
```

`init` creates a config, sets up or prints the commit hook, and with `--agents` adds instructions to `AGENTS.md`.

Exit codes: `0` no errors, `1` errors found, `2` the check could not run. Add `--json` for a stable format and `--info` for notes.

## What is supported

| Project | Source | Build |
|---|---|---|
| Next.js App Router | canonical, noindex, `public/robots.txt` | yes |
| Next.js Pages Router | `public/robots.txt` | yes |
| Astro | `public/robots.txt` | yes |
| Other generators | `public/robots.txt` | any folder with HTML, see `--dist` |
| Any site | | `--url` |

Whatever was not checked is listed under "Not checked" and is never counted as passed.

## Rules

| Group | Rules |
|---|---|
| Canonical | `canonical/inherited`, `canonical/target`, `canonical/chain` |
| Indexing | `indexing/noindex`, `indexing/nosnippet`, `http/soft-404` |
| robots.txt | `robots/blocks-search`, `robots/group-override`, `robots/syntax` |
| Sitemap | `sitemap/status`, `sitemap/valid`, `sitemap/missing-page`, `sitemap/declared` |
| Languages | `hreflang/valid`, `hreflang/reciprocal`, `html/lang` |
| JSON-LD | `jsonld/valid`, `jsonld/vocabulary`, `jsonld/required`, `jsonld/visible` |
| Page | `meta/title`, `meta/title-duplicate`, `meta/description`, `meta/description-duplicate`, `content/h1`, `images/alt`, `mobile/viewport`, `render/empty-html` |
| Links | `links/broken`, `links/orphan`, `links/crawlable`, `links/text` |

A missing `llms.txt` and a blocked training crawler such as `GPTBot` are not reported: search engines do not treat them as problems.

## Config

`seo-neo-doctor.config.mjs` (or `.ts`, `.js`):

```js
export default {
  siteUrl: "https://example.com",
  rules: { "images/alt": "off", "meta/description": "error" },
  ignore: ["/admin/*"],
  plugins: [],
};
```

The config and its plugins are code and run with your permissions.

## Search data

```sh
npx seo-neo-doctor connect gsc --key service-account.json --site https://example.com
npx seo-neo-doctor connect bing --site https://example.com < bing-key.txt
npx seo-neo-doctor insights --inspect 20
```

`insights` sorts the findings by impressions and clicks of the last 28 days, lists pages that lose clicks and, with `--inspect`, asks Google which top pages are not indexed.

For Google, add the service account to the Search Console property as a user with restricted access. Access is read-only. Settings are stored in `~/.config/seo-neo-doctor/credentials.json`, outside the repository. In CI use `SEO_NEO_DOCTOR_GSC_KEY_FILE`, `SEO_NEO_DOCTOR_GSC_PROPERTY` and `SEO_NEO_DOCTOR_BING_KEY`. A Bing key opens all sites of its owner, so treat it as a password.

## Plugins

```ts
import { defineConfig, type Plugin } from "seo-neo-doctor";

const plugin: Plugin = {
  name: "company",
  rules: [{
    id: "company/brand-in-title",
    title: "The title has no brand",
    engines: [],
    evidence: [],
    site: (site) =>
      [...site.pages.values()]
        .filter((page) => !page.html.title?.includes("Acme"))
        .map((page) => ({ severity: "warning", message: "The title has no brand", fix: "Add Acme.", pages: [page.path] })),
  }],
  dataSources: [{ name: "Analytics", pages: async ({ from, to }) => new Map() }],
};

export default defineConfig({ plugins: [plugin] });
```

The plugin API can change before 1.0.

## Contributing

`pnpm install`, then `pnpm test`, `pnpm typecheck` and `pnpm build`.

A rule needs an exact quote from an official source, a bad example and a good one in `test/rules.test.ts`. A rule may be an `error` only if the source leaves no doubt. `node scripts/watch-sources.ts` checks that all quotes are still in place; it also runs weekly and opens an issue. Rules change only in a pull request reviewed by a person.

MIT license.
