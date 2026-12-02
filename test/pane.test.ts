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
  decisions: [{ id: "D2", title: "Tag names are lowercase", by: "T2" }],
};

test("the pane puts what needs the user first, then the crew, PRs and what's waiting", () => {
  const lines = render(sample, 60);
  const find = (s: string) => lines.findIndex((l) => l.includes(s));
  expect(lines[0]).toMatch(/^FOREMAN  notes +\d\d:\d\d$/);
  expect(lines[1]).toMatch(/^Tags and search +\(Friday\)$/);
  expect(lines[2]).toBe("$12.40 of $40.00 · 4/4 workers");
  const order = ["NEEDS YOU", "T4", "Should exports include archived notes?", "D2", "WORKING", "filter notes by tag", "$ bun test", "search notes as you type", "idle", "READY TO MERGE", "#7 risk medium", "UP NEXT", "waits for T2 to merge", "Merged: T1 #4", "RECENT"];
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
  expect(lines.at(-1)).toBe(" +4 more");
  expect(lines.filter((l) => l.includes("all 4 worker slots are busy"))).toHaveLength(4);
  expect(render(many, 60).filter((l) => l.includes("all 4 worker slots are busy"))).toHaveLength(8);
});

test("an open PR that autonomy.merging.maxRisk leaves with the user for its risk says so under Ready to merge", () => {
  const held = { ...sample, tasks: [row(task("T5", "pr-open", { pr: 7 }), { title: "show tag colours", risk: "medium", hold: 'waits for you: risk medium is above maxRisk "low", where Foreman merges low-risk PRs' })] };
  const lines = render(held, 100);
  const at = lines.findIndex((l) => l.includes("#7 risk medium"));
  expect(lines[at - 1]).toContain("READY TO MERGE");
  expect(lines[at + 1]).toMatch(/^ +waits for you: risk medium is above maxRisk "low", where Foreman merges low-risk PRs$/);
});

test("an open PR that touches a protected path says so under Ready to merge", () => {
  const held = { ...sample, tasks: [row(task("T5", "pr-open", { pr: 7 }), { title: "add a migration", risk: "low", hold: "waits for you: touches protected paths migrations/1.sql" })] };
  const lines = render(held, 60);
  const at = lines.findIndex((l) => l.includes("#7 risk low"));
  expect(lines[at - 1]).toContain("READY TO MERGE");
  expect(lines[at + 1]).toMatch(/^ +waits for you: touches protected paths migrations\/1\.sql$/);
});

test("the pane's top reads the plan with its deadline at the right, then the spend with the overage and the workers", () => {
  const lines = render({ ...sample, plan: "doctor checks the config", deadline: "5 AM", spent: 19.52, limit: 100, overage: "25%", maxWorkers: 3, tasks: sample.tasks.slice(0, 2) }, 62);
  expect(lines[1]).toBe(`doctor checks the config${" ".repeat(32)}(5 AM)`);
  expect(lines[2]).toBe("$19.52 of $100.00 (25% overage) · 1/3 workers");
  expect(render({ ...sample, overage: "$5" }, 60)[2]).toBe("$12.40 of $40.00 ($5 overage) · 4/4 workers");
  expect(render({ ...sample, limit: undefined, overage: "25%" }, 60)[2]).toBe("$12.40 spent · 4/4 workers");
});

test("a plan with no deadline shows nothing for it", () => {
  for (const deadline of [undefined, "none given", "None", "n/a"]) expect(render({ ...sample, deadline }, 60)[1]).toBe("Tags and search");
});

test("the pane says nothing about a running watcher, and ends the spend line with watcher off in red while it's off", () => {
  expect(render(sample, 60).join("\n")).not.toContain("watcher");
  expect(render({ ...sample, armed: false }, 60, true)[2]).toBe("\x1b[2m$12.40 of $40.00 · 4/4 workers\x1b[0m\x1b[31m · watcher off\x1b[0m");
});

test("a setting the user has to fix shows in red under the spend line", () => {
  const settings = [{ line: 'autonomy.decisions in .foreman/config.json must be "none", "breaking", "visible" or "all", not 9' }];
  const lines = render({ ...sample, settings }, 60, true);
  expect(lines[3]).toStartWith("\x1b[31mautonomy.decisions");
  for (const l of render({ ...sample, settings }, 40)) expect(l.length).toBeLessThanOrEqual(40);
});

test("a PR the merge gate holds shows under Needs you with every reason, and not under Ready to merge", () => {
  const gate = ["held: the base branch has no required checks on GitHub", "held: check test failed"];
  const lines = render({ ...sample, tasks: [row(task("T5", "pr-open", { pr: 7 }), { title: "show tag colours", risk: "low", gate })] }, 100);
  const at = lines.findIndex((l) => l.includes("#7 risk low"));
  expect(lines[at - 1]).toContain("NEEDS YOU");
  expect(lines.slice(at + 1, at + 3).map((l) => l.trim())).toEqual(gate);
  expect(lines.join("\n")).not.toContain("READY TO MERGE");
});
