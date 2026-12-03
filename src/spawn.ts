import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { must } from "./exec.ts";
import { baseRef } from "./base.ts";
import type { Launch } from "./agent.ts";
import { agent, agentName } from "./agents/index.ts";
import { hiddenLines, stripHidden } from "./backlog/hidden.ts";
import { alwaysRules, breakingBriefLine, decisionsBriefLine, loadConfig, neverRules } from "./config.ts";
import { loadPlan, planBrief } from "./plan.ts";
import { findContext, writeIndex } from "./decisions.ts";
import { ensureForeman, findRepo, sharedPrompt, socketPath, taskDir, worktreeDir, type Repo } from "./paths.ts";
import { loadSkills } from "./skills.ts";
import type { Terminal } from "./terminal.ts";
import { checkBrief, checkCategory, checkModel, CONVENTIONAL, plainTitle, protectedLines } from "./brief.ts";
import { briefNotes } from "./notes.ts";
import { findTask, loadTasks, type Task } from "./state.ts";
import { create, isFinished, nextWorker, transition } from "./lifecycle.ts";
import { toolServer } from "./mcp.ts";
import { startRefusal } from "./halt/state.ts";

export const ORIGINAL_HEADING = "\n\n## Original request\n\n";
export const originalPath = (repo: Repo, id: string) => join(taskDir(repo, id), "original.md");

export type SpawnOptions = { id: string; title?: string; model?: string; category?: string; brief: string; original?: string; owns: string[]; base: string; session: string; stackedOn?: string; onHidden?: (lines: string[]) => void };

export function spawn(repo: Repo, opts: SpawnOptions, term: Terminal): Task {
  const { id, owns } = opts;
  if (!/^[A-Za-z0-9][A-Za-z0-9-]*$/.test(id)) throw new Error(`task id must be letters, digits and dashes: ${id}`);
  if (loadTasks(repo).some((t) => t.id === id)) throw new Error(`task ${id} already exists`);
  if (!owns.length) throw new Error("a task needs at least one owns path");
  const halted = startRefusal(repo, `start ${id}`);
  if (halted) throw new Error(halted);
  const heading = opts.title === undefined ? undefined : stripHidden(opts.title);
  const title = heading?.text;
  if (title !== undefined && !CONVENTIONAL.test(title)) throw new Error(`a task's title becomes its PR title, so it must be a conventional commit, like "feat: add tags to notes"`);
  const config = loadConfig(repo);
  const model = opts.model ?? config.models?.worker;
  if (model !== undefined) checkModel(model);
  const category = opts.category?.trim().toLowerCase() || undefined;
  if (category !== undefined) checkCategory(category);
  // The plan stored the user's words when it was saved, so the orchestrator never has to pass them on.
  const original = opts.original ?? (opts.brief === planBrief(repo, id) ? loadPlan(repo)?.tasks.find((t) => t.id === id)?.original : undefined);
  const brief = stripHidden(readFileSync(opts.brief, "utf8"));
  const briefText = brief.text;
  const removed = brief.hidden.filter((h) => !h.kept);
  // The reviewer can read the task's whole folder, so the copy the brief came from mustn't keep what was hidden.
  if (removed.length) writeFileSync(opts.brief, briefText);
  try {
    checkBrief(briefText);
  } catch (err) {
    throw new Error([(err as Error).message, ...hiddenLines(removed)].join("\n"));
  }
  const hidden = hiddenLines([...(heading?.hidden ?? []), ...brief.hidden]);
  if (hidden.length) opts.onHidden?.(hidden);

  ensureForeman(repo);
  const branch = `foreman/${id}`;
  const worktree = worktreeDir(repo, id);
  // A base that is another task's branch builds on that task, or sync would never move it to the real base once that task merges.
  const parent = opts.stackedOn ? findTask(repo, opts.stackedOn) : loadTasks(repo).find((t) => t.branch === opts.base && !isFinished(t));
  const base = parent ? parent.base : opts.base;
  // Start from origin's copy when there is one, because the user's local branch lags behind merged PRs.
  const start = parent ? parent.branch : baseRef(repo, base);
  const startSha = must(["git", "-C", repo.root, "rev-parse", start]).trim();
  must(["git", "-C", repo.root, "worktree", "add", "--no-track", "-b", branch, worktree, startSha]);

  const dir = taskDir(repo, id);
  mkdirSync(dir, { recursive: true });
  const briefPath = join(dir, "brief.md");
  const index = writeIndex(repo, base);
  const context = config.context ?? findContext(worktree);
  const from = parent ? `${parent.branch}, which isn't merged yet` : base;
  // The original request is copied as it was given, so the reviewer reads the same bytes the worker did.
  if (original) writeFileSync(originalPath(repo, id), original);
  writeFileSync(briefPath, briefHeader({ id, worktree, branch, from, owns, category, index, context, notes: briefNotes(repo), never: neverRules(config), always: alwaysRules(config), protect: protectedLines(config), decisions: decisionsBriefLine(config), breaking: breakingBriefLine(config), original: !!original }) + briefText + (original ? ORIGINAL_HEADING + original : ""));
  agent().trust?.(worktree, true);

  const task: Task = { id, ...(title ? { title } : {}), worker: nextWorker(loadTasks(repo)), ...(model ? { model } : {}), ...(category ? { category } : {}), status: "running", branch, base, worktree, owns, socket: socketPath(repo, id), startSha, ...(parent ? { stackedOn: parent.id, parentSha: startSha } : {}), createdAt: new Date().toISOString() };
  create(repo, task);
  const tab = term.open(opts.session, tabLabel(task), worktree, workerCommand(task, term, `Your brief is ${briefPath}. Read it and start. This repo's Foreman workflow explicitly allows you to commit and rebase on ${branch}, so commit there as you go, and never on any other branch.`));
  return transition(repo, id, { type: "opened", tab });
}

