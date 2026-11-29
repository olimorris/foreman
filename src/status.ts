import { budgetOf, overageLine, planSpending, taskCost, usd } from "./cost.ts";
import { breakingLine, checkInLines, checkIns, loadConfig } from "./config.ts";
import { sectionLines, statusLabel, taskTitle, type Row, type Section } from "./overview.ts";
import { clip } from "./text.ts";
import type { Repo } from "./paths.ts";
import { loadPlan } from "./plan.ts";
import type { Task } from "./state.ts";
import { isFinished, needsUser } from "./lifecycle.ts";
import { activeLimit, resetPhrase } from "./limits.ts";
import type { Style } from "./style.ts";
import { blockSummary, openBlocks, type PermissionBlock } from "./permissions.ts";
import { baselineStatus } from "./baseline.ts";
import { loadQuestions, waitingLines } from "./questions.ts";
import { watcherArmed } from "./watch.ts";
import { loadView, permissionLabel, type Entry } from "./view.ts";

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
  const row = ({ task: t, blocks: held, hold }: Entry): Row => {
    const label = held.length && t.status === "running" ? permissionLabel(held) : statusLabel(t);
    const notes = [...held.map(blockSummary), ...(hold ? [hold] : [])];
    return {
      cells: [t.id, t.worker ?? "", taskTitle(repo, t, 56), label + (t.pr ? ` #${t.pr}` : ""), usd(taskCost(repo, t).total)],
      tone: held.length ? (s) => s.red : tone(t),
      dim: isFinished(t),
      ...(notes.length ? { notes } : {}),
    };
  };
  const own = view.orchestrator;
  const orchestrator: Row[] = own.length ? [{ cells: ["", "", "The orchestrator", permissionLabel(own), ""], tone: (s) => s.red, notes: own.map(blockSummary) }] : [];
  const waiting = view.waiting;
  const sections: Section[] = [
    { title: "Needs you", rows: [...orchestrator, ...view.needsYou.map(row)] },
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
  const head = [
    ...(plan ? [style.bold(plan.title) + (plan.approvedAt ? "" : style.yellow("  (not approved yet)"))] : []),
    ...(plan?.deadline ? [style.dim(`Deadline: ${plan.deadline}`)] : []),
    [
      armed ? style.green("Watcher on") : style.red("Watcher off, so nothing will wake the orchestrator"),
      budget.plan !== undefined ? `${usd(spent)} of ${usd(budget.plan)} spent` : `${usd(spent)} spent`,
    ].join(style.dim("  ·  ")),
    ...(limit ? [style.yellow(`Waiting for the usage limit to reset at ${resetPhrase(limit, now)}. Workers are paused, and no task or review starts until then.`)] : []),
    ...settingLines(repo).map((s) => (s.bad ? style.red(s.line) : style.dim(s.line))),
  ];
  const body = sectionLines(sections, style, (r) => [r.cells.length - 1]);
  return [...head, ...(tasks.length || waiting.length || own.length ? body : ["", "No tasks yet."])].join("\n");
}

const MAX_RISK_GONE = "automerge.maxRisk in .foreman/config.json does nothing now. Set checkIns.merging instead: 2 merges low-risk PRs, 1 up to medium and 0 up to high";

// A bad value comes back as a problem line, so status and the pane still show the run while the user fixes the setting.
export function settingLines(repo: Repo): { line: string; bad?: true }[] {
  const config = loadConfig(repo);
  const shown = (make: () => (string | undefined)[]) => {
    try {
      return make().filter((l) => l !== undefined).map((line) => ({ line }));
    } catch (err) {
      return [{ line: (err as Error).message, bad: true as const }];
    }
  };
  const retired = (config.automerge as Record<string, unknown> | undefined)?.maxRisk !== undefined ? [{ line: MAX_RISK_GONE, bad: true as const }] : [];
  return [...shown(() => checkInLines(checkIns(config))), ...retired, ...shown(() => [breakingLine(config)]), ...shown(() => [overageLine(budgetOf(repo))])];
}

export function statusText(repo: Repo, style: Style): string {
  const lines = [statusView(repo, style, watcherArmed(repo))];
  const tested = baselineStatus(repo);
  if (tested) lines.push(tested);
  const asking = waitingLines(loadQuestions(repo));
  if (asking.length) lines.push("", "Questions waiting on you", ...asking.map((l) => `  ${l}`));
  return lines.join("\n");
}
