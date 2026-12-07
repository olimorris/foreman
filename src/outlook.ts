import { detectAdr } from "./adr.ts";
import { aboveRisk, changedFiles, latestVerdict, maxRisk, prChanges, protectedHits, type Change, type LatestVerdict, type PrView, type Risk } from "./automerge.ts";
import { baselineFailures, type BaselineFailures } from "./baseline.ts";
import { adrConvention, holdCallsOf, loadConfig, mergeLimits, mergingMeaning, protectedGlobs, withoutChecksOf, type MaxRisk, type MergeLimits } from "./config.ts";
import { raisedOn, type Raised } from "./merging/beyond.ts";
import { mergeGate, reasonText, type Reason } from "./merging/gate.ts";
import { paceInput, type PaceInput } from "./merging/pace.ts";
import type { PolicyInput } from "./merging/policy.ts";
import type { Repo } from "./paths.ts";
import { mergeRefusal } from "./halt/state.ts";
import type { Task } from "./state.ts";

// An empty protected list means the changed files couldn't be listed.
export type Hold = { breaking: string } | { tooRisky: Risk; maxRisk: Risk } | { protected: string[] };

// gate is why the merge gate holds the PR, whatever else holds it. A hold on a PR still waiting for its checks says it goes to the user once they pass.
export type Outlook =
  | { state: "merge" }
  | { state: "checks"; hold?: Hold; gate?: Reason[] }
  | { state: "failing"; failing: string[]; hold?: Hold; gate?: Reason[] }
  | { state: "user"; hold?: Hold; gate?: Reason[] }
  | { state: "ineligible" };

export type Rules = {
  maxRisk: MaxRisk;
  verdict?: LatestVerdict;
  baseline?: BaselineFailures;
  protect: string[];
  changed(base: string, head: string): string[] | undefined;
  limits?: MergeLimits;
  changes?(base: string, head: string): Change[] | undefined;
  raised?: Raised;
  pace?: PaceInput;
  withoutChecks?: boolean;
  holdCalls?: boolean;
  now: number;
};

// Only when GitHub's check suites couldn't be read, since a suite can appear a moment after the push.
export const CHECKS_GRACE_MS = 5 * 60_000;

export function outlook(repo: Repo, task: Task, pr?: PrView): Outlook {
  // The pane asks every two seconds, so when the user merges every PR it stops before reading the verdict or listing files.
  const risk = maxRisk(repo);
  // After foreman halt the user merges every PR, whatever maxRisk says, until foreman halt --off.
  if (risk === "none" || mergeRefusal(repo)) return { state: "ineligible" };
  return decide(task, pr && asJudged(pr), rulesFor(repo, task, risk));
}

/** Foreman's own draft is judged as the ready PR it becomes, so status and the summary still show its holds. A draft the user made isn't Foreman's to merge. */
export const asJudged = <P extends PrView>(pr: P): P => (pr.draft && !pr.userDraft ? { ...pr, draft: false } : pr);

/** Everything decide reads about a task's PR. Throws when the merge settings can't be read. */
export function rulesFor(repo: Repo, task: Task, risk: MaxRisk): Rules {
  const config = loadConfig(repo);
  return {
    maxRisk: risk, verdict: latestVerdict(repo, task), baseline: baselineFailures(repo, task.base),
    protect: protectedGlobs(config), changed: (base, head) => changedFiles(repo, base, head), now: Date.now(),
    limits: mergeLimits(config), changes: (base, head) => prChanges(repo, base, head), raised: raisedOn(repo, task.id), pace: paceInput(repo),
    withoutChecks: withoutChecksOf(config), holdCalls: holdCallsOf(config),
  };
}

