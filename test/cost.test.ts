import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { saveConfig } from "../src/config.ts";
import { budgetLeft, budgetLine, overBudget, planSpend, resetBudget, setBudget, taskCost, usd } from "../src/cost.ts";
import { loadConfig } from "../src/config.ts";
import { recordSession, sessionsFile } from "../src/sessions.ts";
import { transcriptDir } from "../src/agents/claude/history.ts";
import { budgetOverview } from "../src/overview.ts";
import { loadPlan, planPath, type Plan } from "../src/plan.ts";
import type { Repo } from "../src/paths.ts";
import { loadTasks, type Task } from "../src/state.ts";
import { writeJson } from "../src/store.ts";
import { tempRepo, writeRound } from "./helpers.ts";

process.env.CLAUDE_CONFIG_DIR = mkdtempSync(join(tmpdir(), "foreman-claude-"));

test("overBudget alerts once per limit, and again after the limit is raised", () => {
  const costs = [{ id: "T1", worker: 6, review: 0.5, total: 6.5, unpriced: [] }];
  const first = overBudget(costs, 6.5, { perTask: 5, plan: 6 }, {});
  expect(first.reasons).toEqual(["over-budget T1: $6.50 of $5.00", "over-budget plan: $6.50 of $6.00"]);
  expect(overBudget(costs, 6.5, { perTask: 5, plan: 6 }, first.alerted).reasons).toEqual([]);
  expect(overBudget(costs, 6.5, { perTask: 5, plan: 6, tasks: { T1: 6 } }, first.alerted).reasons).toEqual(["over-budget T1: $6.50 of $6.00"]);
});

test("overBudget names every task to stop on every pass, and every task once the plan is over", () => {
  const costs = [{ id: "T1", worker: 6, review: 0, total: 6, unpriced: [] }, { id: "T2", worker: 1, review: 0, total: 1, unpriced: [] }];
  const first = overBudget(costs, 7, { perTask: 5, plan: 40 }, {});
  expect(first.stop).toEqual(["T1"]);
  expect(overBudget(costs, 7, { perTask: 5, plan: 40 }, first.alerted).stop).toEqual(["T1"]);
  expect(overBudget(costs, 7, { perTask: 5, plan: 6 }, {}).stop).toEqual(["T1", "T2"]);
});

test("overBudget stops a task at its limit plus the overage, a bad overage counts as none, and a changed overage alerts again", () => {
  const costs = [{ id: "T1", worker: 6, review: 0, total: 6, unpriced: [] }];
  expect(overBudget(costs, 6, { perTask: 5, overage: "$1" }, {}).stop).toEqual([]);
  expect(overBudget(costs, 6, { perTask: 5, overage: "10%" }, {}).reasons).toEqual(["over-budget T1: $6.00 of its $5.00 limit plus $0.50 overage"]);
  expect(overBudget(costs, 6, { perTask: 5, overage: "lots" }, {}).reasons).toEqual(["over-budget T1: $6.00 of $5.00"]);
  const first = overBudget(costs, 6, { perTask: 5, overage: "$0.50" }, {});
  expect(overBudget(costs, 6, { perTask: 5, overage: "$0.75" }, first.alerted).reasons).toEqual(["over-budget T1: $6.00 of its $5.00 limit plus $0.75 overage"]);
});

test("overBudget stops the plan at its limit plus the overage, and with none at its limit", () => {
  const costs = [{ id: "T1", worker: 2, review: 0, total: 2, unpriced: [] }];
  expect(overBudget(costs, 110, { plan: 100, overage: "25%" }, {}).stop).toEqual([]);
  const over = overBudget(costs, 126, { plan: 100, overage: "25%" }, {});
  expect(over.stop).toEqual(["T1"]);
  expect(over.reasons).toEqual(["over-budget plan: $126.00 of its $100.00 limit plus $25.00 overage"]);
  expect(overBudget(costs, 126, { plan: 100, overage: "25%" }, over.alerted).reasons).toEqual([]);
  expect(overBudget(costs, 126, { plan: 100, overage: "20%" }, over.alerted).reasons).toEqual(["over-budget plan: $126.00 of its $100.00 limit plus $20.00 overage"]);
  expect(overBudget(costs, 101, { plan: 100 }, {}).reasons).toEqual(["over-budget plan: $101.00 of $100.00"]);
});

