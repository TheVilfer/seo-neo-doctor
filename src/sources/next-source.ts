import { parseSync } from "oxc-parser";

import type { Files } from "./files.ts";
import { createResolver, type ReadFile } from "./resolve.ts";

type Node = { type: string; start: number; end: number; [key: string]: unknown };

/**
 * What the code says about one metadata field.
 * "unknown" means the value is computed: a later layer has to check it.
 */
export type Field =
  | { state: "absent" }
  | { state: "unknown"; line?: number }
  | { state: "set"; line: number; value?: string };

export interface Segment {
  file: string;
  kind: "page" | "layout";
  route: string;
  canonical: Field;
  /** value "noindex" when the code literally disables indexing. */
  robots: Field;
}

export interface SourceModel {
  segments: Segment[];
  files: Files;
  parseErrors: string[];
}

const ABSENT: Field = { state: "absent" };
const UNKNOWN: Field = { state: "unknown" };

/** `read` opens helper files outside app/ that metadata depends on. */
export function readNextSource(files: Files, read: ReadFile = (file) => files.get(file)): SourceModel {
  const modules = new Modules(read);
  const model: SourceModel = { segments: [], files, parseErrors: [] };
  for (const [file, code] of files) {
    const match = /^(?:src\/)?app\/(?:(.*)\/)?(page|layout)\.\w+$/.exec(file);
    if (!match) continue;
    const dirs = match[1]?.split("/") ?? [];
    // Slots, intercepted and private folders do not own a URL.
    if (dirs.some((dir) => /^(?:@|_|\(\.)/.test(dir))) continue;
    const route = `/${dirs.filter((dir) => !/^\(.*\)$/.test(dir)).join("/")}`;
    const fields = readMetadata(file, code, modules);
    if (!fields) model.parseErrors.push(file);
    model.segments.push({
      file,
      kind: match[2] as Segment["kind"],
      route,
      canonical: fields?.canonical ?? UNKNOWN,
      robots: fields?.robots ?? UNKNOWN,
    });
  }
  return model;
}

/** Layouts that wrap the page, nearest first. */
export function layoutsOf(model: SourceModel, page: Segment): Segment[] {
  const dir = (file: string) => file.slice(0, file.lastIndexOf("/") + 1);
  return model.segments
    .filter((s) => s.kind === "layout" && dir(page.file).startsWith(dir(s.file)))
    .toSorted((a, b) => b.file.length - a.file.length);
}

/** Next.js replaces `alternates` and `robots` as a whole, nearest segment wins. */
export function resolveField(
  model: SourceModel,
  page: Segment,
  field: "canonical" | "robots"
): { field: Field; from: Segment } {
  for (const segment of [page, ...layoutsOf(model, page)]) {
    if (segment[field].state !== "absent") return { field: segment[field], from: segment };
  }
  return { field: ABSENT, from: page };
}

type Fields = { canonical: Field; robots: Field };

function readMetadata(file: string, code: string, modules: Modules): Fields | undefined {
  // Most components have no metadata: skip the parser for them.
  if (!/\b(?:metadata|generateMetadata)\b/.test(code)) {
    return { canonical: ABSENT, robots: ABSENT };
  }
  const module = modules.parse(file, code);
  if (!module) return undefined;
  const { exported } = module;

  const target = exported.get("metadata") ?? exported.get("generateMetadata");
  if (!target) return { canonical: ABSENT, robots: ABSENT };
  if (target === "external") return { canonical: UNKNOWN, robots: UNKNOWN };

  const reader = new Reader(module, modules);
  const objects = reader.objects(target);
  if (!objects) return { canonical: UNKNOWN, robots: UNKNOWN };
  // `return {}` is the usual "not found" branch and says nothing about the page.
  const useful = objects.filter((o) => (o.properties as Node[]).length > 0);
  return {
    canonical: merge(useful.map((object) => reader.canonical(object))),
    robots: merge(useful.map((object) => reader.robots(object))),
  };
}

function merge(fields: Field[]): Field {
  const set = fields.filter((field) => field.state === "set");
  if (fields.length === 0) return ABSENT;
  if (set.length === fields.length) {
    const same = set.every((field) => field.value === set[0]!.value);
    return same ? set[0]! : { state: "unknown", line: set[0]!.line };
  }
  return fields.every((field) => field.state === "absent") ? ABSENT : UNKNOWN;
}

interface Module {
  file: string;
  code: string;
  scope: Map<string, Node>;
  exported: Map<string, Node | "external">;
  imports: Map<string, { name: string; from: string }>;
}

class Modules {
  #read: ReadFile;
  #resolve: ReturnType<typeof createResolver>;
  #cache = new Map<string, Module | undefined>();

  constructor(read: ReadFile) {
    this.#read = read;
    this.#resolve = createResolver(read);
  }

  import(from: string, specifier: string): Module | undefined {
    const file = this.#resolve(from, specifier);
    if (!file) return undefined;
    if (!this.#cache.has(file)) this.#cache.set(file, this.parse(file, this.#read(file)!));
    return this.#cache.get(file);
  }

  parse(file: string, code: string): Module | undefined {
    const { program, errors } = parseSync(file, code);
    if (errors.some((error) => error.severity === "Error")) return undefined;
    const module: Module = { file, code, scope: new Map(), exported: new Map(), imports: new Map() };
    const declare = (declaration: Node, isExported: boolean) => {
      const add = (name: string, node: Node) => {
        module.scope.set(name, node);
        if (isExported) module.exported.set(name, node);
      };
      if (declaration.type === "FunctionDeclaration" && declaration.id) {
        add((declaration.id as Node).name as string, declaration);
      }
      if (declaration.type === "VariableDeclaration" && declaration.kind === "const") {
        for (const item of declaration.declarations as Node[]) {
          const id = item.id as Node;
          if (id.type === "Identifier" && item.init) add(id.name as string, item.init as Node);
        }
      }
    };
    const body = program.body as unknown as Node[];
    for (const node of body) {
      if (node.type === "ExportNamedDeclaration" && node.declaration) declare(node.declaration as Node, true);
      else declare(node, false);
      if (node.type === "ImportDeclaration") {
        for (const item of node.specifiers as Node[]) {
          if (item.type !== "ImportSpecifier") continue;
          module.imports.set((item.local as Node).name as string, {
            name: (item.imported as Node).name as string,
            from: (node.source as Node).value as string,
          });
        }
      }
    }
    for (const node of body) {
      if (node.type !== "ExportNamedDeclaration") continue;
      for (const item of node.specifiers as Node[]) {
        const local = (item.local as Node).name as string;
        const name = (item.exported as Node).name as string;
        module.exported.set(name, (!node.source && module.scope.get(local)) || "external");
      }
    }
    return module;
  }
}

class Reader {
  #module: Module;
  #modules: Modules;
  #depth: number;

  constructor(module: Module, modules: Modules, depth = 0) {
    this.#module = module;
    this.#modules = modules;
    this.#depth = depth;
  }

  /** Object literals the export can evaluate to, or undefined if not certain. */
  objects(node: Node): Node[] | undefined {
    const value = this.#unwrap(node);
    if (value.type === "ObjectExpression") return [value];
    if (!/Function/.test(value.type)) return undefined;
    const fn = value.body as Node;
    if (fn.type !== "BlockStatement") return this.objects(fn);
    const result: Node[] = [];
    for (const returned of returns(fn)) {
      const object = returned && this.#unwrap(returned);
      if (object?.type !== "ObjectExpression") return undefined;
      result.push(object);
    }
    return result;
  }

  canonical(metadata: Node): Field {
    const alternates = this.#property(metadata, "alternates");
    if (alternates === "unknown") return UNKNOWN;
    if (!alternates) return ABSENT;
    const line = this.#line(alternates.start);
    const value = this.#unwrap(alternates.value as Node);
    if (value.type !== "ObjectExpression") return { state: "unknown", line };
    const canonical = this.#property(value, "canonical");
    if (canonical === "unknown") return { state: "unknown", line };
    // `alternates` without `canonical` still removes the inherited one.
    if (!canonical) return { state: "set", line, value: "" };
    return {
      state: "set",
      line: this.#line(canonical.start),
      value: this.#text(canonical.value as Node),
    };
  }

  robots(metadata: Node): Field {
    const robots = this.#property(metadata, "robots");
    if (robots === "unknown") return UNKNOWN;
    if (!robots) return ABSENT;
    const line = this.#line(robots.start);
    const value = this.#unwrap(robots.value as Node);
    const text = this.#text(value);
    if (text !== undefined) {
      return { state: "set", line, value: /\b(?:noindex|none)\b/i.test(text) ? "noindex" : "index" };
    }
    if (value.type !== "ObjectExpression") return { state: "unknown", line };
    const index = this.#property(value, "index");
    if (index === "unknown") return { state: "unknown", line };
    if (!index) return { state: "set", line, value: "index" };
    const flag = this.#unwrap(index.value as Node);
    if (flag.type !== "Literal") return { state: "unknown", line };
    return {
      state: "set",
      line: this.#line(index.start),
      value: flag.value === false ? "noindex" : "index",
    };
  }

  #property(object: Node, name: string): Node | "unknown" | undefined {
    let found: Node | "unknown" | undefined;
    for (const item of object.properties as Node[]) {
      if (item.type === "SpreadElement") {
        // A spread may define or override the key.
        const spread = this.#unwrap(item.argument as Node);
        const inner = spread.type === "ObjectExpression"
          ? this.#property(spread, name)
          : this.#callNeverReturns(spread, name) ? undefined : "unknown";
        if (inner) found = inner;
        continue;
      }
      const key = item.key as Node;
      if (item.computed) found = "unknown";
      else if ((key.name ?? key.value) === name) found = item;
    }
    return found;
  }

  /** True when `helper()` surely returns objects without the key. */
  #callNeverReturns(node: Node, name: string): boolean {
    const callee = node.type === "CallExpression" ? (node.callee as Node) : undefined;
    if (callee?.type !== "Identifier" || this.#depth > 5) return false;
    const local = this.#module.scope.get(callee.name as string);
    const imported = this.#module.imports.get(callee.name as string);
    const module = local ? this.#module : imported && this.#modules.import(this.#module.file, imported.from);
    const target = local ?? (imported && module?.exported.get(imported.name));
    if (!module || !target || target === "external") return false;
    const reader = new Reader(module, this.#modules, this.#depth + 1);
    const objects = reader.objects(target);
    return objects !== undefined && objects.length > 0 && objects.every((o) => !reader.#property(o, name));
  }

  #text(node: Node): string | undefined {
    const value = this.#unwrap(node);
    if (value.type === "Literal") {
      if (value.value === null) return "";
      return typeof value.value === "string" ? value.value : undefined;
    }
    if (value.type === "TemplateLiteral" && (value.expressions as Node[]).length === 0) {
      return ((value.quasis as Node[])[0]!.value as { cooked: string }).cooked;
    }
    const args = value.arguments as Node[] | undefined;
    if (value.type === "NewExpression" && (value.callee as Node).name === "URL" && args?.length === 1) {
      return this.#text(args[0]!);
    }
    return undefined;
  }

  #unwrap(node: Node, depth = 0): Node {
    if (depth > 20) return node;
    if (/^(?:TSAsExpression|TSSatisfiesExpression|TSNonNullExpression|ParenthesizedExpression)$/.test(node.type)) {
      return this.#unwrap(node.expression as Node, depth + 1);
    }
    const value = node.type === "Identifier" && this.#module.scope.get(node.name as string);
    return value ? this.#unwrap(value, depth + 1) : node;
  }

  #line(offset: number): number {
    let line = 1;
    for (let i = this.#module.code.indexOf("\n"); i !== -1 && i < offset; i = this.#module.code.indexOf("\n", i + 1)) line++;
    return line;
  }
}

/** Arguments of `return` in this function, without nested functions. */
function returns(node: Node): (Node | null)[] {
  if (node.type === "ReturnStatement") return [node.argument as Node | null];
  return Object.values(node).flatMap((child) =>
    (Array.isArray(child) ? child : [child]).flatMap((item: unknown) => {
      const next = item as Node | null;
      return next && typeof next === "object" && typeof next.type === "string" && !/Function|Class/.test(next.type)
        ? returns(next)
        : [];
    })
  );
}
