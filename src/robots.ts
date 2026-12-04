/**
 * robots.txt, read the standard way (RFC 9309): the group for this tool's own
 * token if the site names it, else the "*" group; the longest matching rule
 * wins, and Allow wins a tie. Pure, so the tests pin it.
 */
import { ROBOTS_TOKEN } from "./http.ts";

type Rule = { allow: boolean; pattern: string };
export type RobotsRules = { groups: { agents: string[]; rules: Rule[] }[] };

export const ALLOW_ALL: RobotsRules = { groups: [] };
export const DISALLOW_ALL: RobotsRules = { groups: [{ agents: ["*"], rules: [{ allow: false, pattern: "/" }] }] };

export function parseRobots(txt: string): RobotsRules {
  const groups: RobotsRules["groups"] = [];
  let current: { agents: string[]; rules: Rule[] } | null = null;
  let lastWasAgent = false;
  for (const rawLine of txt.split(/\r?\n|\r/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const value = m[2].trim();
    if (key === "user-agent") {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.split("/")[0].trim().toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!current) continue;
    if (key === "allow" || key === "disallow") {
      if (!value) continue; // an empty Disallow allows everything
      current.rules.push({ allow: key === "allow", pattern: value });
    }
  }
  return { groups };
}

function patternMatches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith("$");
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const re = new RegExp("^" + body.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + (anchored ? "$" : ""));
  return re.test(path);
}

/** May `token` fetch `path` (path plus query, starting with "/")? */
export function robotsAllows(rules: RobotsRules, path: string, token = ROBOTS_TOKEN): boolean {
  const mine = rules.groups.filter((g) => g.agents.includes(token.toLowerCase()));
  const chosen = mine.length ? mine : rules.groups.filter((g) => g.agents.includes("*"));
  let best: Rule | null = null;
  for (const rule of chosen.flatMap((g) => g.rules)) {
    if (!patternMatches(rule.pattern, path)) continue;
    if (!best || rule.pattern.length > best.pattern.length || (rule.pattern.length === best.pattern.length && rule.allow)) best = rule;
  }
  return best ? best.allow : true;
}