// Every reply is a million input tokens on Opus, so each costs $4.00.
function reply(dir: string, session: string, at: string): void {
  mkdirSync(dir, { recursive: true });
  const line = JSON.stringify({ type: "assistant", message: { id: `${session}-${at}`, model: "claude-opus-5-5", usage: { input_tokens: 1_000_000 } }, timestamp: at });
  writeFileSync(join(dir, `${session}.jsonl`), line + "\n", { flag: "a" });
}

// T1 merged under an earlier plan, T2 is in this plan and T3 was spawned outside it once it was approved.
function laterPlan(): Repo {
  const repo = tempRepo();
  const task = (id: string, status: Task["status"], createdAt: string): Task => ({ id, status, branch: `foreman/${id}`, base: "main", worktree: join(repo.root, "wt", id), owns: [id], socket: "", createdAt });
  mkdirSync(repo.foreman, { recursive: true });
  const tasks = [task("T1", "merged", "2026-11-01T09:00:00Z"), task("T2", "running", "2026-11-20T10:05:00Z"), task("T3", "running", "2026-11-20T10:10:00Z")];
  writeJson(join(repo.foreman, "tasks.json"), { tasks });
  for (const [t, at] of [[tasks[0]!, "2026-11-01T10:00:00Z"], [tasks[1]!, "2026-11-20T11:00:00Z"], [tasks[2]!, "2026-11-20T11:00:00Z"]] as const) {
    recordSession(sessionsFile(repo, t.id), `s-${t.id}`);
    reply(transcriptDir(t.worktree), `s-${t.id}`, at);
  }
  recordSession(sessionsFile(repo), "orch");
  reply(transcriptDir(repo.root), "orch", "2026-11-01T09:30:00Z");
  reply(transcriptDir(repo.root), "orch", "2026-11-20T10:30:00Z");
  const plan: Plan = { title: "Tags", approvedAt: "2026-11-20T10:00:00Z", startedAt: "2026-11-20T10:00:00Z", tasks: [{ id: "T2", title: "feat: tags", owns: ["T2"], deps: [], contract: false, brief: "" }] };
  writeJson(planPath(repo), plan);
  saveConfig(repo, { budget: { perTask: 5, plan: 40 } });
  return repo;
}

test("a plan approved after older tasks merged counts only its own tasks and the orchestrator since its approval", () => {
  const repo = laterPlan();
  expect(planSpend(repo, loadTasks(repo))).toBeCloseTo(12, 6);
  expect(budgetOverview(repo)).toStartWith("$12.00 of $40.00 spent");
  expect(budgetOverview(repo)).not.toContain("T1");
  expect(budgetLeft(repo, loadTasks(repo)).usd).toBeCloseTo(28, 6);
});

test("budgetLeft gives a task room up to its limit plus the overage, so a review past the limit can still run", () => {
  const repo = laterPlan();
  const tasks = loadTasks(repo);
  expect(budgetLeft(repo, tasks, "T2").usd).toBeCloseTo(1, 6);
  saveConfig(repo, { budget: { perTask: 4, plan: 40, overage: "50%" } });
  expect(budgetLeft(repo, tasks, "T2")).toEqual({ usd: 2 });
  saveConfig(repo, { budget: { perTask: 2, plan: 40, overage: "$1" } });
  expect(budgetLeft(repo, tasks, "T2").reason).toBe("T2 has spent $4.00 of its $2.00 limit plus $1.00 overage. Ask the user whether to raise it with foreman budget T2 <usd>");
});

test("budgetLeft gives the plan room up to its limit plus the overage", () => {
  const repo = laterPlan();
  const tasks = loadTasks(repo);
  const spent = planSpend(repo, tasks);
  saveConfig(repo, { budget: { plan: spent - 1, overage: "$3" } });
  expect(budgetLeft(repo, tasks).usd).toBeCloseTo(2, 6);
  saveConfig(repo, { budget: { plan: spent - 4, overage: "$3" } });
  expect(budgetLeft(repo, tasks).reason).toBe(`the plan has spent ${usd(spent)} of its ${usd(spent - 4)} limit plus $3.00 overage. Ask the user whether to raise it with foreman budget --plan <usd>, or start the plan's count again with foreman budget reset`);
});

