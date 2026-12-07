import { maxRisk } from "../automerge.ts";
import { run } from "../exec.ts";
import { defaultBase, type Repo } from "../paths.ts";
import { loadConfig, withoutChecksOf } from "../config.ts";

export type GitHubGet = (path: string) => unknown;
export type ReadRequired = (root: string, base: string) => string[] | undefined;

// gh fills in {owner} and {repo} from the repo it runs in. Undefined when the call failed or didn't answer with JSON.
const ghGet = (root: string): GitHubGet => (path) => {
  const r = run(["gh", "api", path], { cwd: root });
  try {
    return r.code === 0 ? JSON.parse(r.stdout) : undefined;
  } catch {
    return undefined;
  }
};

const PAGE = 100;

/** The checks GitHub requires on a branch, from its rulesets and its branch protection, or undefined when either can't be read. */
export function requiredChecks(root: string, base: string, get: GitHubGet = ghGet(root)): string[] | undefined {
  const branch = encodeURIComponent(base);
  const fromRules = rulesetChecks(get(`repos/{owner}/{repo}/rules/branches/${branch}?per_page=${PAGE}`));
  if (!fromRules) return undefined;
  // The branch names its protection's checks even to someone who can't read its /protection.
  const fromProtection = protectionChecks(get(`repos/{owner}/{repo}/branches/${branch}`));
  return fromProtection && [...new Set([...fromRules, ...fromProtection])];
}

const contextsOf = (checks: unknown): string[] | undefined => {
  if (!Array.isArray(checks)) return undefined;
  const names = checks.map((c) => (c as { context?: unknown } | null)?.context);
  return names.every((n): n is string => typeof n === "string" && n !== "") ? names : undefined;
};

type Rule = { type?: string; parameters?: { required_status_checks?: unknown } };

function rulesetChecks(rules: unknown): string[] | undefined {
  // A full page may be missing a rule.
  if (!Array.isArray(rules) || rules.length >= PAGE) return undefined;
  const lists = (rules as Rule[]).filter((r) => r?.type === "required_status_checks").map((r) => contextsOf(r.parameters?.required_status_checks));
  return lists.every((l) => l !== undefined) ? lists.flat() : undefined;
}

type Branch = { protected?: unknown; protection?: { enabled?: unknown; required_status_checks?: { checks?: unknown } } };

function protectionChecks(branch: unknown): string[] | undefined {
  const { protected: covered, protection } = (branch ?? {}) as Branch;
  if (covered === false || protection?.enabled === false) return [];
  return contextsOf(protection?.required_status_checks?.checks);
}

/** Says when Foreman can't merge anything though autonomy.merging.maxRisk lets it. */
export function mergingWarnings(repo: Repo, read: ReadRequired = requiredChecks): string[] {
  const risk = maxRisk(repo);
  if (risk === "none") return [];
  const base = defaultBase(repo);
  const required = read(repo.root, base);
  if (!required) return [`Foreman couldn't read the required checks on ${base} from GitHub, so it merges nothing until it can, though autonomy.merging.maxRisk is "${risk}". Every PR waits for you. Check that gh auth status works in this repo`];
  if (!required.length && !withoutChecksOf(loadConfig(repo))) return [`${base} has no required checks on GitHub, so Foreman merges nothing, though autonomy.merging.maxRisk is "${risk}". Every PR waits for you. To let Foreman merge, require a status check on ${base} in the repo's rulesets or branch protection on GitHub, or set autonomy.merging.withoutChecks to true in .foreman/config.json`];
  return [];
}