// Without a PR view, as in foreman status before the watcher has polled GitHub, the checks count as not run yet.
export function decide(task: Task, pr: PrView | undefined, rules: Rules): Outlook {
  if (rules.maxRisk === "none" || rules.verdict?.verdict !== "approve" || task.status !== "pr-open") return { state: "ineligible" };
  if (pr && !foremansPr(task, pr)) return { state: "ineligible" };
  let listed: { files: Change[] | undefined } | undefined;
  const changes = () => (listed ??= { files: pr && rules.changes?.(pr.base!, pr.sha!) }).files;
  const policy = pr && policyOf(task, rules, changes);
  // With merge limits set, the gate reports breaking, risk and protected paths beside them, so one hold names every rule that fired.
  const hold = policy ? undefined : holdOf(task, pr, rules);
  const held = hold ? { hold } : {};
  if (!pr) return { state: "checks", ...held };
  const checks = pr.checks ?? [];
  const gate = mergeGate({ required: pr.required, checks, baseline: rules.baseline, changed: () => rules.changed(pr.base!, pr.sha!), policy, beyond: { raised: rules.raised, owns: task.owns, changes, holdCalls: rules.holdCalls }, pace: rules.pace, withoutChecks: rules.withoutChecks });
  if (gate.verdict === "allow") return hold ? { state: "user", hold } : { state: "merge" };
  const why = { ...held, gate: gate.reasons };
  // Failing checks still go back to the worker first, so the user isn't handed a PR that a worker could fix.
  const failing = checks.filter((c) => c.state === "fail").map((c) => c.name);
  if (failing.length) return { state: "failing", failing, ...why };
  if (checks.some((c) => c.state === "pending")) return { state: "checks", ...why };
  // A cooldown ends by itself, so the PR waits for it and the user isn't told it's held.
  if (!hold && gate.reasons.every((r) => r.why === "cooldown")) return { state: "checks", ...why };
  if (!hold && onlyMissing(gate.reasons) && checksMayStart(pr, rules.now)) return { state: "checks", ...why };
  return { state: "user", ...why };
}

const onlyMissing = (reasons: Reason[]): boolean => reasons.every((r) => r.why === "missing-checks");

