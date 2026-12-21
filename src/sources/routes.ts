/** Turns /blog/[slug], /docs/[...path] and /[[...all]] into a RegExp. */
export function routePattern(route: string): RegExp {
  const pattern = route
    .split("/")
    .filter(Boolean)
    .map((part) => {
      if (/^\[\[\.\.\..+\]\]$/.test(part)) return "(?:/.+)?";
      if (/^\[\.\.\..+\]$/.test(part)) return "(?:/.+)";
      return `/${part
        .split(/(\[[^\]]+\])/)
        .map((piece) => (/^\[.+\]$/.test(piece) ? "[^/]+" : piece.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")))
        .join("")}`;
    })
    .join("");
  return new RegExp(`^${pattern || "/"}$`);
}

/** A static route wins over a dynamic one, a single parameter over a rest one. */
export const bySpecificity = (a: string, b: string): number => weight(a) - weight(b);

const weight = (route: string): number =>
  (route.match(/\[\.\.\./g)?.length ?? 0) * 100 + (route.match(/\[/g)?.length ?? 0);
