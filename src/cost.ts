import type { Price, Reply } from "./agent.ts";
import { loadConfig, saveConfig } from "./config.ts";
import type { Repo } from "./paths.ts";
import { loadPlan, updatePlan, type Plan } from "./plan.ts";
import { rounds } from "./rounds.ts";
import { history } from "./sessions.ts";
import { loadTasks, type Task } from "./state.ts";

// Dollars per million tokens, as users write them under budget.prices in config.json for models the coding agent has no price for.
export type { Price };

export type Spend = { usd: number; unpriced: string[] };

// Unpriced models are named rather than counted as free.
export function spendOf(replies: Reply[]): Spend {
  const spend: Spend = { usd: 0, unpriced: [] };
  for (const { model, usd } of replies) {
    if (usd !== undefined) spend.usd += usd;
    else if (!spend.unpriced.includes(model)) spend.unpriced.push(model);
  }
  return spend;
}

export function reviewSpend(repo: Repo, task: Task, since?: number): number {
  return rounds(repo, task).filter((r) => since === undefined || (r.finishedAt ?? -Infinity) >= since).reduce((sum, r) => sum + r.costUsd, 0);
}

export type TaskCost = { id: string; worker: number; review: number; total: number; unpriced: string[] };

export function taskCost(repo: Repo, task: Task, since?: number): TaskCost {
  const worker = spendOf(history(repo, task).replies(since));
  const review = reviewSpend(repo, task, since);
  return { id: task.id, worker: worker.usd, review, total: worker.usd + review, unpriced: worker.unpriced };
}

export function orchestratorCost(repo: Repo, since?: number): Spend {
  return spendOf(history(repo).replies(since));
}

export const usd = (n: number) => `$${n.toFixed(2)}`;

export type Budget = { perTask?: number; plan?: number; tasks?: Record<string, number>; overage?: string };
export const DEFAULT_BUDGET: Budget = { perTask: 5, plan: 50 };

export const budgetOf = (repo: Repo): Budget => ({ ...DEFAULT_BUDGET, ...loadConfig(repo).budget });

export const taskLimit = (b: Budget | undefined, id: string) => b?.tasks?.[id] ?? b?.perTask;

export type Overage = { percent: number } | { usd: number };

// Throws a line naming the setting, so a typo never quietly lets a task run on.
export function parseOverage(text: unknown): Overage | undefined {
  if (text === undefined) return undefined;
  const bad = () => new Error(`budget.overage in .foreman/config.json must be a percentage such as "25%" or dollars such as "$5", not ${JSON.stringify(text)}`);
  if (typeof text !== "string") throw bad();
  const m = /^\s*(?:(\d+(?:\.\d+)?)\s*%|\$\s*(\d+(?:\.\d+)?))\s*$/.exec(text);
  if (!m) throw bad();
  return m[1] !== undefined ? { percent: Number(m[1]) } : { usd: Number(m[2]) };
}

export const overageUsd = (overage: Overage | undefined, limit: number): number =>
  !overage ? 0 : "usd" in overage ? overage.usd : (limit * overage.percent) / 100;

// A bad overage counts as none, so a typo never lets a task run on. foreman status shows the problem.
function overageOf(budget: Budget | undefined): Overage | undefined {
  try {
    return parseOverage(budget?.overage);
  } catch {
    return undefined;
  }
}

export type TaskStop = { limit: number; overage: number; at: number };

function stopAt(budget: Budget | undefined, limit: number | undefined): TaskStop | undefined {
  if (limit === undefined) return undefined;
  const overage = overageUsd(overageOf(budget), limit);
  return { limit, overage, at: limit + overage };
}

// Where the watcher stops a task: its limit plus the overage.
export const taskStop = (budget: Budget | undefined, id: string): TaskStop | undefined => stopAt(budget, taskLimit(budget, id));

// Where the watcher stops every worker: the plan's limit plus the same overage a task gets.
export const planStop = (budget: Budget | undefined): TaskStop | undefined => stopAt(budget, budget?.plan);

export const stopText = (stop: TaskStop): string => (stop.overage ? `its ${usd(stop.limit)} limit plus ${usd(stop.overage)} overage` : `its ${usd(stop.limit)} limit`);

