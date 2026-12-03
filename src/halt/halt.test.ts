import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PrView } from "../automerge.ts";
import { saveConfig } from "../config.ts";
import { readEvents } from "../events.ts";
import { must } from "../exec.ts";
import { outlook } from "../outlook.ts";
import { ensureForeman, type Repo } from "../paths.ts";
import type { Proc } from "../procs.ts";
import { runReview, startReview } from "../review.ts";
import { settingLines } from "../status.ts";
import { spawn, workerLaunch } from "../spawn.ts";
import { findTask, withTasks, type Task } from "../state.ts";
import { fakeTerminal, tempRepo, writeRound } from "../../test/helpers.ts";
import { halt, haltLines, haltOff, loadHalt, mergeRefusal, resumeAfterHalt, reviewTree, startRefusal } from "./index.ts";
import { haltFile } from "./state.ts";

const tab = (window: string) => ({ session: "s", window, pane: window });

function runWith(tasks: Partial<Task>[]): Repo {
  const repo = tempRepo();
  ensureForeman(repo);
  withTasks(repo, (ts) => ts.push(...tasks.map((t) => ({ id: "T1", status: "running" as const, branch: `foreman/${t.id}`, base: "main", worktree: repo.root, owns: ["src/"], socket: `/nowhere/${t.id}.sock`, createdAt: "", ...t }))));
  return repo;
}

describe("foreman halt", () => {
  test("stops the orchestrator, every worker and every review, and keeps the tasks to carry on", () => {
    const repo = runWith([{ id: "T1", tab: tab("w1") }, { id: "T2", status: "done", reviews: 2 }, { id: "T3", status: "merged", tab: tab("w3") }]);
    const term = fakeTerminal();
    const stopped: number[][] = [];
    const h = halt(repo, term, { stopOrchestrator: () => true, reviewers: () => new Map([["T2", [501, 502]]]), stop: (pids) => (stopped.push(pids), []) });
    expect(h).toEqual({ orchestrator: true, workers: ["T1"], pane: false, reviews: ["T2"] });
    expect(stopped).toEqual([[501, 502]]);
    expect(term.closed).toEqual(["w1"]);
    expect(findTask(repo, "T1").status).toBe("running");
    expect(findTask(repo, "T2")).toMatchObject({ status: "done", reviews: 2 });
    expect(readEvents(repo, "T2").at(-1)).toMatchObject({ type: "reviewed", note: "round 2 was stopped by foreman halt before a verdict, so call review again" });
    expect(loadHalt(repo)?.resumedAt).toBeUndefined();
  });

  test("never edits .foreman/config.json", () => {
    const repo = runWith([]);
    saveConfig(repo, { autonomy: { merging: { maxRisk: "high" } } });
    const before = readFileSync(join(repo.foreman, "config.json"), "utf8");
    halt(repo, fakeTerminal(), { stopOrchestrator: () => false, reviewers: () => new Map() });
    expect(readFileSync(join(repo.foreman, "config.json"), "utf8")).toBe(before);
  });

  test("says what it stopped, and how to carry on and merge again", () => {
    const repo = runWith([]);
    expect(haltLines(repo, { orchestrator: true, workers: ["T1"], pane: true, reviews: ["T2"] })).toEqual([
      `Halted Foreman in ${repo.root}: stopped the orchestrator, the workers for T1, the reviews of T2, the status pane.`,
      "Nothing starts and nothing merges now. Every worktree, branch and task is still there.",
      "Run foreman up to carry on. Merging stays off until you run foreman halt --off.",
    ]);
    expect(haltLines(repo, { orchestrator: false, workers: [], pane: false, reviews: [] })[0]).toBe(`Halted Foreman in ${repo.root}. Nothing was running.`);
  });

  test("finds a review by its foreman review-run command and everything under it, and nothing else", () => {
    const p = (pid: number, ppid: number, command: string): Proc => ({ pid, ppid, cpuMs: 0, ageMs: 0, command });
    const procs = [p(10, 1, "bun /f/src/cli.ts review-run T1"), p(11, 10, "claude -p --output-format json"), p(12, 11, "node mcp"), p(20, 1, "-fish"), p(30, 1, "bun /f/src/cli.ts review-run T12")];
    expect(reviewTree(procs, "T1")).toEqual([10, 11, 12]);
    expect(reviewTree(procs, "T2")).toEqual([]);
  });
});

