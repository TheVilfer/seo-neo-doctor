import type { Page } from "../model.ts";
import { evidence, GOOGLE, locatePage, type RawFinding, type Rule } from "./context.ts";
import { ancestors, isProperty, isType } from "./vocab.ts";

export const jsonLd: Rule = {
  id: "jsonld/valid",
  title: "JSON-LD cannot be read as schema.org data",
  engines: ["google", "bing", "yandex"],
  evidence: [
    {
      url: "https://developers.google.com/search/docs/appearance/structured-data/sd-policies",
      quote: "In order to be eligible for rich results, mark up your site's pages using one of three supported formats: JSON-LD (recommended) Microdata RDFa",
      checkedAt: "2026-12-22",
    },
    {
      url: "https://www.w3.org/TR/json-ld11/",
      quote: "A JSON-LD document is always a valid JSON document",
      checkedAt: "2026-12-22",
    },
  ],
  site(site, source) {
    const findings: RawFinding[] = [];
    for (const page of site.pages.values()) {
      if (page.status !== 200) continue;
      const location = locatePage(source, page);
      for (const { raw } of page.html.jsonLd) {
        for (const problem of inspect(raw)) {
          findings.push({ ...problem, location, pages: [page.path] });
        }
      }
    }
    return findings;
  },
};

type Problem = Pick<RawFinding, "severity" | "message" | "actual" | "expected" | "fix">;

function inspect(raw: string): Problem[] {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    return [
      {
        severity: "error",
        message: "JSON-LD is not valid JSON",
        actual: `${(error as Error).message}; starts with ${raw.trim().slice(0, 60)}`,
        expected: "valid JSON",
        fix: "Build the object in code and print it with JSON.stringify.",
      },
    ];
  }
  return [data].flat().flatMap((item): Problem[] => {
    if (typeof item !== "object" || item === null) {
      return [{ severity: "error", message: "JSON-LD is not an object", actual: String(item), expected: "an object with @context and @type", fix: "Output a schema.org object." }];
    }
    const node = item as Record<string, unknown>;
    const problems: Problem[] = [];
    if (!/schema\.org/.test(JSON.stringify(node["@context"] ?? ""))) {
      problems.push({
        severity: "error",
        message: "JSON-LD has no schema.org @context",
        actual: JSON.stringify(node["@context"]) ?? "none",
        expected: '"https://schema.org"',
        fix: 'Add "@context": "https://schema.org" to the top-level object.',
      });
    }
    const graph = node["@graph"];
    for (const entity of Array.isArray(graph) ? graph : [node]) {
      if (!(entity as Record<string, unknown> | null)?.["@type"]) {
        problems.push({
          severity: "error",
          message: "A JSON-LD entity has no @type",
          actual: JSON.stringify(entity).slice(0, 80),
          expected: "a schema.org type",
          fix: "Add @type to the entity.",
        });
      }
    }
    return problems;
  });
}

type Node = Record<string, unknown>;

/** Every typed object of the page, nested ones included. */
function entities(page: Page): { node: Node; types: string[]; parent?: Node; schemaOnly: boolean }[] {
  const found: { node: Node; types: string[]; parent?: Node; schemaOnly: boolean }[] = [];
  const visit = (value: unknown, parent: Node | undefined, schemaOnly: boolean): void => {
    if (Array.isArray(value)) return value.forEach((item) => visit(item, parent, schemaOnly));
    if (typeof value !== "object" || value === null) return;
    const node = value as Node;
    const context = node["@context"];
    const only = context === undefined ? schemaOnly : typeof context === "string" && /^https?:\/\/schema\.org\/?$/.test(context);
    const types = [node["@type"] ?? []].flat().filter((type) => typeof type === "string").map((type) => type.replace(/^(?:https?:\/\/schema\.org\/|schema:)/, ""));
    if (types.length > 0) found.push({ node, types, parent, schemaOnly: only });
    for (const [key, item] of Object.entries(node)) if (key !== "@context") visit(item, node, only);
  };
  for (const { raw } of page.html.jsonLd) {
    try {
      visit(JSON.parse(raw), undefined, false);
    } catch {
      // jsonld/valid reports the syntax error.
    }
  }
  return found;
}

const perEntity = (inspect: (entity: ReturnType<typeof entities>[number], page: Page, all: ReturnType<typeof entities>) => Problem[]): NonNullable<Rule["site"]> =>
  (site, source) =>
    [...site.pages.values()].filter((page) => page.status === 200).flatMap((page) => {
      const all = entities(page);
      return all.flatMap((entity) => inspect(entity, page, all)).map((problem) => ({ ...problem, location: locatePage(source, page), pages: [page.path] }));
    });

export const jsonLdVocabulary: Rule = {
  id: "jsonld/vocabulary",
  title: "JSON-LD uses a type or property that schema.org does not have",
  engines: ["google", "bing", "yandex"],
  evidence: [evidence("https://schema.org/docs/schemas.html", "a set of 'types', each associated with a set of properties")],
  site: perEntity(({ node, types, schemaOnly }) => {
    if (!schemaOnly) return [];
    const badTypes = types.filter((type) => !isType(type) && !/^[a-z]+:/.test(type));
    // Google documents "query-input" and "startOffset-input" outside the vocabulary.
    const badProperties = Object.keys(node).filter((key) => !key.startsWith("@") && !key.includes(":") && !/-(?:input|output)$/.test(key) && !isProperty(key));
    return [
      ...badTypes.map((type): Problem => ({ severity: "error", message: `schema.org has no type "${type}"`, actual: type, fix: "Use a type from https://schema.org/docs/full.html." })),
      ...badProperties.map((key): Problem => ({ severity: "warning", message: `schema.org has no property "${key}"`, actual: `${key} in ${types.join(", ")}`, fix: "Correct the spelling or remove the property." })),
    ];
  }),
};

