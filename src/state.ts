import { join } from "node:path";
import type { Repo } from "./paths.ts";
import type { Tab } from "./terminal.ts";
import { jsonStore } from "./store.ts";
import { splitPaths } from "./ownership/globs.ts";
import type { Want } from "./ownership/waits.ts";

export type TaskStatus = "running" | "over-budget" | "limited" | "done" | "blocked" | "needs-decision" | "pr-open" | "merged" | "torn-down";

export type Task = {
  id: string;
  title?: string;
  worker?: string;
  model?: string;
  category?: string;
  status: TaskStatus;
  branch: string;
  base: string;
  worktree: string;
  owns: string[];
  socket: string;
  tab?: Tab;
  pr?: number;
  startSha?: string;
  stackedOn?: string;
  parentSha?: string;
  prClosed?: boolean;
  mergedInto?: string;
  mergedAt?: string;
  rebaseAsked?: string;
  workerClosed?: boolean;
  pausedFrom?: TaskStatus;
  pausedAt?: string;
  reviews?: number;
  revisions?: number;
  wants?: Want[];
  createdAt: string;
};

const tasksStore = (repo: Repo) => jsonStore<{ tasks: Task[] }>(join(repo.foreman, "tasks.json"), () => ({ tasks: [] }));

export function loadTasks(repo: Repo): Task[] {
  return (tasksStore(repo).read().tasks ?? []).map(upgrade);
}

type Saved = Omit<Task, "status"> & { status: TaskStatus | "exited"; rex?: { session: string; window: string; block: string } };

// Tasks saved before terminal integrations kept their Rex tab under "rex", with the pane called a block.
// A closed tab was once its own "exited" status, which lost what the task was doing.
// A plan's Owns line once split on commas only, so a space-separated list was stored as one path that matched nothing.
function upgrade(saved: Saved): Task {
  const { rex, status, ...rest } = saved;
  const owns = rest.owns.some((p) => /[\s,]/.test(p)) ? [...new Set(rest.owns.flatMap(splitPaths))] : rest.owns;
  const task: Task = status === "exited" ? { ...rest, owns, status: "running", workerClosed: true } : { ...rest, owns, status };
  return rex && !task.tab ? { ...task, tab: { session: rex.session, window: rex.window, pane: rex.block } } : task;
}

export function findTask(repo: Repo, id: string): Task {
  const task = loadTasks(repo).find((t) => t.id === id);
  if (!task) throw new Error(`no task ${id}`);
  return task;
}

export function inFlight(tasks: Task[]): Task[] {
  return tasks.filter((t) => t.status !== "torn-down");
}

// Only the lifecycle writes tasks, so every change to one is validated and logged.
export function withTasks<T>(repo: Repo, fn: (tasks: Task[]) => T): T {
  return tasksStore(repo).update((saved) => {
    saved.tasks = (saved.tasks ?? []).map(upgrade);
    return fn(saved.tasks);
  });
}
