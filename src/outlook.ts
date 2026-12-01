import { detectAdr } from "./adr.ts";
import { aboveRisk, changedFiles, latestVerdict, maxRisk, mergesWithoutChecks, protectedHits, type LatestVerdict, type PrView, type Risk } from "./automerge.ts";
import { adrConvention, loadConfig, mergingMeaning, neverRules, protectedGlobs, type MaxRisk } from "./config.ts";
import type { Repo } from "./paths.ts";
import type { Task } from "./state.ts";

// An empty protected list means the changed files couldn't be listed.
export type Hold = { breaking: string } | { tooRisky: Risk; maxRisk: Risk } | { protected: string[] } | { noChecks: true };

// A hold on a PR still waiting for its checks says it goes to the user once they pass.
export type Outlook =
  | { state: "merge" }
  | { state: "checks"; hold?: Hold }
  | { state: "failing"; failing: string[]; hold?: Hold }
  | { state: "user"; hold: Hold }
  | { state: "ineligible" };

export type Rules = {
  maxRisk: MaxRisk;
  verdict?: LatestVerdict;
  withoutChecks: boolean;
  protect: string[];
  changed(base: string, head: string): string[] | undefined;
  now: number;
};

// Only when GitHub's check suites couldn't be read, since a suite can appear a moment after the push.
export const CHECKS_GRACE_MS = 5 * 60_000;

export function outlook(repo: Repo, task: Task, pr?: PrView): Outlook {
  // The pane asks every two seconds, so when the user merges every PR it stops before reading the verdict or listing files.
  const risk = maxRisk(repo);
  if (risk === "none") return { state: "ineligible" };
  const rules: Rules = {
    maxRisk: risk, verdict: latestVerdict(repo, task), withoutChecks: mergesWithoutChecks(repo),
    protect: protectedGlobs(loadConfig(repo)), changed: (base, head) => changedFiles(repo, base, head), now: Date.now(),
  };
  return decide(task, pr, rules);
}

// Without a PR view, as in foreman status before the watcher has polled GitHub, the checks count as not run yet.
export function decide(task: Task, pr: PrView | undefined, rules: Rules): Outlook {
  if (rules.maxRisk === "none" || rules.verdict?.verdict !== "approve" || task.status !== "pr-open") return { state: "ineligible" };
  if (pr && !foremansPr(task, pr)) return { state: "ineligible" };
  const hold = holdOf(task, pr, rules);
  const held = hold ? { hold } : {};
  if (!pr) return { state: "checks", ...held };
  const checks = pr.checks ?? [];
  // Failing checks still go back to the worker first, so the user isn't handed a PR that a worker could fix.
  const failing = checks.filter((c) => c.state === "fail").map((c) => c.name);
  if (failing.length) return { state: "failing", failing, ...held };
  if (checks.some((c) => c.state === "pending")) return { state: "checks", ...held };
  if (hold) return { state: "user", hold };
  if (!checks.length && checksMayStart(pr, rules.now)) return { state: "checks" };
  // In a repo with CI, an empty list means CI didn't run, but in one without CI maxRisk alone decides.
  if (!checks.length && !rules.withoutChecks && pr.ci !== false) return { state: "user", hold: { noChecks: true } };
  return { state: "merge" };
}

// An empty list looks the same in a repo whose CI hasn't registered its checks yet and in one with no CI, so the head's check suites tell them apart.
function checksMayStart(pr: PrView, now: number): boolean {
  if (pr.checksComing !== undefined) return pr.checksComing;
  return pr.seenAt !== undefined && now - pr.seenAt < CHECKS_GRACE_MS;
}

export type Suite = { app: string; status: string; runs: number };

// Apps like claude and mintlify register a suite that stays queued forever without a run, so only Actions or a suite that started a run counts.
export function checksComing(suites: Suite[] | undefined): boolean | undefined {
  if (!suites?.length) return undefined;
  return suites.some((s) => s.status !== "completed" && (s.app === "github-actions" || s.runs > 0));
}

// Push workflows limited to the base branch never run on a PR, so only these triggers count.
const PR_TRIGGER = /\b(pull_request|pull_request_target|merge_group)\b/;

export const runsOnPrs = (workflows: string[]): boolean => workflows.some((w) => PR_TRIGGER.test(w));

// Recent merged PRs catch CI from outside Actions, such as Cloudflare Pages, and push workflows that run on every branch.
export function hasCi(workflows: string[], mergedHadChecks: () => boolean | undefined): boolean | undefined {
  return runsOnPrs(workflows) || mergedHadChecks();
}

function foremansPr(task: Task, pr: PrView): boolean {
  if (pr.state !== "OPEN" || pr.draft || !pr.sha) return false;
  // Release-please's PR, the decisions PR and anything the user opened all live on other branches.
  if (pr.head !== `foreman/${task.id}`) return false;
  // A PR stacked on another task's branch would merge into that branch, not ship.
  return !!pr.base && pr.base === task.base;
}

function holdOf(task: Task, pr: PrView | undefined, rules: Rules): Hold | undefined {
  const verdict = rules.verdict!;
  // Before risk, so the user hears the reason that holds the PR at any maxRisk, not one a higher maxRisk would lift.
  if (verdict.breaking) return { breaking: verdict.breaking_note?.trim() || "the reviewer marked it breaking" };
  const max = rules.maxRisk as Risk;
  if (aboveRisk(verdict.risk, max)) return { tooRisky: verdict.risk ?? "medium", maxRisk: max };
  if (!rules.protect.length) return undefined;
  const hits = protectedHits(rules.protect, pr ? rules.changed(pr.base!, pr.sha!) : rules.changed(task.base, task.branch));
  return hits ? { protected: hits } : undefined;
}

