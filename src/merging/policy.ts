import { aboveRisk, maxRisk as maxRiskInForce, protectedHits, type Change, type Risk } from "../automerge.ts";
import { loadConfig, mergeLimits, mergingMeaning, protectedGlobs, type MaxRisk, type MergeLimits } from "../config.ts";
import type { Repo } from "../paths.ts";
import { andList } from "../text.ts";

/** What the merge policy needs to know about a PR. Anything missing holds it once a rule needs it. */
export type PolicyInput = {
  limits: MergeLimits;
  maxRisk: Risk;
  protect: string[];
  risk?: Risk;
  // Why the reviewer marked it breaking.
  breaking?: string;
  rounds?: number;
  category?: string;
  changes(): Change[] | undefined;
};

export type PolicyReason =
  | { why: "breaking"; note: string }
  | { why: "max-risk"; risk: Risk; max: Risk }
  | { why: "changes-unreadable" }
  | { why: "protect"; files: string[] }
  | { why: "max-lines"; lines: number; max: number }
  | { why: "lines-uncounted"; files: string[]; max: number }
  | { why: "max-files"; files: number; max: number }
  | { why: "max-rounds"; rounds?: number; max: number }
  | { why: "require-tests"; files: string[] }
  | { why: "categories"; category?: string; allowed: string[] };

/** Every rule of the user's merge policy a PR breaks, so the hold names each one. */
export function policyReasons(pr: PolicyInput): PolicyReason[] {
  const { limits, risk, rounds } = pr;
  const category = pr.category?.trim().toLowerCase();
  return [
    ...(pr.breaking ? [{ why: "breaking" as const, note: pr.breaking }] : []),
    ...(aboveRisk(risk, pr.maxRisk) ? [{ why: "max-risk" as const, risk: risk ?? "medium", max: pr.maxRisk }] : []),
    ...changeReasons(pr),
    ...(limits.maxRounds !== undefined && !(rounds !== undefined && rounds <= limits.maxRounds) ? [{ why: "max-rounds" as const, ...(rounds === undefined ? {} : { rounds }), max: limits.maxRounds }] : []),
    ...(limits.categories && !(category && limits.categories.includes(category)) ? [{ why: "categories" as const, ...(category ? { category } : {}), allowed: limits.categories }] : []),
  ];
}

function changeReasons({ limits, protect, changes }: PolicyInput): PolicyReason[] {
  const { maxLines, maxFiles, requireTests } = limits;
  if (!protect.length && maxLines === undefined && maxFiles === undefined && !requireTests) return [];
  const changed = changes();
  if (!changed) return [{ why: "changes-unreadable" }];
  const hits = protectedHits(protect, changed.map((c) => c.file));
  const lines = changed.reduce((sum, c) => sum + (c.lines ?? 0), 0);
  const uncounted = changed.filter((c) => c.lines === undefined).map((c) => c.file);
  const untested = requireTests ? sourceWithoutTests(changed) : [];
  return [
    ...(hits ? [{ why: "protect" as const, files: hits }] : []),
    ...(maxLines !== undefined && lines > maxLines ? [{ why: "max-lines" as const, lines, max: maxLines }] : []),
    ...(maxLines !== undefined && uncounted.length ? [{ why: "lines-uncounted" as const, files: uncounted, max: maxLines }] : []),
    ...(maxFiles !== undefined && changed.length > maxFiles ? [{ why: "max-files" as const, files: changed.length, max: maxFiles }] : []),
    ...(untested.length ? [{ why: "require-tests" as const, files: untested }] : []),
  ];
}

// Everything else counts as source, so a language missing from a list never slips past requireTests.
const NOT_SOURCE = /(^|\/)(\.[^/]*|LICENSE|NOTICE|CODEOWNERS)$|\.(md|mdx|txt|rst|adoc|json|jsonc|ya?ml|toml|ini|cfg|lock|lockb|csv|svg|png|jpe?g|gif|webp|ico|pdf|woff2?|ttf|otf|snap)$/i;
const TEST_FOLDER = /(^|\/)([Tt]ests?|specs?|__tests__|e2e|[A-Za-z0-9]+Tests)\//;
const TEST_NAME = /(^|\/)(test_[^/]+|[^/]+[._-](test|spec)s?|[^/]*[a-z0-9](Test|Tests|Spec|Specs))\.[^/.]+$/;

