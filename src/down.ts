import { budgetOf, planSpending, usd } from "./cost.ts";
import { isFinished } from "./lifecycle.ts";
import { paneFile, savedPane } from "./pane.ts";
import { findRepo, socketPath, type Repo } from "./paths.ts";
import { stopProcesses, stopWorkerProcesses, workerTree } from "./procs.ts";
import { repoName, type KnownRepo } from "./registry.ts";
import { loadTasks, type Task } from "./state.ts";
import type { Tab, Terminal } from "./terminal.ts";
import { orchestratorRunning } from "./up.ts";
import { rmSync } from "node:fs";

export type RepoRun = { name: string; root: string; running: boolean; workers: number; inFlight: number; spent: number; limit?: number; problem?: string };

// A terminal that isn't open can't say a tab is alive, and that tab is as good as closed.
const aliveIn = (term: Terminal | undefined, tab: Tab | undefined) => {
  if (!term || !tab) return false;
  try {
    return term.alive(tab);
  } catch {
    return false;
  }
};

export function repoRun(known: KnownRepo, term: Terminal | undefined, running = orchestratorRunning): RepoRun {
  const repo = findRepo(known.root);
  const base = { name: repoName(known), root: known.root, running: running(repo), workers: 0, inFlight: 0, spent: 0 };
  // A repo with a broken config still shows up, so the user can see which one needs fixing.
  try {
    const tasks = loadTasks(repo);
    const open = tasks.filter((t) => !isFinished(t));
    return { ...base, workers: open.filter((t) => aliveIn(term, t.tab)).length, inFlight: open.length, spent: planSpending(repo, tasks).usd, limit: budgetOf(repo).plan };
  } catch (err) {
    return { ...base, problem: (err as Error).message };
  }
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function listLines(runs: RepoRun[]): string[] {
  if (!runs.length) return ["Foreman hasn't run in any repo yet. Run foreman up in a repo to start one."];
  const width = Math.max(...runs.map((r) => r.name.length));
  return runs.map((r) => {
    const spend = r.limit !== undefined ? `${usd(r.spent)} of ${usd(r.limit)} spent` : `${usd(r.spent)} spent`;
    const facts = r.problem
      ? [r.running ? "orchestrator running" : "orchestrator stopped", r.problem]
      : [r.running ? "orchestrator running" : "orchestrator stopped", `${plural(r.workers, "worker")} running`, `${plural(r.inFlight, "task")} in flight`, spend];
    return `${r.name.padEnd(width)}  ${r.root}\n${" ".repeat(width)}  ${facts.join(" · ")}`;
  });
}

export type Down = { orchestrator: boolean; workers: string[]; pane: boolean };

// The orchestrator's command names its messaging socket, the same way each worker's names its own, so that finds its processes wherever its tab is.
export function downRepo(repo: Repo, term: Terminal, stop = stopOrchestrator): Down {
  const orchestrator = stop(repo);
  const workers: string[] = [];
  for (const task of loadTasks(repo).filter((t) => !isFinished(t))) if (closeWorker(task, term)) workers.push(task.id);
  const pane = savedPane(repo);
  const paneOpen = aliveIn(term, pane);
  if (paneOpen) term.close(pane!);
  rmSync(paneFile(repo), { force: true });
  return { orchestrator, workers, pane: paneOpen };
}

// The task stays as it was, so the next orchestrator's watcher sees the closed tab and the worker can be resumed.
function closeWorker(task: Task, term: Terminal): boolean {
  if (!aliveIn(term, task.tab)) return false;
  const tree = workerTree(task);
  term.close(task.tab!);
  stopWorkerProcesses(task, tree);
  return true;
}

export function stopOrchestrator(repo: Repo): boolean {
  const pids = workerTree({ socket: socketPath(repo, "orchestrator") }).filter((p) => p !== process.pid && p !== process.ppid);
  if (!pids.length) return false;
  stopProcesses(pids);
  return true;
}

export function downLines(repo: Repo, d: Down): string[] {
  const stopped = [
    ...(d.orchestrator ? ["the orchestrator"] : []),
    ...(d.workers.length ? [`the workers for ${d.workers.join(", ")}`] : []),
    ...(d.pane ? ["the status pane"] : []),
  ];
  const head = stopped.length ? `Stopped Foreman in ${repo.root}: closed ${stopped.join(", ")}.` : `Foreman wasn't running in ${repo.root}, so there was nothing to stop.`;
  return [head, "Every worktree, branch and task is still there. Run foreman up in that repo to carry on, and the orchestrator can resume the workers."];
}