// withPlan adds the plan's own stop point, for the interview, where the user chooses the overage for both.
export function overageLine(budget: Budget, withPlan = false): string | undefined {
  const overage = parseOverage(budget.overage);
  if (!overage) return undefined;
  const past = (limit: number | undefined) =>
    "usd" in overage || limit !== undefined ? `${usd(overageUsd(overage, limit ?? 0))} past ${limit !== undefined ? `its ${usd(limit)} limit` : "its limit"}` : `${overage.percent}% past its limit`;
  return `Overage ${budget.overage!.trim()}: a task may run ${past(budget.perTask)}${withPlan ? `, and the plan ${past(budget.plan)}` : ""}`;
}

// No task and no plan sets the limit for every task.
export type BudgetChange = { usd: number; task?: string; plan?: boolean };

export function setBudget(repo: Repo, change: BudgetChange): Budget {
  if (!Number.isFinite(change.usd) || change.usd <= 0) throw new Error("usd must be a number of dollars above 0");
  const budget = { ...budgetOf(repo) };
  if (change.plan) budget.plan = change.usd;
  else if (change.task) budget.tasks = { ...budget.tasks, [change.task]: change.usd };
  else budget.perTask = change.usd;
  saveConfig(repo, { budget });
  return budget;
}

export const budgetLine = (b: Budget) =>
  `budget: ${b.perTask !== undefined ? `${usd(b.perTask)} per task` : "no per-task limit"}, ${b.plan !== undefined ? `${usd(b.plan)} for the plan` : "no plan limit"}${Object.entries(b.tasks ?? {}).map(([id, n]) => `, ${id} ${usd(n)}`).join("")}`;

// Alerts fire once per stopping point, so a raised limit or overage can alert again, and so can a plan that a reset brought back under its limit. Stop lists every task over its limit on every pass.
export function overBudget(costs: TaskCost[], planTotal: number, budget: Budget | undefined, alerted: Record<string, number>): { reasons: string[]; alerted: Record<string, number>; stop: string[] } {
  const next = { ...alerted };
  const reasons: string[] = [];
  const stop: string[] = [];
  for (const c of costs) {
    const edge = taskStop(budget, c.id);
    if (!edge || c.total <= edge.at) continue;
    stop.push(c.id);
    if (next[c.id] !== edge.at) {
      reasons.push(`over-budget ${c.id}: ${usd(c.total)} of ${edge.overage ? stopText(edge) : usd(edge.limit)}`);
      next[c.id] = edge.at;
    }
  }
  const plan = planStop(budget);
  if (plan && planTotal > plan.at) {
    stop.push(...costs.map((c) => c.id).filter((id) => !stop.includes(id)));
    if (next["plan"] !== plan.at) {
      reasons.push(`over-budget plan: ${usd(planTotal)} of ${plan.overage ? stopText(plan) : usd(plan.limit)}`);
      next["plan"] = plan.at;
    }
  } else delete next["plan"];
  return { reasons, alerted: next, stop };
}

// Tasks spawned outside the plan join it while it runs, and a draft plan counts nothing until it's approved. With no plan at all, everything counts.
export type PlanCount = { since?: number; resetAt?: number; counts: (t: Task) => boolean };

export function planCount(plan: Plan | undefined): PlanCount {
  if (!plan) return { counts: () => true };
  const ids = new Set(plan.tasks.map((t) => t.id));
  const start = Date.parse(plan.startedAt ?? plan.approvedAt ?? "");
  const reset = Date.parse(plan.budgetResetAt ?? "");
  const resetAt = Number.isNaN(reset) ? undefined : reset;
  if (Number.isNaN(start)) return { since: Infinity, resetAt, counts: (t) => ids.has(t.id) };
  return { since: Math.max(start, resetAt ?? start), resetAt, counts: (t) => ids.has(t.id) || Date.parse(t.createdAt) >= start };
}

export type PlanSpend = { usd: number; tasks: TaskCost[]; orchestrator: Spend } & PlanCount;

export function planSpending(repo: Repo, tasks: Task[]): PlanSpend {
  const count = planCount(loadPlan(repo));
  const costs = tasks.filter(count.counts).map((t) => taskCost(repo, t, count.since));
  const orchestrator = orchestratorCost(repo, count.since);
  return { ...count, usd: costs.reduce((sum, c) => sum + c.total, 0) + orchestrator.usd, tasks: costs, orchestrator };
}