export const holdOn = (o: Outlook): Hold | undefined => ("hold" in o ? o.hold : undefined);

// The watcher's too-risky line ends with it too.
export const tooRiskyText = (hold: { tooRisky: Risk; maxRisk: Risk }): string => `risk ${hold.tooRisky} is above maxRisk "${hold.maxRisk}", where ${mergingMeaning(hold.maxRisk)}`;

// What foreman status and the pane say under a PR that automerge leaves for the user.
export function holdLine(hold: Hold): string {
  if ("breaking" in hold) return `waits for you: it's a breaking change, ${hold.breaking}`;
  if ("tooRisky" in hold) return `waits for you: ${tooRiskyText(hold)}`;
  if ("noChecks" in hold) return "waits for you: no checks ran on it though the repo has CI, and autonomy.merging.withoutChecks is off";
  if (!hold.protected.length) return "waits for you: it may touch a protected path, as its changed files couldn't be listed";
  return `waits for you: touches protected paths ${hold.protected.join(", ")}`;
}

// An empty outside list means the changed files couldn't be checked against the decisions folder.
export type DecisionsHold = { outside: string[] } | { base: string; expected: string } | { protected: string[] } | { never: string[] } | { noChecks: true };

export type DecisionsOutlook =
  | { state: "merge" }
  | { state: "checks" }
  | { state: "failing"; failing: string[] }
  | { state: "user"; hold: DecisionsHold }
  | { state: "ineligible" };

export type DecisionsRules = {
  maxRisk: MaxRisk;
  base: string;
  withoutChecks: boolean;
  protect: string[];
  never: string[];
  // The folder, its README and its superseded folder, or undefined when the repo's ADR folder is unknown.
  folders?: string[];
  changed(): string[] | undefined;
  now: number;
};

export const inDecisionsFolders = (file: string, folders: string[]): boolean => folders.some((f) => file === f || file.startsWith(`${f.replace(/\/$/, "")}/`));

export function decisionsOutlook(repo: Repo, base: string, pr?: PrView, files?: () => string[] | undefined): DecisionsOutlook {
  const risk = maxRisk(repo);
  if (risk === "none" || !pr) return { state: "ineligible" };
  const config = loadConfig(repo);
  const conv = adrConvention(config) ?? detectAdr(repo.root);
  const folders = conv ? [conv.dir, ...(conv.readme ? [conv.readme] : []), ...(conv.supersededDir ? [conv.supersededDir] : [])] : undefined;
  return decideDecisions(pr, { maxRisk: risk, base, withoutChecks: mergesWithoutChecks(repo), protect: protectedGlobs(config), never: neverRules(config), folders, changed: files ?? (() => undefined), now: Date.now() });
}

// Any risk level lets the watcher merge it, since the PR only adds records, but "none" means the user merges everything.
export function decideDecisions(pr: PrView | undefined, rules: DecisionsRules): DecisionsOutlook {
  if (rules.maxRisk === "none" || !pr || pr.state !== "OPEN" || pr.draft || !pr.sha) return { state: "ineligible" };
  const hold = decisionsHold(pr, rules);
  if (hold) return { state: "user", hold };
  const checks = pr.checks ?? [];
  const failing = checks.filter((c) => c.state === "fail").map((c) => c.name);
  if (failing.length) return { state: "failing", failing };
  if (checks.some((c) => c.state === "pending")) return { state: "checks" };
  if (!checks.length && checksMayStart(pr, rules.now)) return { state: "checks" };
  if (!checks.length && !rules.withoutChecks && pr.ci !== false) return { state: "user", hold: { noChecks: true } };
  return { state: "merge" };
}

// The decisions PR has no reviewer to read the never list, so a rule that may cover merging or decisions holds it for the user.
export const NEVER_COVERS_DECISIONS = /merg|\bdocs?\b|\badrs?\b|decision/i;

function decisionsHold(pr: PrView, rules: DecisionsRules): DecisionsHold | undefined {
  const never = rules.never.filter((r) => NEVER_COVERS_DECISIONS.test(r));
  if (never.length) return { never };
  if (pr.base !== rules.base) return { base: pr.base ?? "an unknown branch", expected: rules.base };
  const changed = rules.changed();
  if (!changed || !rules.folders) return { outside: [] };
  const outside = changed.filter((f) => !inDecisionsFolders(f, rules.folders!));
  if (outside.length) return { outside };
  const hits = protectedHits(rules.protect, changed);
  return hits ? { protected: hits } : undefined;
}

export function decisionsHoldLine(hold: DecisionsHold): string {
  if ("base" in hold) return `it targets ${hold.base}, not the base branch ${hold.expected}`;
  if ("noChecks" in hold) return "no checks ran on it though the repo has CI, and autonomy.merging.withoutChecks is off";
  if ("never" in hold) return `a never rule may cover it and nothing can check it without a reviewer: ${hold.never.join("; ")}`;
  if ("protected" in hold) return `it touches protected paths ${hold.protected.join(", ")}`;
  if (!hold.outside.length) return "its changed files couldn't be checked against the decisions folder";
  return `it changes files outside the decisions folder: ${hold.outside.slice(0, 5).join(", ")}${hold.outside.length > 5 ? ` and ${hold.outside.length - 5} more` : ""}`;
}
