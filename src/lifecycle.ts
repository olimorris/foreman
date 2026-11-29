import { shared } from "./decisions.ts";
import { appendEvent, logRun, type EventType, type Handover, type ReportType, type RunWhat } from "./events.ts";
import type { Repo } from "./paths.ts";
import { withTasks, type Task, type TaskStatus } from "./state.ts";
import type { Tab } from "./terminal.ts";

// The user's pause reuses "over-budget", so only the run log tells it apart from a budget stop.
export type PauseWhy = "budget" | "user" | "limit";

export type Event =
  | { type: "opened"; tab: Tab }
  | { type: "reported"; report: ReportType; note: string; handover?: Handover }
  | { type: "proposed"; decision: string; title: string }
  | { type: "messaged" }
  | { type: "owned"; paths: string[] }
  | { type: "feedback" }
  | { type: "review-started" }
  | { type: "reviewed"; note: string }
  | { type: "pr-opened"; pr: number }
  | { type: "pr-updated" }
  | { type: "pr-seen"; state: string; base?: string }
  | { type: "merged" }
  | { type: "rebase-asked"; onto: string }
  | { type: "on-parent"; sha: string }
  | { type: "unstacked" }
  | { type: "worker-closed" }
  | { type: "paused"; why: PauseWhy; note?: string }
  | { type: "resumed"; tab: Tab; model?: string; restarted?: boolean; note?: string }
  | { type: "torn-down"; note?: string };

export const isFinished = (t: Pick<Task, "status">) => t.status === "merged" || t.status === "torn-down";
export const isMerged = (t: Pick<Task, "status" | "mergedAt">) => !!t.mergedAt || t.status === "merged";
// A finished task gives its worker slot back, and so does its worker number.
export const holdsSlot = (t: Pick<Task, "status">) => !isFinished(t);
export const isPaused = (t: Pick<Task, "status">) => t.status === "over-budget" || t.status === "limited";

const NEEDS_USER: TaskStatus[] = ["needs-decision", "blocked", "over-budget", "pr-open"];
// A worker that reports done and then closes has finished its part, so only a running worker closing looks like a crash.
export const needsUser = (t: Pick<Task, "status" | "workerClosed">) => NEEDS_USER.includes(t.status) || (!!t.workerClosed && t.status === "running");

// Foreman closed these workers' tabs itself, so their sessions are gone until a resume.
const CLOSED: TaskStatus[] = ["over-budget", "limited", "torn-down"];
export const tabOpen = (t: Pick<Task, "status" | "tab" | "workerClosed">) => !!t.tab && !t.workerClosed && !CLOSED.includes(t.status);
export const canHear = (t: Pick<Task, "status" | "tab" | "workerClosed">) => tabOpen(t) && !isFinished(t);

// Numbers go back into use once a task finishes, so the crew reads as W1 to W3 when three workers run at once.
export function nextWorker(tasks: Task[]): string {
  const busy = new Set(tasks.filter((t) => t.worker && holdsSlot(t)).map((t) => t.worker));
  let n = 1;
  while (busy.has(`W${n}`)) n++;
  return `W${n}`;
}

const PAUSED_AS: Record<PauseWhy, TaskStatus> = { budget: "over-budget", user: "over-budget", limit: "limited" };

// GitHub moves a closed PR back to open on a reopen, and a stacked PR merged into its parent's branch hasn't reached the task's base.
function prSeen(task: Task, state: string, base?: string): Partial<Task> {
  const closed = state === "CLOSED";
  return {
    ...(closed !== !!task.prClosed ? { prClosed: closed || undefined } : {}),
    ...(state === "MERGED" && base && base !== task.base && !task.mergedInto ? { mergedInto: base } : {}),
  };
}