interface Requirement { type: string; doc: string; all?: string[]; any?: string[] }

/** "Required properties" of Google's feature guides. */
const REQUIRED: Requirement[] = [
  { type: "BreadcrumbList", doc: "breadcrumb", all: ["itemListElement"] },
  { type: "Product", doc: "product-snippet", all: ["name"], any: ["review", "aggregateRating", "offers", "hasVariant"] },
  { type: "Event", doc: "event", all: ["name", "startDate", "location"] },
  { type: "JobPosting", doc: "job-posting", all: ["datePosted", "description", "hiringOrganization", "title"], any: ["jobLocation", "applicantLocationRequirements"] },
  { type: "LocalBusiness", doc: "local-business", all: ["name", "address"] },
  { type: "Recipe", doc: "recipe", all: ["name", "image"] },
  { type: "VideoObject", doc: "video", all: ["name", "thumbnailUrl", "uploadDate"] },
  { type: "SoftwareApplication", doc: "software-app", all: ["name", "offers"], any: ["aggregateRating", "review"] },
  { type: "Dataset", doc: "dataset", all: ["name", "description"] },
  { type: "ProfilePage", doc: "profile-page", all: ["mainEntity"] },
  { type: "QAPage", doc: "qapage", all: ["mainEntity"] },
];

const has = (node: Node, key: string): boolean => {
  const value = node[key];
  return value !== undefined && value !== null && value !== "" && !(Array.isArray(value) && value.length === 0);
};

export const jsonLdRequired: Rule = {
  id: "jsonld/required",
  title: "JSON-LD lacks properties that Google requires for a rich result",
  engines: ["google"],
  evidence: [
    evidence(`${GOOGLE}/appearance/structured-data/intro-structured-data`, "You must include all the required properties for an object to be eligible for appearance in Google Search with enhanced display."),
    evidence(`${GOOGLE}/appearance/structured-data/product-snippet`, "You must include one of the following properties: review aggregateRating offers"),
  ],
  site: perEntity(({ node, types, parent }, _page, all) => {
    // Nested objects and references only name an entity described elsewhere.
    const id = node["@id"];
    const described = parent && !parent["@graph"];
    const richer = id !== undefined && all.some((other) => other.node !== node && other.node["@id"] === id && Object.keys(other.node).length > Object.keys(node).length);
    const lineage = new Set(types.flatMap(ancestors));
    const problems: Problem[] = [];
    if (!described && !richer) {
      for (const { type, doc, all: every = [], any = [] } of REQUIRED) {
        if (!lineage.has(type)) continue;
        const missing = every.filter((key) => !has(node, key));
        if (any.length > 0 && !any.some((key) => has(node, key))) missing.push(any.join(" or "));
        if (missing.length > 0) problems.push(requirement(types.join(", "), missing, doc));
      }
    }
    if (types.includes("BreadcrumbList")) problems.push(...breadcrumb(node));
    if (types.includes("Offer") && parent && !["price", "priceSpecification"].some((key) => has(node, key)) && [parent["@type"]].flat().includes("Product")) {
      problems.push(requirement("Offer", ["price"], "product-snippet"));
    }
    return problems;
  }),
};

const requirement = (type: string, missing: string[], doc: string): Problem => ({
  severity: "warning", message: `${type} is not eligible for a rich result: no ${missing.join(", ")}`, actual: `missing ${missing.join(", ")}`,
  fix: `Add the properties if they are true for the page and visible on it. Guide: ${GOOGLE}/appearance/structured-data/${doc}`,
});

function breadcrumb(node: Node): Problem[] {
  const items = [node.itemListElement ?? []].flat() as Node[];
  const bad = items.findIndex((item, index) => {
    const target = item.item as Node | string | undefined;
    const named = has(item, "name") || (typeof target === "object" && target !== null && has(target, "name"));
    // The last item may omit the address: Google then uses the page itself.
    return !named || !has(item, "position") || (index < items.length - 1 && !target);
  });
  return bad === -1 ? [] : [requirement("BreadcrumbList", [`name, position or item in element ${bad + 1}`], "breadcrumb")];
}

const VISIBLE: Record<string, string> = { Question: "name", Product: "name", Recipe: "name", Event: "name", JobPosting: "title" };
const words = (text: string): string => text.replace(/<[^>]*>/g, " ").replace(/&(?:nbsp|#160);/g, " ").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export const jsonLdVisible: Rule = {
  id: "jsonld/visible",
  title: "JSON-LD describes content that the page does not show",
  engines: ["google", "yandex"],
  evidence: [evidence(`${GOOGLE}/appearance/structured-data/sd-policies`, "Don't mark up content that is not visible to readers of the page.")],
  site(site, source) {
    const run = perEntity(({ node, types, parent }, page) => {
      const type = types.find((name) => VISIBLE[name]);
      const value = type && node[VISIBLE[type]!];
      if (!type || typeof value !== "string" || (parent && type !== "Question" && !parent["@graph"])) return [];
      if (textOf(page).includes(words(value))) return [];
      return [{
        severity: "warning", message: `The ${type} from JSON-LD is not in the text of the page`, actual: value.slice(0, 100), expected: "the same text in the HTML",
        fix: "Show the content on the page, render it on the server, or remove it from JSON-LD.",
      }];
    });
    const cache = new Map<Page, string>();
    const textOf = (page: Page) => {
      if (!cache.has(page)) cache.set(page, ` ${words(page.html.text)} `);
      return cache.get(page)!;
    };
    return run(site, source);
  },
};
