import { expect, test } from "bun:test";
import { renderPane, type PaneInput, type PaneTask } from "../src/pane.ts";
import type { PermissionBlock } from "../src/permissions.ts";
import type { Task } from "../src/state.ts";
import { groupView, type WaitingTask } from "../src/view.ts";

const NOW = Date.parse("2026-11-25T08:40:00Z");
const ago = (min: number) => NOW - min * 60_000;
const at = (min: number) => new Date(ago(min)).toISOString();

const task = (id: string, status: Task["status"], extra: Partial<Task> = {}): Task =>
  ({ id, status, branch: `foreman/${id}`, base: "main", worktree: `/w/${id}`, owns: [], socket: "", createdAt: at(60), ...extra });
type Item = Omit<PaneTask, "blocks">;
type Fixture = Omit<PaneInput, "view"> & { tasks: Item[]; waiting: WaitingTask[]; blocks?: PermissionBlock[] };
const row = (t: Task, extra: Partial<Item> = {}): Item => ({ task: t, title: `build ${t.id.toLowerCase()}`, spent: 1.5, ...extra });
const render = ({ tasks, waiting, blocks = [], ...rest }: Fixture, width: number, colour?: boolean, height?: number) =>
  renderPane({ ...rest, view: groupView(tasks, blocks, waiting) }, width, colour, height);

export const sample: Fixture = {
  name: "notes", plan: "Tags and search", deadline: "Friday", approved: true, armed: true, now: NOW, stallMs: 20 * 60_000,
  spent: 12.4, limit: 40, maxWorkers: 4,
  tasks: [
    row(task("T1", "torn-down", { mergedAt: at(30), pr: 4, worker: "W1" })),
    row(task("T2", "running", { worker: "W1" }), { title: "filter notes by tag", activity: { what: "$ bun test", since: ago(3), idle: false } }),
    row(task("T3", "running", { worker: "W2" }), { title: "search notes as you type", activity: { what: "waiting", since: ago(25), idle: true } }),
    row(task("T4", "needs-decision", { worker: "W3" }), { title: "export notes as JSON", note: "Should exports include archived notes?" }),
    row(task("T5", "pr-open", { pr: 7 }), { title: "show tag colours", risk: "medium" }),
  ],
  waiting: [{ id: "T6", reason: "waits for T2 to merge", title: "tag suggestions" }],
  recent: [{ at: ago(1), text: "T5 finished: tag colours on the list" }],
  decisions: [{ id: "D-2", title: "Tag names are lowercase", by: "T2" }],
};

test("the pane puts what needs the user first, then the crew, PRs and what's waiting", () => {
  const lines = render(sample, 60);
  const find = (s: string) => lines.findIndex((l) => l.includes(s));
  expect(lines[0]).toMatch(/^FOREMAN  notes +\d\d:\d\d$/);
  expect(lines).toContain("$12.40 of $40.00 spent · 4 of 4 slots · watcher on");
  const order = ["NEEDS YOU", "T4", "Should exports include archived notes?", "D-2", "WORKING", "filter notes by tag", "$ bun test", "search notes as you type", "idle", "READY TO MERGE", "#7 risk medium", "UP NEXT", "waits for T2 to merge", "Merged: T1 #4", "RECENT"];
  const at = order.map(find);
  expect(at.every((n) => n >= 0)).toBe(true);
  expect([...at].sort((a, b) => a - b)).toEqual(at);
});

test("every line fits the pane, and a worker quiet past the stall time shows red", () => {
  for (const width of [40, 60, 90]) for (const l of render(sample, width)) expect(l.length).toBeLessThanOrEqual(width);
  const quiet = render(sample, 60, true).find((l) => l.includes("idle"))!;
  expect(quiet).toContain("\x1b[31midle");
});

