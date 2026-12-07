import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { saveConfig } from "../src/config.ts";
import { must } from "../src/exec.ts";
import { planSpend, resetBudget } from "../src/cost.ts";
import { recordSession, sessionsFile } from "../src/sessions.ts";
import { transcriptDir } from "../src/agents/claude/history.ts";
import { budgetOverview } from "../src/overview.ts";
import { gatherPane, renderPane, spendByTask } from "../src/pane.ts";
import { gather, renderSummary } from "../src/summary.ts";
import { propose, updateDecision } from "../src/ledger.ts";
import { loadPlan, parsePlan, planPath, savePlan } from "../src/plan.ts";
import { loadTasks } from "../src/state.ts";
import { ensureForeman } from "../src/paths.ts";
import { saveLimit } from "../src/limits.ts";
import { statusView, statusText } from "../src/status.ts";
import { PLAIN } from "../src/style.ts";
import { tempRepo, writeRound } from "./helpers.ts";
import { recordBlocks } from "../src/permissions.ts";

const task = (id: string, status: string, extra: object = {}) => ({ id, status, title: `feat: build ${id}`, branch: `foreman/${id}`, base: "main", worktree: `/w/${id}`, owns: [], socket: "", createdAt: "", ...extra });

test("status groups tasks by what they need from the user", () => {
  const repo = tempRepo();
  ensureForeman(repo);
  writeFileSync(join(repo.foreman, "tasks.json"), JSON.stringify({ tasks: [
    task("T1", "torn-down", { mergedAt: "x", pr: 4, worker: "W1" }),
    task("T2", "running", { worker: "W1" }),
    task("T3", "needs-decision", { worker: "W2" }),
  ] }));
  const lines = statusView(repo, PLAIN, false).split("\n");
  expect(lines[0]).toBe("$0.00 of $50.00 · 2/3 workers · watcher off, so nothing will wake the orchestrator");
  const at = (s: string) => lines.findIndex((l) => l.startsWith(s));
  expect(at("Needs you")).toBeLessThan(at("  T3"));
  expect(at("  T3")).toBeLessThan(at("In progress"));
  expect(at("In progress")).toBeLessThan(at("  T2"));
  expect(at("Finished")).toBeLessThan(at("  T1"));
  expect(lines[at("  T1")]).toMatch(/^  T1  W1  build T1 +merged #4 +\$0\.00$/);
});

test("status says work waits for the usage limit, and when it resets", () => {
  const repo = tempRepo();
  ensureForeman(repo);
  writeFileSync(join(repo.foreman, "tasks.json"), JSON.stringify({ tasks: [task("T2", "limited", { worker: "W1" }), task("T3", "done", { worker: "W2" })] }));
  const now = new Date(2026, 10, 25, 14, 0).getTime();
  saveLimit(repo, { since: now, resetsAt: new Date(2026, 10, 25, 15, 45).getTime(), by: "T2", paused: ["T2"], announced: true });
  const lines = statusView(repo, PLAIN, true, now).split("\n");
  expect(lines[1]).toBe("Waiting for the usage limit to reset at 15:45. Workers are paused, and no task or review starts until then.");
  expect(lines.find((l) => l.startsWith("  T2"))).toContain("paused for the usage limit");
  expect(statusView(repo, PLAIN, true, new Date(2026, 10, 25, 16, 0).getTime())).not.toContain("Waiting for the usage limit");
});

test("status lists open permission blocks under Needs you, with the rule that would allow each one", () => {
  const repo = tempRepo();
  ensureForeman(repo);
  writeFileSync(join(repo.foreman, "tasks.json"), JSON.stringify({ tasks: [task("T5", "running", { worker: "W2" }), task("T6", "running", { worker: "W3" })] }));
  recordBlocks(repo, [
    { role: "worker", task: "T5", worker: "W2", id: "x1", at: "", kind: "judged", tool: "Bash", action: "run", target: "gh pr merge 41", rule: "Bash(gh pr merge *)" },
    { role: "orchestrator", id: "o1", at: "", kind: "prompt", tool: "Bash", action: "run", target: "gh run list", rule: "Bash(gh run list *)" },
  ]);
  const lines = statusView(repo, PLAIN, true).split("\n");
  const at = (s: string) => lines.findIndex((l) => l.includes(s));
  expect(lines[at("Needs you") + 1]).toMatch(/^ +The orchestrator +waiting at a permission prompt$/);
  expect(lines[at("Needs you") + 2]).toBe("          waiting at a permission prompt to run `gh run list`");
  expect(lines[at("  T5")]).toMatch(/^  T5  W2  build T5 +needs a permission +\$0\.00$/);
  expect(lines[at("  T5") + 1]).toBe("          blocked from running `gh pr merge 41` by auto mode, allow it with Bash(gh pr merge *)");
  expect(at("  T5")).toBeLessThan(at("In progress"));
  expect(at("In progress")).toBeLessThan(at("  T6"));
});

test("after foreman budget reset, status, the pane and the summary show the same spend as foreman budget", () => {
  const repo = tempRepo();
  mkdirSync(repo.foreman, { recursive: true });
  const worktree = join(repo.root, "wt", "T2");
  writeFileSync(join(repo.foreman, "tasks.json"), JSON.stringify({ tasks: [task("T2", "running", { worktree, createdAt: "2026-11-20T10:05:00Z" })] }));
  writeFileSync(planPath(repo), JSON.stringify({ title: "Tags", approvedAt: "2026-11-20T10:00:00Z", startedAt: "2026-11-20T10:00:00Z", tasks: [{ id: "T2", title: "feat: tags", owns: [], deps: [], contract: false, brief: "" }] }));
  saveConfig(repo, { budget: { perTask: 50, plan: 40 } });
  recordSession(sessionsFile(repo, "T2"), "s-T2");
  mkdirSync(transcriptDir(worktree), { recursive: true });
  const reply = (at: string) => JSON.stringify({ type: "assistant", message: { id: at, model: "claude-opus-5-5", usage: { input_tokens: 1_000_000 } }, timestamp: at }) + "\n";
  writeFileSync(join(transcriptDir(worktree), "s-T2.jsonl"), reply("2026-11-20T11:00:00Z") + reply("2026-11-20T13:00:00Z"));
  const shown = () => {
    const tasks = loadTasks(repo);
    return {
      budget: budgetOverview(repo).split(" ")[0],
      status: statusView(repo, PLAIN, false).split("\n").find((l) => l.includes("workers"))!.match(/\$[\d.]+(?= of)/)![0],
      pane: gatherPane(repo, Date.now(), spendByTask(repo)).spent,
      summary: gather(repo, loadPlan(repo)).spent,
      plan: planSpend(repo, tasks),
    };
  };

  expect(shown()).toEqual({ budget: "$8.00", status: "$8.00", pane: 8, summary: 8, plan: 8 });
  resetBudget(repo, new Date("2026-11-20T12:00:00Z"));
  expect(shown()).toEqual({ budget: "$4.00", status: "$4.00", pane: 4, summary: 4, plan: 4 });
  resetBudget(repo, new Date("2026-11-21T12:00:00Z"));
  expect(shown()).toEqual({ budget: "$0.00", status: "$0.00", pane: 0, summary: 0, plan: 0 });
});

test("status lists open PRs under Ready to merge, and says when autonomy.merging.maxRisk leaves one with the user for its risk", () => {
  const repo = tempRepo();
  ensureForeman(repo);
  writeFileSync(join(repo.foreman, "tasks.json"), JSON.stringify({ tasks: [task("T1", "pr-open", { pr: 41, reviews: 1 }), task("T2", "pr-open", { pr: 42, reviews: 1 })] }));
  const verdict = (risk: "low" | "medium") => ({ verdict: "approve" as const, summary: "", issues: [], risk, risk_note: "", decisions_touched: [] });
  writeRound(repo, "T1", 1, { verdict: verdict("medium") });
  writeRound(repo, "T2", 1, { verdict: verdict("low") });
  const view = () => statusView(repo, PLAIN, true).split("\n");
  expect(view()).not.toContain("Needs you");
  expect(view().join("\n")).not.toContain("waits for you");
  saveConfig(repo, { autonomy: { merging: { maxRisk: "low" } } });
  const lines = view();
  const at = (s: string) => lines.findIndex((l) => l.startsWith(s));
  expect(at("Ready to merge")).toBeLessThan(at("  T1"));
  expect(lines[at("  T1") + 1]).toMatch(/^ +waits for you: risk medium is above maxRisk "low", where Foreman merges low-risk PRs$/);
  expect(lines[at("  T2") + 1] ?? "").not.toContain("waits for you");
  saveConfig(repo, { autonomy: { merging: { maxRisk: "medium" } } });
  expect(view().join("\n")).not.toContain("waits for you");
});

test("status says when autonomy.merging.maxRisk leaves an open PR with the user because it touches a protected path", () => {
  const repo = tempRepo();
  ensureForeman(repo);
  const git = (...args: string[]) => must(["git", "-C", repo.root, ...args]);
  git("checkout", "-qb", "foreman/T1");
  mkdirSync(join(repo.root, "migrations"));
  writeFileSync(join(repo.root, "migrations", "1.sql"), "create table notes;\n");
  git("add", ".");
  git("commit", "-qm", "add a migration");
  git("checkout", "-q", "main");
  writeFileSync(join(repo.foreman, "tasks.json"), JSON.stringify({ tasks: [task("T1", "pr-open", { pr: 41, reviews: 1 })] }));
  writeRound(repo, "T1", 1, { verdict: { verdict: "approve", summary: "", issues: [], risk: "low", risk_note: "", decisions_touched: [] } });
  saveConfig(repo, { autonomy: { merging: { maxRisk: "low" } }, rules: { protect: ["migrations/**"] } });
  const lines = statusView(repo, PLAIN, true).split("\n");
  const at = lines.findIndex((l) => l.startsWith("  T1"));
  expect(lines[at - 1]).toBe("Ready to merge");
  expect(lines[at + 1]).toMatch(/^ +waits for you: touches protected paths migrations\/1\.sql$/);
  expect(gatherPane(repo).view.all[0]!.hold).toBe("waits for you: touches protected paths migrations/1.sql");
});

test("a task whose worker closed keeps its status, gains the note in status, the pane and the summary, and needs the user", () => {
  const repo = tempRepo();
  ensureForeman(repo);
  writeFileSync(join(repo.foreman, "tasks.json"), JSON.stringify({ tasks: [task("T1", "running", { workerClosed: true }), task("T2", "running")] }));
  const lines = statusView(repo, PLAIN, false).split("\n");
  const at = (s: string) => lines.findIndex((l) => l.startsWith(s));
  expect(at("Needs you")).toBeLessThan(at("  T1"));
  expect(at("  T1")).toBeLessThan(at("In progress"));
  expect(lines[at("  T1")]).toContain("working, worker closed");
  expect(gatherPane(repo).view.all.find((t) => t.task.id === "T1")!.task.workerClosed).toBe(true);
  expect(gather(repo, undefined).unfinished).toContainEqual({ id: "T1", title: "T1", reason: "still being built, worker closed" });
});

test("a done task whose worker closed stays in progress, with the note", () => {
  const repo = tempRepo();
  ensureForeman(repo);
  writeFileSync(join(repo.foreman, "tasks.json"), JSON.stringify({ tasks: [task("T1", "done", { workerClosed: true })] }));
  const lines = statusView(repo, PLAIN, false).split("\n");
  expect(lines.some((l) => l.startsWith("Needs you"))).toBe(false);
  expect(lines.find((l) => l.startsWith("  T1"))).toContain("finished, in review, worker closed");
});

test("status and the pane open with the plan and its deadline, then the spend with the overage next to the limit", () => {
  const repo = tempRepo();
  ensureForeman(repo);
  writeFileSync(planPath(repo), JSON.stringify({ title: "doctor checks the config", deadline: "5 AM", approvedAt: "2026-11-20T10:00:00Z", tasks: [] }));
  saveConfig(repo, { autonomy: { merging: { maxRisk: "low" }, decisions: "none" }, budget: { plan: 100, overage: "25%" }, rules: { breaking: { means: "Any API change", surface: ["CLI flags"] } } });
  expect(statusView(repo, PLAIN, true).split("\n").slice(0, 3)).toEqual(["doctor checks the config  (5 AM)", "$0.00 of $100.00 (25% overage) · 0/3 workers", ""]);
  expect(gatherPane(repo).settings).toEqual([]);
  expect(gatherPane(repo).overage).toBe("25%");

  saveConfig(repo, { budget: { plan: 100, overage: "$5" } });
  writeFileSync(planPath(repo), JSON.stringify({ title: "doctor checks the config", deadline: "none given", approvedAt: "2026-11-20T10:00:00Z", tasks: [] }));
  expect(statusView(repo, PLAIN, true).split("\n").slice(0, 2)).toEqual(["doctor checks the config", "$0.00 of $100.00 ($5 overage) · 0/3 workers"]);
});

test("a config that still has an old key gets a line naming where it moved", () => {
  const repo = tempRepo();
  saveConfig(repo, { maxWorkers: 4 } as never);
  expect(statusView(repo, PLAIN, false)).toContain('.foreman/config.json still has "maxWorkers", which Foreman no longer reads. Move it to workers.max');
  expect(gatherPane(repo).settings).toHaveLength(1);
});

test("a bad autonomy setting or overage shows as a line naming the setting, and status still shows the run", () => {
  const repo = tempRepo();
  saveConfig(repo, { autonomy: { merging: { maxRisk: "lo" as "low" }, decisions: 1 as unknown as "all" }, budget: { overage: "lots" } });
  const lines = statusView(repo, PLAIN, false).split("\n");
  expect(lines[0]).toStartWith("$0.00 of $50.00 · 0/3 workers");
  expect(lines.slice(1, 4)).toEqual([
    'autonomy.merging.maxRisk in .foreman/config.json must be "none", "low", "medium" or "high", not "lo"',
    'autonomy.decisions in .foreman/config.json must be "none", "breaking", "visible" or "all", not 1',
    'budget.overage in .foreman/config.json must be a percentage such as "25%" or dollars such as "$5", not "lots"',
  ]);
  expect(gatherPane(repo).settings).toHaveLength(3);
});

test("an autonomy that isn't an object gets one line", () => {
  const repo = tempRepo();
  saveConfig(repo, { autonomy: "low" as never });
  expect(gatherPane(repo).settings).toEqual([{ line: 'autonomy in .foreman/config.json must be an object, such as { "merging": { "maxRisk": "none" }, "decisions": "breaking" }' }]);
});

test("a PR on a repo with no required checks shows its reason under Needs you in status, in the pane and in the summary", () => {
  const repo = tempRepo();
  ensureForeman(repo);
  writeFileSync(join(repo.foreman, "tasks.json"), JSON.stringify({ tasks: [task("T1", "pr-open", { pr: 41, reviews: 1 })] }));
  writeRound(repo, "T1", 1, { verdict: { verdict: "approve", summary: "", issues: [], risk: "low", risk_note: "", decisions_touched: [] } });
  mkdirSync(join(repo.foreman, "baseline"), { recursive: true });
  writeFileSync(join(repo.foreman, "baseline", "result.json"), JSON.stringify({ base: "main", sha: "abc", command: "true", startedAt: "", finishedAt: "", runs: [{ code: 0, timedOut: false, tail: "" }], notes: [] }));
  writeFileSync(join(repo.foreman, "watch.cursor"), JSON.stringify({ events: {}, prs: { "41": { state: "OPEN", comments: 0, base: "main", head: "foreman/T1", sha: "main", checks: [], required: [] } } }));
  saveConfig(repo, { autonomy: { merging: { maxRisk: "high" } } });
  const held = "held: the base branch has no required checks on GitHub";
  const lines = statusView(repo, PLAIN, true).split("\n");
  const at = lines.findIndex((l) => l.startsWith("  T1"));
  expect(lines[at - 1]).toBe("Needs you");
  expect(lines[at + 1]!.trim()).toBe(held);
  expect(lines).not.toContain("Ready to merge");
  expect(gatherPane(repo).view.needsYou[0]!.gate).toEqual([held]);
  expect(gather(repo, undefined).ready[0]!.gate).toEqual([held]);
});

test("status says when the repo has no required checks, unless withoutChecks lets it merge anyway", () => {
  const repo = tempRepo();
  saveConfig(repo, { autonomy: { merging: { maxRisk: "low" } } });
  expect(statusText(repo, PLAIN, () => [])).toContain("main has no required checks on GitHub, so Foreman merges nothing");
  expect(statusText(repo, PLAIN, () => ["test"])).not.toContain("required checks on GitHub");
  saveConfig(repo, { autonomy: { merging: { maxRisk: "low", withoutChecks: true } } });
  expect(statusText(repo, PLAIN, () => [])).not.toContain("required checks on GitHub");
});

test("a decisions PR the merge gate holds shows its reasons under Needs you in status and the pane, and in the summary", () => {
  const repo = tempRepo();
  ensureForeman(repo);
  const d = propose(repo, { title: "Tags are lowercase", body: "One spelling", paths: [], supersedes: [], by: "T1" });
  updateDecision(repo, d.id, { status: "accepted", adr: { number: 1, file: "docs/decisions/0001-tags.md", pr: 50 } });
  const held = "held: the base branch has no required checks on GitHub";
  const seen = (state: string) => writeFileSync(join(repo.foreman, "watch.cursor"), JSON.stringify({ events: {}, prs: { "50": { state, comments: 0, sha: "abc", gate: [held] } } }));
  seen("OPEN");
  saveConfig(repo, { autonomy: { merging: { maxRisk: "low" } } });
  const lines = statusView(repo, PLAIN, true).split("\n");
  const at = lines.findIndex((l) => l.includes("The decisions PR"));
  expect(lines[at - 1]).toBe("Needs you");
  expect(lines[at]).toContain("PR open #50");
  expect(lines[at + 1]!.trim()).toBe(held);
  const pane = renderPane(gatherPane(repo), 100);
  const row = pane.findIndex((l) => l.includes("The decisions PR"));
  expect(pane[row - 1]).toBe("NEEDS YOU");
  expect(pane[row + 1]!.trim()).toBe(held);
  expect(renderSummary(gather(repo, undefined))).toContain("- The decisions PR #50 is held: the base branch has no required checks on GitHub");
  seen("MERGED");
  expect(statusView(repo, PLAIN, true)).not.toContain("The decisions PR");
  seen("OPEN");
  saveConfig(repo, { autonomy: { merging: { maxRisk: "none" } } });
  expect(statusView(repo, PLAIN, true)).not.toContain("The decisions PR");
});