// A required check that hasn't registered yet looks the same as one that never will, so the head's check suites tell them apart.
function checksMayStart(pr: PrView, now: number): boolean {
  if (pr.checksComing) return true;
  const fresh = pr.seenAt !== undefined && now - pr.seenAt < CHECKS_GRACE_MS;
  // Apps like claude register an idle suite seconds before Actions registers its own, so idle suites alone don't end the wait in a repo with CI.
  if (pr.checksComing === false) return pr.ci === true && fresh;
  return fresh;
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

function policyOf(task: Task, rules: Rules, changes: PolicyInput["changes"]): PolicyInput | undefined {
  const { limits, verdict, protect } = rules;
  if (!limits) return undefined;
  return {
    limits, maxRisk: rules.maxRisk as Risk, protect, risk: verdict?.risk, breaking: breakingNote(verdict), rounds: task.reviews, category: task.category, changes,
  };
}

const breakingNote = (verdict?: LatestVerdict): string | undefined => (verdict?.breaking ? verdict.breaking_note?.trim() || "the reviewer marked it breaking" : undefined);

function holdOf(task: Task, pr: PrView | undefined, rules: Rules): Hold | undefined {
  const verdict = rules.verdict!;
  // Before risk, so the user hears the reason that holds the PR at any maxRisk, not one a higher maxRisk would lift.
  const breaking = breakingNote(verdict);
  if (breaking) return { breaking };
  const max = rules.maxRisk as Risk;
  if (aboveRisk(verdict.risk, max)) return { tooRisky: verdict.risk ?? "medium", maxRisk: max };
  if (!rules.protect.length) return undefined;
  const hits = protectedHits(rules.protect, pr ? rules.changed(pr.base!, pr.sha!) : rules.changed(task.base, task.branch));
  return hits ? { protected: hits } : undefined;
}

export const holdOn = (o: Outlook): Hold | undefined => ("hold" in o ? o.hold : undefined);

// What status, the pane and the summary say under a PR the merge gate holds, a line per reason.
export const gateLines = (o: Outlook | DecisionsOutlook): string[] => ("gate" in o ? (o.gate ?? []).map((r) => `held: ${reasonText(r)}`) : []);

// The watcher's too-risky line ends with it too.
export const tooRiskyText = (hold: { tooRisky: Risk; maxRisk: Risk }): string => `risk ${hold.tooRisky} is above maxRisk "${hold.maxRisk}", where ${mergingMeaning(hold.maxRisk)}`;

// What foreman status and the pane say under a PR that automerge leaves for the user.
export function holdLine(hold: Hold): string {
  if ("breaking" in hold) return `waits for you: it's a breaking change, ${hold.breaking}`;
  if ("tooRisky" in hold) return `waits for you: ${tooRiskyText(hold)}`;
  if (!hold.protected.length) return "waits for you: it may touch a protected path, as its changed files couldn't be listed";
  return `waits for you: touches protected paths ${hold.protected.join(", ")}`;
}

// An empty outside list means the changed files couldn't be checked against the decisions folder.
export type DecisionsHold = { outside: string[] } | { base: string; expected: string } | { protected: string[] };

export type DecisionsOutlook =
  | { state: "merge" }
  | { state: "checks"; gate: Reason[] }
  | { state: "failing"; failing: string[]; gate: Reason[] }
  | { state: "user"; hold?: DecisionsHold; gate?: Reason[] }
  | { state: "ineligible" };

export type DecisionsRules = {
  maxRisk: MaxRisk;
  withoutChecks?: boolean;
  base: string;
  baseline?: BaselineFailures;
  protect: string[];
  // The folder, its README and its superseded folder, or undefined when the repo's ADR folder is unknown.
  folders?: string[];
  changed(): string[] | undefined;
  now: number;
};

export const inDecisionsFolders = (file: string, folders: string[]): boolean => folders.some((f) => file === f || file.startsWith(`${f.replace(/\/$/, "")}/`));

export function decisionsOutlook(repo: Repo, base: string, pr?: PrView, files?: () => string[] | undefined): DecisionsOutlook {
  const risk = maxRisk(repo);
  if (risk === "none" || !pr || mergeRefusal(repo)) return { state: "ineligible" };
  const config = loadConfig(repo);
  const conv = adrConvention(config) ?? detectAdr(repo.root);
  const folders = conv ? [conv.dir, ...(conv.readme ? [conv.readme] : []), ...(conv.supersededDir ? [conv.supersededDir] : [])] : undefined;
  return decideDecisions(pr, { maxRisk: risk, base, baseline: baselineFailures(repo, base), protect: protectedGlobs(config), folders, changed: files ?? (() => undefined), now: Date.now(), withoutChecks: withoutChecksOf(config) });
}

// Any risk level lets the watcher merge it, since the PR only adds records, but "none" means the user merges everything.
export function decideDecisions(pr: PrView | undefined, rules: DecisionsRules): DecisionsOutlook {
  if (rules.maxRisk === "none" || !pr || pr.state !== "OPEN" || pr.draft || !pr.sha) return { state: "ineligible" };
  const changed = rules.changed();
  const hold = decisionsHold(pr, rules, changed);
  const checks = pr.checks ?? [];
  const gate = mergeGate({ required: pr.required, checks, baseline: rules.baseline, changed: () => changed, withoutChecks: rules.withoutChecks });
  if (gate.verdict === "allow") return hold ? { state: "user", hold } : { state: "merge" };
  const why = { gate: gate.reasons };
  if (hold) return { state: "user", hold, ...why };
  const failing = checks.filter((c) => c.state === "fail").map((c) => c.name);
  if (failing.length) return { state: "failing", failing, ...why };
  if (checks.some((c) => c.state === "pending")) return { state: "checks", ...why };
  if (onlyMissing(gate.reasons) && checksMayStart(pr, rules.now)) return { state: "checks", ...why };
  return { state: "user", ...why };
}

function decisionsHold(pr: PrView, rules: DecisionsRules, changed: string[] | undefined): DecisionsHold | undefined {
  if (pr.base !== rules.base) return { base: pr.base ?? "an unknown branch", expected: rules.base };
  if (!changed || !rules.folders) return { outside: [] };
  const outside = changed.filter((f) => !inDecisionsFolders(f, rules.folders!));
  if (outside.length) return { outside };
  const hits = protectedHits(rules.protect, changed);
  return hits ? { protected: hits } : undefined;
}

export function decisionsHoldLine(hold: DecisionsHold): string {
  if ("base" in hold) return `it targets ${hold.base}, not the base branch ${hold.expected}`;
  if ("protected" in hold) return `it touches protected paths ${hold.protected.join(", ")}`;
  if (!hold.outside.length) return "its changed files couldn't be checked against the decisions folder";
  return `it changes files outside the decisions folder: ${hold.outside.slice(0, 5).join(", ")}${hold.outside.length > 5 ? ` and ${hold.outside.length - 5} more` : ""}`;
}