test("with no plan stored, every task and all of the orchestrator's spend count", () => {
  const repo = laterPlan();
  rmSync(planPath(repo));
  expect(planSpend(repo, loadTasks(repo))).toBeCloseTo(20, 6);
});

test("foreman budget reset puts the plan's count to $0, and the budget, the over-budget check and budgetLeft agree", () => {
  const repo = laterPlan();
  saveConfig(repo, { budget: { perTask: 5, plan: 10 } });
  const before = overBudget(loadTasks(repo).map((t) => taskCost(repo, t)), planSpend(repo, loadTasks(repo)), { perTask: 5, plan: 10 }, {});
  expect(before.reasons).toEqual(["over-budget plan: $12.00 of $10.00"]);
  const t2 = loadTasks(repo)[1]!;
  writeJson(join(repo.foreman, "tasks.json"), { tasks: loadTasks(repo).map((t) => (t.id === "T2" ? { ...t, status: "over-budget", pausedFrom: "running", reviews: 1 } : t)) });
  writeRound(repo, "T2", 1, { reviewer: { total_cost_usd: 0.5 }, at: new Date("2026-11-20T11:30:00Z") });
  const planBefore = loadPlan(repo)!;

  expect(resetBudget(repo, new Date("2026-11-20T12:00:00Z"))).toEqual([
    "The plan's count starts again at $0.00 from now. Its $10.00 limit and every task's limit stay as they are.",
    "T2 stopped because the plan ran over. Ask the orchestrator to resume it.",
  ]);
  const tasks = loadTasks(repo);
  expect(planSpend(repo, tasks)).toBe(0);
  expect(budgetOverview(repo)).toStartWith("$0.00 of $10.00 spent");
  expect(budgetOverview(repo)).toContain("counted since foreman budget reset on");
  expect(budgetLeft(repo, tasks).usd).toBe(10);
  expect(budgetLeft(repo, tasks, "T2").usd).toBeCloseTo(0.5, 6);
  expect(taskCost(repo, t2).total).toBe(4);
  expect(taskCost(repo, loadTasks(repo)[1]!).total).toBeCloseTo(4.5, 6);
  const after = overBudget(tasks.map((t) => taskCost(repo, t)), planSpend(repo, tasks), { perTask: 5, plan: 10 }, before.alerted);
  expect(after).toEqual({ reasons: [], alerted: {}, stop: [] });
  const { budgetResetAt, ...kept } = loadPlan(repo)!;
  expect(budgetResetAt).toBe("2026-11-20T12:00:00.000Z");
  expect(kept).toEqual(planBefore);

  reply(transcriptDir(t2.worktree), "s-T2", "2026-11-20T13:00:00Z");
  reply(transcriptDir(t2.worktree), "s-T2", "2026-11-20T13:10:00Z");
  reply(transcriptDir(repo.root), "orch", "2026-11-20T13:05:00Z");
  const later = loadTasks(repo);
  expect(planSpend(repo, later)).toBeCloseTo(12, 6);
  expect(overBudget(later.map((t) => taskCost(repo, t)), planSpend(repo, later), { perTask: 5, plan: 10 }, after.alerted).reasons).toContain("over-budget plan: $12.00 of $10.00");
});

test("foreman budget reset needs a plan", () => {
  expect(() => resetBudget(tempRepo())).toThrow("no plan.");
});

test("setBudget sets each kind of limit, and budgetLine says what they all are", () => {
  const repo = tempRepo();
  setBudget(repo, { usd: 6 });
  setBudget(repo, { usd: 8, task: "T1" });
  const budget = setBudget(repo, { usd: 50, plan: true });
  expect(loadConfig(repo).budget).toEqual({ perTask: 6, plan: 50, tasks: { T1: 8 } });
  expect(budgetLine(budget)).toBe("budget: $6.00 per task, $50.00 for the plan, T1 $8.00");
  expect(budgetLine({})).toBe("budget: no per-task limit, no plan limit");
  expect(() => setBudget(repo, { usd: 0 })).toThrow("usd must be a number of dollars above 0");
});
