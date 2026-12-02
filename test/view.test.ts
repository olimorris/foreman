import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { gatherPane, renderPane } from "../src/pane.ts";
import { ensureForeman } from "../src/paths.ts";
import { recordBlocks, type PermissionBlock } from "../src/permissions.ts";
import type { Task } from "../src/state.ts";
import { statusView } from "../src/status.ts";
import { PLAIN } from "../src/style.ts";
import { groupView, stillCounts } from "../src/view.ts";
import { tempRepo } from "./helpers.ts";

const task = (id: string, status: Task["status"], extra: Partial<Task> = {}): Task =>
  ({ id, status, title: `feat: build ${id}`, branch: `foreman/${id}`, base: "main", worktree: `/w/${id}`, owns: [], socket: "", createdAt: "", ...extra });
const block = (task: string, extra: Partial<PermissionBlock> = {}): PermissionBlock =>
  ({ role: "worker", task, id: `b-${task}`, at: "", kind: "judged", tool: "Bash", action: "run", target: "gh run list", rule: "Bash(gh run list *)", ...extra });
const ids = (entries: { task: Task }[]) => entries.map((e) => e.task.id);

test("the view groups tasks by what they need from the user", () => {
  const tasks = [
    task("T1", "torn-down", { mergedAt: "x" }),
    task("T2", "running"),
    task("T3", "needs-decision"),
    task("T4", "pr-open", { pr: 4 }),
    task("T5", "done"),
    task("T6", "limited"),
    task("T7", "over-budget"),
    task("T8", "blocked"),
    task("T9", "merged"),
    task("T10", "running", { workerClosed: true }),
    task("T11", "done", { workerClosed: true }),
  ];
  const view = groupView(tasks.map((t) => ({ task: t })), [], [{ id: "T12", reason: "waits for T2 to merge", title: "tag chips" }]);
  expect(ids(view.needsYou)).toEqual(["T3", "T7", "T8", "T10"]);
  expect(ids(view.running)).toEqual(["T2", "T5", "T6", "T11"]);
  expect(ids(view.readyToMerge)).toEqual(["T4"]);
  expect(ids(view.finished)).toEqual(["T1", "T9"]);
  expect(view.waiting.map((w) => w.id)).toEqual(["T12"]);
});

test("the view lists unfinished tasks first, each group in the order the tasks were started", () => {
  const tasks = [task("T1", "merged"), task("T2", "running"), task("T3", "torn-down"), task("T4", "running"), task("T5", "blocked")];
  const view = groupView(tasks.map((t) => ({ task: t })), []);
  expect(ids(view.all)).toEqual(["T2", "T4", "T5", "T1", "T3"]);
  expect(ids(view.running)).toEqual(["T2", "T4"]);
  expect(ids(view.finished)).toEqual(["T1", "T3"]);
});

test("a permission block counts only while the session that hit it can still use the answer", () => {
  expect(stillCounts(block("T1", { role: "orchestrator", task: undefined }))).toBe(true);
  for (const status of ["running", "blocked", "needs-decision", "done", "limited"] as const) expect(stillCounts(block("T1"), task("T1", status))).toBe(true);
  for (const status of ["pr-open", "over-budget", "merged", "torn-down"] as const) expect(stillCounts(block("T1"), task("T1", status))).toBe(false);
  expect(stillCounts(block("T1"))).toBe(false);
  expect(stillCounts(block("T1"), task("T1", "running", { workerClosed: true }))).toBe(false);
  expect(stillCounts(block("T1", { role: "reviewer" }), task("T1", "done", { workerClosed: true }))).toBe(true);
});

