import { expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { downLines, downRepo, listLines, repoRun } from "../src/down.ts";
import { paneFile } from "../src/pane.ts";
import { ensureForeman, type Repo } from "../src/paths.ts";
import type { Task } from "../src/state.ts";
import type { Tab } from "../src/terminal.ts";
import { fakeTerminal, tempRepo } from "./helpers.ts";

const tab = (window: string): Tab => ({ session: "s", window, pane: window });

function task(id: string, status: Task["status"], extra: Partial<Task> = {}): Task {
  return { id, status, branch: `foreman/${id}`, base: "main", worktree: `/nowhere/${id}`, owns: [], socket: `/nowhere/${id}.sock`, createdAt: "2026-11-29T10:00:00Z", ...extra };
}

function runWith(tasks: Task[]): Repo {
  const repo = tempRepo();
  ensureForeman(repo);
  writeFileSync(join(repo.foreman, "tasks.json"), JSON.stringify({ tasks }));
  return repo;
}

test("foreman list counts running workers and the tasks still in flight", () => {
  const repo = runWith([task("T1", "running", { tab: tab("w1") }), task("T2", "pr-open"), task("T3", "merged", { tab: tab("w3") })]);
  const run = repoRun({ root: repo.root, startedAt: "" }, fakeTerminal(), () => true);
  expect(run).toMatchObject({ running: true, workers: 1, inFlight: 2, spent: 0, limit: 50 });
});

test("without the repo's terminal, no worker counts as running", () => {
  const repo = runWith([task("T1", "running", { tab: tab("w1") })]);
  expect(repoRun({ root: repo.root, startedAt: "" }, undefined, () => false)).toMatchObject({ running: false, workers: 0, inFlight: 1 });
});

test("foreman list prints each repo's name and path, then how its run is doing", () => {
  const lines = listLines([
    { name: "app", root: "/code/app", running: true, workers: 2, inFlight: 3, spent: 4.5, limit: 50 },
    { name: "website", root: "/code/website", running: false, workers: 0, inFlight: 1, spent: 0 },
  ]);
  expect(lines).toEqual([
    "app      /code/app\n         orchestrator running · 2 workers running · 3 tasks in flight · $4.50 of $50.00 spent",
    "website  /code/website\n         orchestrator stopped · 0 workers running · 1 task in flight · $0.00 spent",
  ]);
  expect(listLines([])[0]).toContain("foreman up");
});

test("foreman down closes the orchestrator, every open worker and the status pane, and keeps the tasks", () => {
  const repo = runWith([task("T1", "running", { tab: tab("w1") }), task("T2", "pr-open"), task("T3", "merged", { tab: tab("w3") })]);
  writeFileSync(paneFile(repo), JSON.stringify(tab("pane")));
  const term = fakeTerminal();
  let stopped = false;
  const down = downRepo(repo, term, () => (stopped = true));
  expect(stopped).toBe(true);
  expect(down).toEqual({ orchestrator: true, workers: ["T1"], pane: true });
  expect(term.closed).toEqual(["w1", "pane"]);
  expect(existsSync(paneFile(repo))).toBe(false);
  const saved = JSON.parse(readFileSync(join(repo.foreman, "tasks.json"), "utf8")).tasks;
  expect(saved.map((t: Task) => [t.id, t.status])).toEqual([["T1", "running"], ["T2", "pr-open"], ["T3", "merged"]]);
});

test("foreman down says what it closed and that the run can carry on", () => {
  const repo = runWith([]);
  expect(downLines(repo, { orchestrator: true, workers: ["T1", "T2"], pane: true })).toEqual([
    `Stopped Foreman in ${repo.root}: closed the orchestrator, the workers for T1, T2, the status pane.`,
    "Every worktree, branch and task is still there. Run foreman up in that repo to carry on, and the orchestrator can resume the workers.",
  ]);
  expect(downLines(repo, { orchestrator: false, workers: [], pane: false })[0]).toBe(`Foreman wasn't running in ${repo.root}, so there was nothing to stop.`);
});