test("a running task whose worker tab has closed moves to Needs you, and a done one stays in Working with the note", () => {
  const closed = { ...sample, tasks: [...sample.tasks.map((t) => (t.task.id === "T2" ? { ...t, task: { ...t.task, workerClosed: true } } : t)), row(task("T7", "done", { workerClosed: true }), { title: "tag chips" })] };
  const lines = render(closed, 80);
  const t2 = lines.findIndex((l) => l.includes("filter notes by tag"));
  expect(t2).toBeLessThan(lines.indexOf("WORKING"));
  expect(lines[t2]).toContain("working, worker closed");
  const t7 = lines.findIndex((l) => l.includes("tag chips"));
  expect(t7).toBeGreaterThan(lines.indexOf("WORKING"));
  expect(lines[t7 + 1]).toContain("in review, round 1, worker closed");
});

test("while the account waits for its usage limit, the pane says when work resumes and which workers are paused", () => {
  const waiting: Fixture = {
    ...sample,
    usageLimit: { since: ago(10), resetsAt: Date.parse("2026-11-25T10:15:00Z"), by: "T2", paused: ["T2"], announced: true },
    tasks: [row(task("T2", "limited", { worker: "W1" }), { title: "filter notes by tag" }), row(task("T6", "done", { worker: "W2" }), { title: "tag colours" })],
  };
  const lines = render(waiting, 60);
  expect(lines.some((l) => /^Usage limit reached · work resumes at \d\d:\d\d$/.test(l))).toBe(true);
  expect(lines[lines.findIndex((l) => l.includes("filter notes by tag")) + 1]).toContain("paused until the usage limit resets");
  expect(lines[lines.findIndex((l) => l.includes("tag colours")) + 1]).toContain("review waits for the usage limit");
});

test("open permission blocks move their task to Needs you, the orchestrator with what was blocked and a worker as one [Blocked] line", () => {
  const blocks: PermissionBlock[] = [
    { role: "worker", task: "T2", worker: "W1", id: "x1", at: at(2), kind: "prompt", tool: "Bash", action: "run", target: "gh pr merge 41", rule: "Bash(gh pr merge *)" },
    { role: "orchestrator", id: "o1", at: at(1), kind: "judged", tool: "Bash", action: "run", target: "gh run list", rule: "Bash(gh run list *)" },
  ];
  const lines = render({ ...sample, blocks }, 90);
  const find = (s: string) => lines.findIndex((l) => l.includes(s));
  expect(find("The orchestrator")).toBe(find("NEEDS YOU") + 1);
  expect(lines[find("The orchestrator")]).toMatch(/needs a permission$/);
  expect(lines[find("The orchestrator") + 2]).toContain("allow it with Bash(gh run list *)");
  expect(lines[find("filter notes by tag")]).toMatch(/\[Blocked\]$/);
  expect(lines[find("filter notes by tag") + 1]).not.toMatch(/^ {5,}\S/);
  expect(find("filter notes by tag")).toBeLessThan(find("WORKING"));
  for (const l of render({ ...sample, blocks }, 40)) expect(l.length).toBeLessThanOrEqual(40);
});

test("a blocked task shows one [Blocked] line without its note", () => {
  const blocked = { ...sample, tasks: [row(task("T2", "blocked", { worker: "W1" }), { title: "filter notes by tag", note: "needs the API key" })] };
  const lines = render(blocked, 60);
  const at = lines.findIndex((l) => l.includes("filter notes by tag"));
  expect(lines[at]).toMatch(/\[Blocked\]$/);
  expect(lines.join("\n")).not.toContain("needs the API key");
});

test("a long task id keeps a space before the worker number", () => {
  const long = { ...sample, tasks: [row(task("up-exit", "blocked", { worker: "W1" }), { title: "close tabs" }), row(task("up-tab-name", "blocked", { worker: "W2" }), { title: "name tabs" })], waiting: [] };
  const lines = render(long, 60);
  expect(lines.find((l) => l.includes("close tabs"))).toMatch(/^ up-exit +W1 +close tabs/);
  expect(lines.find((l) => l.includes("name tabs"))).toMatch(/^ up-tab-name +W2 +name tabs/);
  for (const l of render(long, 40)) expect(l.length).toBeLessThanOrEqual(40);
});

