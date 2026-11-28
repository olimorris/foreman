import { aboveRisk, allowNoChecks, changedFiles, latestVerdict, maxRisk, protectedHits, type LatestVerdict, type PrView, type Risk } from "./automerge.ts";
import { loadConfig, protectedGlobs } from "./config.ts";
import type { Repo } from "./paths.ts";
import { loadPlan } from "./plan.ts";
import type { Task } from "./state.ts";

// An empty protected list means the changed files couldn't be listed.
export type Hold = { tooRisky: Risk; max: Risk } | { protected: string[] } | { noChecks: true };

// A hold on a PR still waiting for its checks says it goes to the user once they pass.
export type Outlook =
  | { state: "merge" }
  | { state: "checks"; hold?: Hold }
  | { state: "failing"; failing: string[]; hold?: Hold }
  | { state: "user"; hold: Hold }
  | { state: "ineligible" };

export type Rules = {
  automerge: boolean;
  verdict?: LatestVerdict;
  allowNoChecks: boolean;
  maxRisk: Risk;
  protect: string[];
  changed(base: string, head: string): string[] | undefined;
};

export function outlook(repo: Repo, task: Task, pr?: PrView): Outlook {
  // The pane asks every two seconds, so a plan without automerge stops before reading the verdict or listing files.
  if (loadPlan(repo)?.automerge !== true) return { state: "ineligible" };
  const rules: Rules = {
    automerge: true, verdict: latestVerdict(repo, task), allowNoChecks: allowNoChecks(repo), maxRisk: maxRisk(repo),
    protect: protectedGlobs(loadConfig(repo)), changed: (base, head) => changedFiles(repo, base, head),
  };
  return decide(task, pr, rules);
}

// Without a PR view, as in foreman status before the watcher has polled GitHub, the checks count as not run yet.
export function decide(task: Task, pr: PrView | undefined, rules: Rules): Outlook {
  if (!rules.automerge || rules.verdict?.verdict !== "approve" || task.status !== "pr-open") return { state: "ineligible" };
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
  // Nothing has checked the code, and a repo whose CI hasn't registered its checks yet looks the same as one with no CI.
  if (!checks.length && !rules.allowNoChecks) return { state: "user", hold: { noChecks: true } };
  return { state: "merge" };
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
  if (aboveRisk(verdict.risk, rules.maxRisk)) return { tooRisky: verdict.risk ?? "medium", max: rules.maxRisk };
  if (!rules.protect.length) return undefined;
  const hits = protectedHits(rules.protect, pr ? rules.changed(pr.base!, pr.sha!) : rules.changed(task.base, task.branch));
  return hits ? { protected: hits } : undefined;
}

export const holdOn = (o: Outlook): Hold | undefined => ("hold" in o ? o.hold : undefined);

// What foreman status and the pane say under a PR that automerge leaves for the user.
export function holdLine(hold: Hold): string {
  if ("tooRisky" in hold) return `waits for you: risk ${hold.tooRisky} is above maxRisk ${hold.max}`;
  if ("noChecks" in hold) return "waits for you: no checks ran on it, and automerge.allowNoChecks is off";
  if (!hold.protected.length) return "waits for you: it may touch a protected path, as its changed files couldn't be listed";
  return `waits for you: touches protected paths ${hold.protected.join(", ")}`;
}