export function next(task: Task, event: Event, now = new Date()): Partial<Task> {
  if (task.status === "torn-down") throw new Error(`${task.id} is torn down, so it can't be ${event.type}`);
  switch (event.type) {
    case "opened":
      return { tab: event.tab };
    case "reported":
      return event.report === "rebased" ? {} : { status: event.report };
    case "proposed":
    case "reviewed":
      return {};
    // A blocked worker that gets an answer is working again.
    case "messaged":
      return task.status === "blocked" || task.status === "needs-decision" ? { status: "running" } : {};
    case "owned":
      if (isFinished(task)) throw new Error(`${task.id} is ${task.status}, so it can't take more paths`);
      return { owns: [...new Set([...task.owns, ...event.paths])] };
    case "feedback":
      return { status: "running", revisions: (task.revisions ?? 0) + 1 };
    case "review-started":
      return { reviews: (task.reviews ?? 0) + 1 };
    case "pr-opened":
      return { status: "pr-open", pr: event.pr };
    // A worker's done report after a fix moves the task off pr-open, and the watcher only merges a pr-open task.
    case "pr-updated":
      return task.pr ? { status: "pr-open" } : {};
    case "pr-seen":
      return prSeen(task, event.state, event.base);
    case "merged":
      return { status: "merged", mergedAt: now.toISOString() };
    case "rebase-asked":
      return { rebaseAsked: event.onto };
    case "on-parent":
      return { parentSha: event.sha };
    case "unstacked":
      return { stackedOn: undefined, parentSha: undefined };
    case "worker-closed":
      return { workerClosed: true };
    case "paused": {
      const status = PAUSED_AS[event.why];
      if (task.status === status) return {};
      // A worker paused twice still resumes to what it was doing before the first pause.
      return isPaused(task) ? { status } : { status, pausedFrom: task.status, pausedAt: now.toISOString() };
    }
    case "resumed":
      return { tab: event.tab, ...(event.model !== undefined ? { model: event.model } : {}), status: task.pausedFrom ?? "running", pausedFrom: undefined, pausedAt: undefined, workerClosed: undefined };
    case "torn-down":
      return { status: "torn-down" };
  }
}

// What the orchestrator hears about, since the watcher wakes it for every line in a task's events.jsonl.
function told(event: Event): { type: EventType; note?: string; handover?: Handover } | undefined {
  switch (event.type) {
    case "reported":
      return { type: event.report, note: event.note, handover: event.handover };
    case "proposed":
      return { type: "proposed", note: `${event.decision} ${event.title}` };
    case "reviewed":
      return { type: "reviewed", note: event.note };
    case "worker-closed":
      return { type: "worker-closed" };
    default:
      return undefined;
  }
}

function logged(task: Task, event: Event): [RunWhat, string | undefined] | undefined {
  switch (event.type) {
    case "opened":
      return ["started", task.worker];
    case "pr-opened":
      return ["pr-opened", `#${event.pr}`];
    case "pr-updated":
      return ["pr-updated", task.pr ? `#${task.pr}` : undefined];
    case "merged":
      return ["merged", task.pr ? `#${task.pr}` : undefined];
    case "rebase-asked":
      return ["rebase-asked", event.onto.slice(0, 8)];
    case "paused":
      return [event.why === "budget" ? "stopped" : "paused", event.note];
    case "resumed":
      return [event.restarted ? "restarted" : "resumed", event.note];
    case "torn-down":
      return ["torn-down", event.note];
    default:
      return undefined;
  }
}

export function create(repo: Repo, task: Task): void {
  withTasks(repo, (tasks) => {
    if (tasks.some((t) => t.id === task.id)) throw new Error(`task ${task.id} already exists`);
    tasks.push(task);
  });
}

// Two running tasks never edit the same files, which is what lets their branches merge without conflicts.
function unclaimed(tasks: Task[], task: Task, paths: string[]): void {
  if (!paths.length) throw new Error("give at least one path");
  for (const other of tasks.filter((t) => t.id !== task.id && holdsSlot(t))) {
    const clash = other.owns.length ? shared(paths, other.owns) : paths;
    if (clash.length) throw new Error(`${other.id} owns ${clash.join(", ")}, so ${task.id} can't have ${clash.length === 1 ? "it" : "them"} until ${other.id} finishes`);
  }
}

// tasks.json is written first, so a watcher woken by the events.jsonl line reads the task as it now is.
export function transition(repo: Repo, id: string, event: Event, now = new Date()): Task {
  let late = false;
  const task = withTasks(repo, (tasks) => {
    const task = tasks.find((t) => t.id === id);
    if (!task) throw new Error(`no task ${id}`);
    if (task.status === "torn-down" && event.type === "reported") return (late = true), task;
    if (event.type === "owned") unclaimed(tasks, task, event.paths);
    return Object.assign(task, next(task, event, now));
  });
  if (late && event.type === "reported") {
    logRun(repo, id, "late-report", `${event.report}: ${event.note}`);
    throw new Error(`${id} was torn down, so Foreman didn't pass this report on. Stop working on ${id}`);
  }
  const line = told(event);
  if (line) appendEvent(repo, id, line.type, line.note, line.handover);
  const log = logged(task, event);
  if (log) logRun(repo, id, log[0], log[1]);
  return task;
}