const crew: Fixture = {
  ...sample,
  tasks: [row(task("T2", "running", { worker: "W1" }), { title: "filter notes by tag", activity: { what: "$ bun test", since: ago(3), idle: false } })],
  waiting: [
    { id: "T3", reason: "waits for T2 to merge", title: "tag suggestions" },
    { id: "T4", reason: "shares paths with T2", title: "rename tags" },
  ],
  recent: [],
  decisions: [],
};

test("tasks that haven't started show under Up next in the order they'd start, each with its title and why it waits", () => {
  const lines = render(crew, 60);
  const up = lines.indexOf("UP NEXT");
  expect(up).toBeGreaterThan(lines.indexOf("WORKING"));
  expect(lines[up + 1]).toMatch(/^ T3 +tag suggestions +waits for T2 to merge$/);
  expect(lines[up + 2]).toMatch(/^ T4 +rename tags +shares paths with T2$/);
  for (const width of [30, 40]) for (const l of render(crew, width)) expect(l.length).toBeLessThanOrEqual(width);
});

test("with nothing waiting, the pane has no Up next section", () => {
  expect(render({ ...crew, waiting: [] }, 60)).not.toContain("UP NEXT");
});

test("a short pane keeps the Up next rows that fit and counts the rest", () => {
  const many = { ...crew, waiting: Array.from({ length: 8 }, (_, i) => ({ id: `T${i + 3}`, reason: "all 4 worker slots are busy", title: `task ${i + 3}` })) };
  const lines = render(many, 60, false, 14);
  expect(lines.length).toBeLessThanOrEqual(14);
  expect(lines.at(-1)).toBe(" +5 more");
  expect(lines.filter((l) => l.includes("all 4 worker slots are busy"))).toHaveLength(3);
  expect(render(many, 60).filter((l) => l.includes("all 4 worker slots are busy"))).toHaveLength(8);
});

test("an open PR that the merging level leaves with the user for its risk says so under Ready to merge", () => {
  const held = { ...sample, tasks: [row(task("T5", "pr-open", { pr: 7 }), { title: "show tag colours", risk: "medium", hold: "waits for you: risk medium is above merging 2, where Foreman merges low-risk PRs" })] };
  const lines = render(held, 100);
  const at = lines.findIndex((l) => l.includes("#7 risk medium"));
  expect(lines[at - 1]).toContain("READY TO MERGE");
  expect(lines[at + 1]).toMatch(/^ +waits for you: risk medium is above merging 2, where Foreman merges low-risk PRs$/);
});

test("an open PR that touches a protected path says so under Ready to merge", () => {
  const held = { ...sample, tasks: [row(task("T5", "pr-open", { pr: 7 }), { title: "add a migration", risk: "low", hold: "waits for you: touches protected paths migrations/1.sql" })] };
  const lines = render(held, 60);
  const at = lines.findIndex((l) => l.includes("#7 risk low"));
  expect(lines[at - 1]).toContain("READY TO MERGE");
  expect(lines[at + 1]).toMatch(/^ +waits for you: touches protected paths migrations\/1\.sql$/);
});

test("the pane shows the check-in levels under the run's facts, and a bad setting in red", () => {
  const settings = [{ line: "Merging 3: you merge every PR" }, { line: "checkIns.decisions in .foreman/config.json must be 0, 1, 2 or 3, not 9", bad: true as const }];
  const lines = render({ ...sample, settings }, 60, true);
  const facts = lines.findIndex((l) => l.includes("slots"));
  expect(lines[facts + 1]).toBe("\x1b[2mMerging 3: you merge every PR\x1b[0m");
  expect(lines[facts + 2]).toStartWith("\x1b[31mcheckIns.decisions");
  for (const l of render({ ...sample, settings }, 40)) expect(l.length).toBeLessThanOrEqual(40);
});
