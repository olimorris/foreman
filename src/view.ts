import { plainTitle } from "./brief.ts";
import { isFinished, needsUser } from "./lifecycle.ts";
import { gateLines, holdLine, holdOn, outlook } from "./outlook.ts";
import type { Repo } from "./paths.ts";
import { openBlocks, type PermissionBlock } from "./permissions.ts";
import { loadPlan, maxWorkers, readyTasks, stackable, type Waiting } from "./plan.ts";
import { loadTasks, type Task, type TaskStatus } from "./state.ts";
import { heldDecisions, seenPr, type HeldDecisions } from "./watch.ts";

export type Entry = { task: Task; blocks: PermissionBlock[]; hold?: string; gate?: string[] };
export type WaitingTask = Waiting & { title: string };

export type View<E extends Entry = Entry> = {
  all: E[];
  orchestrator: PermissionBlock[];
  needsYou: E[];
  heldDecisions: HeldDecisions[];
  running: E[];
  readyToMerge: E[];
  waiting: WaitingTask[];
  finished: E[];
};

// The same statuses the watcher keeps blocks open for, so status and the pane never show a block the next pass will close.
const LIVE: TaskStatus[] = ["running", "blocked", "needs-decision", "done", "limited"];

// A worker's prompt goes with its tab, so once the worker closes, the user's next step is resuming it, not answering the prompt.
export function stillCounts(b: PermissionBlock, task?: Task): boolean {
  if (b.role === "orchestrator") return true;
  if (!task || !LIVE.includes(task.status)) return false;
  return b.role !== "worker" || !task.workerClosed;
}

// A worker whose call was refused carries on with other work, so it's the label that says the task needs the user.
export function permissionLabel(blocks: PermissionBlock[]): string {
  if (blocks.some((b) => b.kind === "prompt")) return "waiting at a permission prompt";
  if (blocks.every((b) => b.kind === "will-ask")) return "will ask for a permission";
  if (blocks.every((b) => b.kind === "will-refuse")) return "owns a path it can't edit";
  return "needs a permission";
}

export function groupView<X extends { task: Task; hold?: string; gate?: string[] }>(items: X[], blocks: PermissionBlock[], waiting: WaitingTask[] = [], held: HeldDecisions[] = []): View<X & Entry> {
  const ordered = [...items.filter((i) => !isFinished(i.task)), ...items.filter((i) => isFinished(i.task))];
  const all = ordered.map((i) => ({ ...i, blocks: blocks.filter((b) => b.task === i.task.id && stillCounts(b, i.task)) }));
  // An open PR has its own section unless the merge gate holds it, so it isn't listed twice.
  const needsYou = (e: Entry) => !isFinished(e.task) && ((needsUser(e.task) && e.task.status !== "pr-open") || e.blocks.length > 0 || !!e.gate?.length);
  return {
    all,
    orchestrator: blocks.filter((b) => b.role === "orchestrator"),
    needsYou: all.filter(needsYou),
    heldDecisions: held,
    running: all.filter((e) => !isFinished(e.task) && !needsYou(e) && e.task.status !== "pr-open"),
    readyToMerge: all.filter((e) => e.task.status === "pr-open" && !needsYou(e)),
    waiting,
    finished: all.filter((e) => isFinished(e.task)),
  };
}

export function loadView<X extends object = {}>(repo: Repo, extra: (t: Task) => X = () => ({}) as X, blocks: PermissionBlock[] = openBlocks(repo)): View<X & Entry> {
  const tasks = loadTasks(repo);
  const plan = loadPlan(repo);
  const items = tasks.map((task) => {
    const merging = task.status === "pr-open" ? outlook(repo, task, task.pr ? seenPr(repo, task.pr) : undefined) : undefined;
    const held = merging && holdOn(merging);
    const gate = merging ? gateLines(merging) : [];
    return { ...extra(task), task, ...(held ? { hold: holdLine(held) } : {}), ...(gate.length ? { gate } : {}) };
  });
  const waiting = plan?.approvedAt
    ? readyTasks(plan, tasks, maxWorkers(repo), stackable(repo)).waiting.map((w) => ({ ...w, title: plainTitle(plan.tasks.find((t) => t.id === w.id)?.title ?? "") }))
    : [];
  return groupView(items, blocks, waiting, heldDecisions(repo));
}
