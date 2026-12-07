import { budgetOf, parseOverage, planSpending, taskCost, usd, type Budget } from "./cost.ts";
import { askAboutOf, loadConfig, maxRiskOf, mergeLimits, movedKeyLines, withoutChecksLines } from "./config.ts";
import { sectionLines, statusLabel, taskTitle, type Row, type Section } from "./overview.ts";
import { clip } from "./text.ts";
import { policyLines } from "./merging/policy.ts";
import { haltStatus } from "./halt/state.ts";
import { mergingWarnings, requiredChecks, type ReadRequired } from "./merging/required.ts";
import type { Repo } from "./paths.ts";
import { loadPlan, maxWorkers } from "./plan.ts";
import type { Task } from "./state.ts";
import { isFinished, needsUser } from "./lifecycle.ts";
import { activeLimit, resetPhrase } from "./limits.ts";
import type { Style } from "./style.ts";
import { blockSummary, openBlocks, type PermissionBlock } from "./permissions.ts";
import { baselineStatus } from "./baseline.ts";
import { loadQuestions, waitingLines } from "./questions.ts";
import { watcherArmed } from "./watch.ts";
import { loadView, permissionLabel, type Entry } from "./view.ts";
import { waitLines } from "./ownership/waits.ts";

function tone(t: Task): Row["tone"] {
  if (t.status === "pr-open") return (s) => s.green;
  if (t.status === "limited") return (s) => s.yellow;
  if (needsUser(t)) return (s) => s.red;
  if (isFinished(t)) return (s) => s.dim;
  return (s) => s.cyan;
}

export function statusView(repo: Repo, style: Style, armed: boolean, now = Date.now(), blocks: PermissionBlock[] = openBlocks(repo)): string {
  const view = loadView(repo, undefined, blocks);
  const tasks = view.all.map((e) => e.task);
  const plan = loadPlan(repo);
  const row = ({ task: t, blocks: held, hold, gate = [] }: Entry): Row => {
    const label = held.length && t.status === "running" ? permissionLabel(held) : statusLabel(t);
    const notes = [...held.map(blockSummary), ...(hold ? [hold] : []), ...gate];
    return {
      cells: [t.id, t.worker ?? "", taskTitle(repo, t, 56), label + (t.pr ? ` #${t.pr}` : ""), usd(taskCost(repo, t).total)],
      tone: held.length || gate.length ? (s) => s.red : tone(t),
      dim: isFinished(t),
      ...(notes.length ? { notes } : {}),
    };
  };
  const own = view.orchestrator;
  const orchestrator: Row[] = own.length ? [{ cells: ["", "", "The orchestrator", permissionLabel(own), ""], tone: (s) => s.red, notes: own.map(blockSummary) }] : [];
  const decisions: Row[] = view.heldDecisions.map((d) => ({ cells: ["", "", "The decisions PR", `PR open #${d.number}`, ""], tone: (s) => s.red, notes: d.gate }));
  const waiting = view.waiting;
  const sections: Section[] = [
    { title: "Needs you", rows: [...orchestrator, ...view.needsYou.map(row), ...decisions] },
    { title: "In progress", rows: view.running.map(row) },
    { title: "Ready to merge", rows: view.readyToMerge.map(row) },
    { title: "Waiting to start", rows: waiting.map((w) => ({ cells: [w.id, "", clip(w.title, 56), w.reason, ""], tone: (s: Style) => s.dim })) },
    { title: "Finished", rows: view.finished.map(row) },
  ].filter((s) => s.rows.length);

  // A run started before workers were numbered has no worker to show, so the empty column goes.
  if (!tasks.some((t) => t.worker)) for (const s of sections) for (const r of s.rows) r.cells.splice(1, 1);

  const budget = budgetOf(repo);
  const spent = planSpending(repo, tasks).usd;
  const limit = activeLimit(repo, now);
  const due = deadlineLabel(plan?.deadline);
  const active = view.all.filter((e) => !isFinished(e.task)).length;
  const head = [
    ...(plan ? [style.bold(plan.title) + (plan.approvedAt ? "" : style.yellow("  (not approved yet)")) + (due ? style.dim(`  ${due}`) : "")] : []),
    spendLine(spent, budget.plan, overageLabel(budget), active, maxWorkers(repo)) + (armed ? "" : style.red(" · watcher off, so nothing will wake the orchestrator")),
    ...(limit ? [style.yellow(`Waiting for the usage limit to reset at ${resetPhrase(limit, now)}. Workers are paused, and no task or review starts until then.`)] : []),
    ...settingLines(repo).map((s) => style.red(s.line)),
    ...waitLines(tasks.filter((t) => !isFinished(t))).map((l) => style.red(l)),
  ];
  const body = sectionLines(sections, style, (r) => [r.cells.length - 1]);
  return [...head, ...(tasks.length || waiting.length || own.length || decisions.length ? body : ["", "No tasks yet."])].join("\n");
}

const NO_DEADLINE = new Set(["", "none", "none given", "n/a"]);

export const deadlineLabel = (deadline: string | undefined): string | undefined =>
  deadline && !NO_DEADLINE.has(deadline.trim().toLowerCase()) ? `(${deadline.trim()})` : undefined;

// A bad overage shows nothing here, because settingLines gives it a line of its own.
export function overageLabel(budget: Budget): string | undefined {
  try {
    const o = parseOverage(budget.overage);
    if (!o) return undefined;
    return "percent" in o ? `${o.percent}%` : Number.isInteger(o.usd) ? `$${o.usd}` : usd(o.usd);
  } catch {
    return undefined;
  }
}

export const spendLine = (spent: number, limit: number | undefined, overage: string | undefined, active: number, max: number): string =>
  `${limit === undefined ? `${usd(spent)} spent` : `${usd(spent)} of ${usd(limit)}${overage ? ` (${overage} overage)` : ""}`} · ${active}/${max} workers`;

// Only settings the user has to fix get a line, so status and the pane still show the run while they fix them.
export function settingLines(repo: Repo): { line: string }[] {
  const config = loadConfig(repo);
  const problem = (check: () => unknown): string[] => {
    try {
      check();
      return [];
    } catch (err) {
      return [(err as Error).message];
    }
  };
  // A non-object autonomy makes every reader throw the same line.
  const autonomy = [...new Set([...problem(() => maxRiskOf(config)), ...problem(() => mergeLimits(config)), ...problem(() => askAboutOf(config))])];
  return [...haltStatus(repo), ...movedKeyLines(config), ...withoutChecksLines(config), ...autonomy, ...problem(() => parseOverage(budgetOf(repo).overage))].map((line) => ({ line }));
}

export function statusText(repo: Repo, style: Style, read: ReadRequired = requiredChecks): string {
  const lines = [...mergingWarnings(repo, read).map((l) => style.red(l)), ...policyLines(repo).map((l) => style.dim(l)), statusView(repo, style, watcherArmed(repo))];
  const tested = baselineStatus(repo);
  if (tested) lines.push(tested);
  const asking = waitingLines(loadQuestions(repo));
  if (asking.length) lines.push("", "Questions waiting on you", ...asking.map((l) => `  ${l}`));
  return lines.join("\n");
}