const isSource = (file: string): boolean => !NOT_SOURCE.test(file);
export const isTest = (file: string): boolean => isSource(file) && (TEST_FOLDER.test(file) || TEST_NAME.test(file));

// A deleted test, or one whose only change is its file mode, tests nothing the PR added.
function sourceWithoutTests(changed: Change[]): string[] {
  if (changed.some((c) => isTest(c.file) && !c.deleted && c.lines)) return [];
  return changed.map((c) => c.file).filter((f) => isSource(f) && !isTest(f));
}

export function policyText(r: PolicyReason): string {
  switch (r.why) {
    case "breaking": return `it's a breaking change: ${r.note}`;
    case "max-risk": return `its risk is ${r.risk} (maxRisk is "${r.max}")`;
    case "changes-unreadable": return "its changes couldn't be listed to check them against the merge policy";
    case "protect": return `it touches protected ${r.files.length > 1 ? "paths" : "path"} ${andList(r.files)} (rules.protect)`;
    case "max-lines": return `it changes ${r.lines} lines (maxLines is ${r.max})`;
    case "lines-uncounted": return `the lines it changes in ${andList(r.files)} couldn't be counted (maxLines is ${r.max})`;
    case "max-files": return `it changes ${r.files} files (maxFiles is ${r.max})`;
    case "max-rounds": return r.rounds === undefined ? `its review rounds couldn't be counted (maxRounds is ${r.max})` : `it took ${r.rounds} review rounds (maxRounds is ${r.max})`;
    case "require-tests": return `it changes ${someOf(r.files)} with no test added or changed (requireTests)`;
    case "categories": return `${r.category ? `its category is ${r.category}` : "it has no category"} (categories ${r.allowed.length ? `allows ${andList(r.allowed)}` : "allows none"})`;
  }
}

const someOf = (files: string[]): string => (files.length > 3 ? `${files.slice(0, 3).join(", ")} and ${files.length - 3} more` : andList(files));

/** The limits in words, one per rule that's set. */
export function limitWords(limits: MergeLimits, protect: string[]): string[] {
  const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
  return [
    ...(limits.maxLines !== undefined ? [`at most ${count(limits.maxLines, "line")} changed (maxLines)`] : []),
    ...(limits.maxFiles !== undefined ? [`at most ${count(limits.maxFiles, "file")} changed (maxFiles)`] : []),
    ...(limits.maxRounds !== undefined ? [`approved within ${count(limits.maxRounds, "review round")} (maxRounds)`] : []),
    ...(limits.requireTests ? ["a test added or changed with any source change (requireTests)"] : []),
    ...(limits.categories ? [`${limits.categories.length ? `only category ${limits.categories.join(", ")}` : "no category"} (categories)`] : []),
    ...(protect.length ? [`nothing under ${protect.join(", ")} (rules.protect)`] : []),
  ];
}

/** The merge policy in force, for foreman up and foreman status. Nothing when the user merges every PR or set no limits. */
export function policyLines(repo: Repo): string[] {
  const risk: MaxRisk = maxRiskInForce(repo);
  if (risk === "none") return [];
  const config = loadConfig(repo);
  const limits = mergeLimits(config);
  return limits ? [`Merge policy: ${mergingMeaning(risk)} (maxRisk), ${limitWords(limits, protectedGlobs(config)).join(", ")}`] : [];
}

/** What foreman interview offers a repo with no merge policy yet, from the files on its base branch. */
export function suggestedPolicy(files: string[]): { limits: MergeLimits; protect: string[] } {
  return {
    limits: { maxLines: 400, maxFiles: 15, maxRounds: 2, ...(files.some(isTest) ? { requireTests: true } : {}), categories: ["docs", "tests", "refactor"] },
    protect: [".github/workflows/**", "**/migrations/**", ...(files.some((f) => /(^|\/)package\.json$/.test(f)) ? ["**/package.json"] : []), "**/*.lock", ".foreman/**", "**/CODEOWNERS"],
  };
}