describe("while halted", () => {
  const halted = () => {
    const repo = runWith([{ id: "T1", status: "done" }]);
    halt(repo, fakeTerminal(), { stopOrchestrator: () => false, reviewers: () => new Map() });
    return repo;
  };

  test("no task starts, and nothing is created for it", () => {
    const repo = halted();
    const term = fakeTerminal();
    expect(() => spawn(repo, { id: "T9", owns: ["src/"], brief: "/nowhere/brief.md", base: "main", session: "s" }, term)).toThrow("Foreman is halted");
    expect(term.labels).toEqual([]);
    expect(existsSync(join(repo.foreman, "tasks", "T9"))).toBe(false);
  });

  test("no worker resumes or restarts, since every one launches through workerLaunch", () => {
    const repo = halted();
    expect(() => workerLaunch(findTask(repo, "T1"), fakeTerminal(), "go")).toThrow("Foreman is halted");
  });

  test("no review opens or runs, and no round is counted", async () => {
    const repo = halted();
    const term = fakeTerminal();
    expect(() => startReview(repo, "T1", term)).toThrow("Foreman is halted");
    expect(term.labels).toEqual([]);
    let ran = false;
    expect(await runReview(repo, "T1", { reviewer: () => ((ran = true), { code: 0, stdout: "", stderr: "" }), say: () => {} })).toStartWith("didn't start round 1: Foreman is halted");
    expect(ran).toBe(false);
    expect(findTask(repo, "T1").reviews).toBeUndefined();
  });

  test("foreman status and the pane say so", () => {
    const repo = halted();
    expect(settingLines(repo)[0]!.line).toStartWith("Halted since");
    resumeAfterHalt(repo);
    expect(settingLines(repo)[0]!.line).toStartWith("Merging is off since foreman halt");
  });

  test("a halt file Foreman can't read still halts", () => {
    const repo = runWith([]);
    writeFileSync(haltFile(repo), "not json");
    expect(startRefusal(repo, "start T1")).toContain("Foreman is halted");
    expect(mergeRefusal(repo)).toContain("foreman halt --off");
  });
});

describe("merging after a halt", () => {
  const pr: PrView = { state: "OPEN", base: "main", head: "foreman/T1", sha: "foreman/T1", checks: [{ name: "test", state: "pass" }], required: ["test"] };

  function approved(): { repo: Repo; task: Task } {
    const repo = runWith([{ id: "T1", status: "pr-open", pr: 41, reviews: 1 }]);
    saveConfig(repo, { autonomy: { merging: { maxRisk: "low" } } });
    must(["git", "-C", repo.root, "branch", "foreman/T1"]);
    writeRound(repo, "T1", 1, { verdict: { verdict: "approve", summary: "", issues: [], risk: "low", risk_note: "", breaking: false, breaking_note: "", decisions_touched: [] } });
    const baseline = join(repo.foreman, "baseline");
    mkdirSync(baseline, { recursive: true });
    writeFileSync(join(baseline, "result.json"), JSON.stringify({ base: "main", runs: [{ code: 0 }] }));
    return { repo, task: findTask(repo, "T1") };
  }

  test("stays off after foreman up until foreman halt --off, and starts work again on up", () => {
    const { repo, task } = approved();
    expect(outlook(repo, task, pr)).toEqual({ state: "merge" });
    halt(repo, fakeTerminal(), { stopOrchestrator: () => false, reviewers: () => new Map() });
    expect(outlook(repo, task, pr)).toEqual({ state: "ineligible" });

    expect(resumeAfterHalt(repo)).toEqual(["Carrying on after foreman halt. Merging stays off until you run foreman halt --off, and you merge every PR until then."]);
    expect(startRefusal(repo, "start T2")).toBeUndefined();
    expect(() => workerLaunch(task, fakeTerminal(), "go")).not.toThrow();
    expect(outlook(repo, task, pr)).toEqual({ state: "ineligible" });
    expect(mergeRefusal(repo)).toContain("foreman halt --off");

    expect(haltOff(repo)).toStartWith("Merging is back on");
    expect(outlook(repo, task, pr)).toEqual({ state: "merge" });
    expect(haltOff(repo)).toStartWith("Foreman isn't halted");
  });

  test("a second halt after up stops starts again", () => {
    const repo = runWith([]);
    halt(repo, fakeTerminal(), { stopOrchestrator: () => false, reviewers: () => new Map() });
    resumeAfterHalt(repo);
    halt(repo, fakeTerminal(), { stopOrchestrator: () => false, reviewers: () => new Map() });
    expect(startRefusal(repo, "start T1")).toContain("Foreman is halted");
  });

  test("foreman up without a halt says nothing and writes nothing", () => {
    const repo = runWith([]);
    expect(resumeAfterHalt(repo)).toEqual([]);
    expect(existsSync(haltFile(repo))).toBe(false);
  });
});
