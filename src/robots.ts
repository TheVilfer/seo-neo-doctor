interface Rule {
  allow: boolean;
  pattern: string;
}

interface Group {
  agents: string[];
  rules: Rule[];
}

export interface Robots {
  groups: Group[];
  sitemaps: string[];
}

export function parseRobots(text: string): Robots {
  const groups: Group[] = [];
  const sitemaps: string[] = [];
  let group: Group | undefined;
  let readingAgents = false;

  for (const line of text.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/)) {
    const match = /^\s*([\w-]+)\s*:\s*(.*?)\s*$/.exec(line.replace(/#.*$/, ""));
    if (!match) continue;
    const key = match[1]!.toLowerCase();
    const value = match[2]!;
    if (key === "user-agent") {
      if (!group || !readingAgents) {
        group = { agents: [], rules: [] };
        groups.push(group);
      }
      group.agents.push(value.toLowerCase());
      readingAgents = true;
    } else if (key === "allow" || key === "disallow") {
      readingAgents = false;
      // An empty Disallow allows everything, so it adds no rule.
      if (group && value) {
        group.rules.push({ allow: key === "allow", pattern: value });
      }
    } else if (key === "sitemap") {
      sitemaps.push(value);
    }
    // Other records (Clean-param, Content-Signal) do not end a group: RFC 9309 2.2.4.
  }
  return { groups, sitemaps };
}

export interface Verdict {
  allowed: boolean;
  /** The group that applied, "*" or a crawler token. */
  agent?: string;
  pattern?: string;
}

/** `tokens` lists the crawler's names, most specific first. */
export function checkRobots(
  robots: Robots,
  tokens: readonly string[],
  path: string
): Verdict {
  for (const token of [...tokens.map((t) => t.toLowerCase()), "*"]) {
    const rules = robots.groups
      .filter((group) => group.agents.includes(token))
      .map((group) => group.rules);
    if (rules.length === 0) continue;
    let best: Rule | undefined;
    for (const rule of rules.flat()) {
      if (!matches(rule.pattern, path)) continue;
      const longer = !best || rule.pattern.length > best.pattern.length;
      const tie = best?.pattern.length === rule.pattern.length && rule.allow;
      if (longer || tie) best = rule;
    }
    return { allowed: best?.allow ?? true, agent: token, pattern: best?.pattern };
  }
  return { allowed: true };
}

/** Linear search instead of a RegExp: a hostile robots.txt cannot cause backtracking. */
function matches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith("$");
  const parts = (anchored ? pattern.slice(0, -1) : pattern).split("*");
  const first = parts.shift()!;
  if (!path.startsWith(first)) return false;
  if (parts.length === 0) return !anchored || path.length === first.length;
  const last = anchored ? parts.pop()! : "";
  let position = first.length;
  for (const part of parts) {
    const found = path.indexOf(part, position);
    if (found === -1) return false;
    position = found + part.length;
  }
  return path.length - last.length >= position && path.endsWith(last);
}