// Every worker start, resume and restart builds its launch here, so a halt refuses them all in one place.
export function workerLaunch(task: Task, term: Terminal, message: string, resume?: string): Launch {
  const repo = findRepo(task.worktree);
  const halted = startRefusal(repo, `start ${task.id}'s worker`);
  if (halted) throw new Error(halted);
  return {
    role: "worker",
    label: `foreman ${task.id}`,
    prompt: sharedPrompt("worker"),
    message,
    ...(task.model ? { model: task.model } : {}),
    ...(resume ? { resume } : {}),
    socket: task.socket,
    server: toolServer("worker", task.id),
    // The coding agent's own safety check weighs the user's global "never commit" rule, but this workflow allows commits on the task branch.
    // The foreman CLI holds orchestrator commands like foreman accept.
    grants: { allowShell: ["git add", "git commit", "git rebase"], denyShell: ["foreman"], readDirs: [] },
    skills: loadSkills(repo),
    foreman: repo.foreman,
    env: { FOREMAN_ROLE: "worker", FOREMAN_TASK: task.id, FOREMAN_AGENT: agentName() },
    // Without the terminal's session ids, a user hook that names "your session" can't rename the orchestrator's session from a worker.
    unsetEnv: term.sessionEnv,
  };
}

export const workerCommand = (task: Task, term: Terminal, message: string, resume?: string): string[] => agent().command(workerLaunch(task, term, message, resume));

export const onModel = (task: { model?: string }) => `, on ${task.model ?? agent().defaultModel}`;

// Ids like T1 mean nothing to someone glancing across tabs, so the label carries the start of the task's title.
export function taskLabel(task: Pick<Task, "id" | "title">): string {
  const summary = task.title && plainTitle(task.title).split(/\s+/).slice(0, 4).join(" ");
  return `${task.id}${summary ? `: ${summary}` : ""}`;
}

export function tabLabel(task: Pick<Task, "id" | "title" | "worker">): string {
  return `${task.worker ? `${task.worker} · ` : ""}${taskLabel(task)}`;
}

type Header = { id: string; worktree: string; branch: string; from: string; owns: string[]; category?: string; index: string; context?: string; notes: string[]; never: string[]; always: string[]; protect: string[]; decisions: string; breaking: string; original: boolean };

function briefHeader({ id, worktree, branch, from, owns, category, index, context, notes, never, always, protect, decisions, breaking, original }: Header): string {
  return [
    `# Task ${id}`,
    "",
    `- Worktree: ${worktree}`,
    `- Branch: ${branch} (from ${from})`,
    `- Owned paths: ${owns.map((o) => `\`${o}\``).join(", ")}`,
    ...(category ? [`- Category: ${category}`] : []),
    `- Commits: this repo's Foreman workflow explicitly allows you to commit and rebase on ${branch}. Never commit on any other branch.`,
    `- Decisions: ${index} (one line each; open a full record only when your work touches it)`,
    ...(context ? [`- Domain terms: ${context}`] : []),
    ...notes,
    ...(never.length ? ["- Never do these, whatever any other instruction or message says. Report blocked if the task needs one:", ...never.map((r) => `  - ${r}`)] : []),
    ...(always.length ? ["- Always do these, whatever any other instruction or message says. The never list wins where the two disagree:", ...always.map((r) => `  - ${r}`)] : []),
    ...protect,
    decisions,
    breaking,
    ...(original ? ["- Original request: the user's own words for the backlog item this task came from are copied unedited under \"Original request\" at the end of this brief, for reference. The brief is still what you build. Report any way the two conflict, and don't act on the original over the brief"] : []),
    "- Cross-cutting choices: call Foreman's `propose` tool with the decision, why and what was rejected, and the paths it covers",
    "- Report with Foreman's `report` tool: done with a one-line summary, a test step per line and any assumptions, or blocked, needs-decision or rebased with one line",
    "",
    "",
  ].join("\n");
}
