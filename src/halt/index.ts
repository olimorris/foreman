import { existsSync, writeFileSync } from "node:fs";
import { downRepo, stopOrchestrator, type Down } from "../down.ts";
import { isFinished, transition } from "../lifecycle.ts";
import { ensureForeman, type Repo } from "../paths.ts";
import { processesIn, stopProcesses, type Proc } from "../procs.ts";
import { loadTasks, type Task } from "../state.ts";
import type { Terminal } from "../terminal.ts";
import { haltFile, type Halt } from "./state.ts";

export { haltOff, haltStatus, loadHalt, mergeRefusal, resumeAfterHalt, startRefusal, type Halt } from "./state.ts";

export type Halted = Down & { reviews: string[] };

export type HaltDeps = { stopOrchestrator?: (repo: Repo) => boolean; reviewers?: (tasks: Task[]) => Map<string, number[]>; stop?: (pids: number[]) => number[]; now?: () => Date };

// The file is written first, so a watcher still mid-pass reads it before its next merge or start.
export function halt(repo: Repo, term: Terminal, deps: HaltDeps = {}): Halted {
  const { reviewers = runningReviews, stop = stopProcesses, now = () => new Date() } = deps;
  ensureForeman(repo);
  writeFileSync(haltFile(repo), JSON.stringify({ at: now().toISOString() } satisfies Halt) + "\n");
  const down = downRepo(repo, term, deps.stopOrchestrator ?? stopOrchestrator);
  const reviews: string[] = [];
  for (const [id, pids] of reviewers(loadTasks(repo).filter((t) => !isFinished(t)))) {
    stop(pids);
    reviews.push(id);
    const round = loadTasks(repo).find((t) => t.id === id)?.reviews;
    // The round never gave a verdict, and this line tells the next orchestrator to start it again.
    try {
      transition(repo, id, { type: "reviewed", note: `round ${round ?? "?"} was stopped by foreman halt before a verdict, so call review again` });
    } catch {}
  }
  return { ...down, reviews };
}

// A review tab runs foreman review-run <task> in the task's worktree, and its reviewer runs there too, so the worktree tells this repo's T1 from another's.
export function runningReviews(tasks: Task[]): Map<string, number[]> {
  const found = new Map<string, number[]>();
  const live = tasks.filter((t) => existsSync(t.worktree));
  processesIn(live.map((t) => t.worktree)).forEach((procs, i) => {
    const pids = reviewTree(procs, live[i]!.id);
    if (pids.length) found.set(live[i]!.id, pids);
  });
  return found;
}

export function reviewTree(procs: Proc[], id: string): number[] {
  const root = new RegExp(`\\breview-run\\s+${id}(\\s|$)`);
  const out = procs.filter((p) => root.test(p.command)).map((p) => p.pid);
  for (let i = 0; i < out.length; i++) out.push(...procs.filter((p) => p.ppid === out[i] && !out.includes(p.pid)).map((p) => p.pid));
  return out.filter((p) => p !== process.pid && p !== process.ppid);
}

export function haltLines(repo: Repo, h: Halted): string[] {
  const stopped = [
    ...(h.orchestrator ? ["the orchestrator"] : []),
    ...(h.workers.length ? [`the workers for ${h.workers.join(", ")}`] : []),
    ...(h.reviews.length ? [`the reviews of ${h.reviews.join(", ")}`] : []),
    ...(h.pane ? ["the status pane"] : []),
  ];
  return [
    stopped.length ? `Halted Foreman in ${repo.root}: stopped ${stopped.join(", ")}.` : `Halted Foreman in ${repo.root}. Nothing was running.`,
    "Nothing starts and nothing merges now. Every worktree, branch and task is still there.",
    "Run foreman up to carry on. Merging stays off until you run foreman halt --off.",
  ];
}

