import { aboveRisk, allowNoChecks, changedFiles, latestVerdict, mergeLimit, mergingLevel, protectedHits, type LatestVerdict, type PrView, type Risk } from "./automerge.ts";
import { levelMeaning, loadConfig, protectedGlobs, type Level } from "./config.ts";
import type { Repo } from "./paths.ts";
import type { Task } from "./state.ts";

// An empty protected list means the changed files couldn't be listed.
export type Hold = { breaking: string } | { tooRisky: Risk; merging: Level } | { protected: string[] } | { noChecks: true };

// A hold on a PR still waiting for its checks says it goes to the user once they pass.
export type Outlook =
  | { state: "merge" }
  | { state: "checks"; hold?: Hold }
  | { state: "failing"; failing: string[]; hold?: Hold }
  | { state: "user"; hold: Hold }
  | { state: "ineligible" };

export type Rules = {
  merging: Level;
  verdict?: LatestVerdict;
  allowNoChecks: boolean;
  protect: string[];
  changed(base: string, head: string): string[] | undefined;
  now: number;
};

// Only when GitHub's check suites couldn't be read, since a suite can appear a moment after the push.
export const CHECKS_GRACE_MS = 5 * 60_000;

export function outlook(repo: Repo, task: Task, pr?: PrView): Outlook {
  // The pane asks every two seconds, so at merging 3 it stops before reading the verdict or listing files.
  const merging = mergingLevel(repo);
  if (merging === 3) return { state: "ineligible" };
  const rules: Rules = {
    merging, verdict: latestVerdict(repo, task), allowNoChecks: allowNoChecks(repo),
    protect: protectedGlobs(loadConfig(repo)), changed: (base, head) => changedFiles(repo, base, head), now: Date.now(),
  };
  return decide(task, pr, rules);
}

// Without a PR view, as in foreman status before the watcher has polled GitHub, the checks count as not run yet.
export function decide(task: Task, pr: PrView | undefined, rules: Rules): Outlook {
  if (rules.merging === 3 || rules.verdict?.verdict !== "approve" || task.status !== "pr-open") return { state: "ineligible" };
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
  if (!checks.length && !rules.allowNoChecks) return { state: "user", hold: { noChecks: true } };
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

function foremansPr(task: Task, pr: PrView): boolean {
  if (pr.state !== "OPEN" || pr.draft || !pr.sha) return false;
  // Release-please's PR, the decisions PR and anything the user opened all live on other branches.
  if (pr.head !== `foreman/${task.id}`) return false;
  // A PR stacked on another task's branch would merge into that branch, not ship.
  return !!pr.base && pr.base === task.base;
}

function holdOf(task: Task, pr: PrView | undefined, rules: Rules): Hold | undefined {
  const verdict = rules.verdict!;
  // Before risk, so the user hears the reason that holds the PR at every merging level, not one a higher level would lift.
  if (verdict.breaking) return { breaking: verdict.breaking_note?.trim() || "the reviewer marked it breaking" };
  if (aboveRisk(verdict.risk, mergeLimit(rules.merging)!)) return { tooRisky: verdict.risk ?? "medium", merging: rules.merging };
  if (!rules.protect.length) return undefined;
  const hits = protectedHits(rules.protect, pr ? rules.changed(pr.base!, pr.sha!) : rules.changed(task.base, task.branch));
  return hits ? { protected: hits } : undefined;
}

export const holdOn = (o: Outlook): Hold | undefined => ("hold" in o ? o.hold : undefined);

// The watcher's too-risky line ends with it too.
export const tooRiskyText = (hold: { tooRisky: Risk; merging: Level }): string => `risk ${hold.tooRisky} is above merging ${hold.merging}, where ${levelMeaning("merging", hold.merging)}`;

// What foreman status and the pane say under a PR that automerge leaves for the user.
export function holdLine(hold: Hold): string {
  if ("breaking" in hold) return `waits for you: it's a breaking change, ${hold.breaking}`;
  if ("tooRisky" in hold) return `waits for you: ${tooRiskyText(hold)}`;
  if ("noChecks" in hold) return "waits for you: no checks ran on it, and checkIns.allowNoChecks is off";
  if (!hold.protected.length) return "waits for you: it may touch a protected path, as its changed files couldn't be listed";
  return `waits for you: touches protected paths ${hold.protected.join(", ")}`;
}