test("a block that counts moves its task to Needs you, and one that doesn't is left off", () => {
  const tasks = [task("T1", "running"), task("T2", "pr-open"), task("T3", "running", { workerClosed: true }), task("T4", "done")];
  const blocks = [block("T1"), block("T2"), block("T3"), block("T4", { role: "reviewer" }), block("", { role: "orchestrator", task: undefined, id: "o1" })];
  const view = groupView(tasks.map((t) => ({ task: t })), blocks);
  expect(ids(view.needsYou)).toEqual(["T1", "T3", "T4"]);
  expect(view.needsYou.map((e) => e.blocks.length)).toEqual([1, 0, 1]);
  expect(ids(view.readyToMerge)).toEqual(["T2"]);
  expect(view.orchestrator.map((b) => b.id)).toEqual(["o1"]);
});

test("foreman status and the pane put the same tasks in the same sections", () => {
  const repo = tempRepo();
  ensureForeman(repo);
  writeFileSync(join(repo.foreman, "tasks.json"), JSON.stringify({ tasks: [
    task("T1", "torn-down", { mergedAt: "2026-11-20T10:00:00Z", pr: 3, worker: "W1" }),
    task("T2", "running", { worker: "W1" }),
    task("T3", "needs-decision", { worker: "W2" }),
    task("T4", "pr-open", { pr: 4, worker: "W3" }),
    task("T5", "running", { worker: "W4", workerClosed: true }),
    task("T6", "over-budget", { worker: "W5" }),
    task("T7", "done", { worker: "W6" }),
    task("T8", "running", { worker: "W7" }),
  ] }));
  recordBlocks(repo, [block("T5", { id: "x5" }), block("T6", { id: "x6" }), block("T8", { id: "x8", kind: "prompt" }), block("T4", { id: "x4", role: "reviewer" })]);

  const status = statusView(repo, PLAIN, true).split("\n");
  const pane = renderPane(gatherPane(repo), 100);
  const sectionsOf = (lines: string[], titles: string[], idAt: RegExp) => {
    const out: Record<string, string[]> = {};
    let at = "";
    for (const l of lines) {
      const title = titles.find((t) => l.trim().toLowerCase() === t.toLowerCase());
      if (title) (at = title), (out[at] = []);
      else if (at && idAt.test(l)) out[at]!.push(l.match(idAt)![1]!);
    }
    return out;
  };
  const shown = sectionsOf(status, ["Needs you", "In progress", "Ready to merge", "Finished"], /^ {2}(T\d+) /);
  const drawn = sectionsOf(pane, ["Needs you", "Working", "Ready to merge"], /^ (T\d+) /);
  expect(shown["Needs you"]).toEqual(["T3", "T5", "T6", "T8"]);
  expect(drawn["Needs you"]).toEqual(shown["Needs you"]!);
  expect(drawn["Working"]).toEqual(shown["In progress"]!);
  expect(drawn["Ready to merge"]).toEqual(shown["Ready to merge"]!);
  expect(pane.find((l) => l.startsWith("Merged:"))).toBe("Merged: T1 #3");
  expect(shown["Finished"]).toEqual(["T1"]);

  // A closed worker's block and an over-budget task's block no longer count in either.
  expect(status.find((l) => l.startsWith("  T5"))).toContain("working, worker closed");
  expect(status.join("\n")).not.toContain("blocked from running `gh run list` by auto mode");
  expect(pane.find((l) => l.startsWith(" T5"))).toContain("working, worker closed");
  expect(pane.find((l) => l.startsWith(" T6"))).toContain("stopped, over budget");
  expect(status.find((l) => l.startsWith("  T8"))).toContain("waiting at a permission prompt");
  expect(pane.find((l) => l.startsWith(" T8"))).toMatch(/\[Blocked\]$/);
});

test("an open PR the merge gate holds is under Needs you, and one held for its risk stays under Ready to merge", () => {
  const view = groupView([{ task: task("T1", "pr-open"), gate: ["held: check test failed"] }, { task: task("T2", "pr-open"), hold: "waits for you: risk high" }, { task: task("T3", "pr-open"), gate: [] }, { task: task("T4", "merged"), gate: ["held: check test failed"] }], []);
  expect(ids(view.needsYou)).toEqual(["T1"]);
  expect(ids(view.readyToMerge)).toEqual(["T2", "T3"]);
});