export const planSpend = (repo: Repo, tasks: Task[]): number => planSpending(repo, tasks).usd;

// Stored on the plan, so the next plan starts its own count without one.
export function resetBudget(repo: Repo, now = new Date()): string[] {
  updatePlan(repo, (plan) => {
    if (!plan) throw new Error("no plan. foreman budget reset starts the current plan's count again, and the orchestrator stores a plan with the plan tool");
    return { ...plan, budgetResetAt: now.toISOString() };
  });
  const budget = budgetOf(repo);
  const tasks = loadTasks(repo);
  const resumable = tasks.filter((t) => t.status === "over-budget" && !budgetLeft(repo, tasks, t.id).reason).map((t) => t.id);
  return [
    `The plan's count starts again at $0.00 from now. ${budget.plan !== undefined ? `Its ${usd(budget.plan)} limit and every task's limit stay as they are.` : "Every task's limit stays as it is."}`,
    ...(resumable.length ? [`${resumable.join(", ")} stopped because the plan ran over. Ask the orchestrator to resume ${resumable.length === 1 ? "it" : "them"}.`] : []),
  ];
}

export function budgetLeft(repo: Repo, tasks: Task[], id?: string): { usd?: number; reason?: string } {
  const budget = budgetOf(repo);
  const spent = planSpend(repo, tasks);
  const plan = planStop(budget);
  if (plan && spent >= plan.at) {
    return { usd: 0, reason: `the plan has spent ${usd(spent)} of ${plan.overage ? stopText(plan) : `its ${usd(plan.limit)} budget`}. Ask the user whether to raise it with foreman budget --plan <usd>, or start the plan's count again with foreman budget reset` };
  }
  const planLeft = plan ? plan.at - spent : undefined;
  const task = id ? tasks.find((t) => t.id === id) : undefined;
  const edge = id ? taskStop(budget, id) : undefined;
  if (!task || !edge) return { usd: planLeft };
  const taskSpent = taskCost(repo, task).total;
  if (taskSpent >= edge.at) return { usd: 0, reason: `${id} has spent ${usd(taskSpent)} of ${stopText(edge)}. Ask the user whether to raise it with foreman budget ${id} <usd>` };
  return { usd: Math.min(edge.at - taskSpent, planLeft ?? Infinity) };
}

export function costText(repo: Repo): string {
  const budget = budgetOf(repo);
  const tasks = loadTasks(repo);
  const costs = tasks.map((t) => taskCost(repo, t));
  const orch = orchestratorCost(repo);
  const lines = costs.map((c, i) => {
    const limit = taskLimit(budget, c.id);
    const model = tasks[i]!.model;
    return `${c.id.padEnd(8)} ${usd(c.total).padStart(8)}  worker ${usd(c.worker)}${model ? ` on ${model}` : ""}, reviews ${usd(c.review)}${limit !== undefined ? `, limit ${usd(limit)}` : ""}`;
  });
  const total = costs.reduce((s, c) => s + c.total, 0) + orch.usd;
  const plan = planSpending(repo, tasks);
  lines.push(`${"foreman".padEnd(8)} ${usd(orch.usd).padStart(8)}  orchestrator`);
  lines.push(`${"total".padEnd(8)} ${usd(total).padStart(8)}  at list prices`);
  lines.push(`${"plan".padEnd(8)} ${usd(plan.usd).padStart(8)}${budget.plan !== undefined ? `  of ${usd(budget.plan)}` : ""}  ${countedText(plan)}`);
  const unpriced = [...new Set([...costs.flatMap((c) => c.unpriced), ...orch.unpriced])];
  if (unpriced.length) lines.push(`not counted: ${unpriced.join(", ")} has no price. Add it under budget.prices in .foreman/config.json`);
  return lines.join("\n");
}

export const when = (ms: number) => new Date(ms).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export function countedText(count: PlanCount): string {
  if (count.since === undefined) return "counting every task, since there's no plan";
  if (count.since === Infinity) return "counting from when the plan is approved";
  return count.since === count.resetAt ? `counted since foreman budget reset on ${when(count.since)}` : `counted since the plan was approved on ${when(count.since)}`;
}
