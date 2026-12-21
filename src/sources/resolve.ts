import { posix } from "node:path";

export type ReadFile = (file: string) => string | undefined;

const SUFFIXES = [".ts", ".tsx", ".js", ".jsx", "/index.ts", "/index.tsx", "/index.js", ""];

/** Resolves relative imports and tsconfig `paths`. Packages are not opened. */
export function createResolver(read: ReadFile): (from: string, specifier: string) => string | undefined {
  let aliases: [string, string[]][] | undefined;
  return (from, specifier) => {
    aliases ??= readAliases(read);
    const bases = specifier.startsWith(".")
      ? [posix.join(posix.dirname(from), specifier)]
      : aliases.flatMap(([prefix, targets]) =>
          specifier.startsWith(prefix) ? targets.map((target) => posix.join(target, specifier.slice(prefix.length))) : []
        );
    for (const base of bases) {
      if (base.startsWith("..")) continue;
      for (const suffix of SUFFIXES) {
        if (suffix === "" && !/\.[jt]sx?$/.test(base)) continue;
        if (read(base + suffix) !== undefined) return base + suffix;
      }
    }
    return undefined;
  };
}

function readAliases(read: ReadFile): [string, string[]][] {
  const text = read("tsconfig.json") ?? read("jsconfig.json");
  if (!text) return [];
  try {
    const { compilerOptions } = JSON.parse(stripComments(text)) as {
      compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> };
    };
    return Object.entries(compilerOptions?.paths ?? {})
      .filter(([key]) => key.endsWith("/*"))
      .map(([key, targets]) => [
        key.slice(0, -1),
        targets.map((target) => posix.join(compilerOptions?.baseUrl ?? ".", target.slice(0, -1))),
      ]);
  } catch {
    // Without aliases the affected fields stay "unknown" and are reported so.
    return [];
  }
}

const stripComments = (text: string): string =>
  text
    .replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, string?: string) => string ?? "")
    .replace(/,(\s*[}\]])/g, "$1");
