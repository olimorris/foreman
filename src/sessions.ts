import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { History } from "./agent.ts";
import { agent } from "./agents/index.ts";
import { loadConfig } from "./config.ts";
import type { Repo } from "./paths.ts";
import type { Task } from "./state.ts";

// Reviewers share the worker's folder and the user's own sessions share the repo's, so only recorded sessions count.
export const sessionsFile = (repo: Repo, taskId?: string) => (taskId ? join(repo.foreman, "tasks", taskId, "sessions") : join(repo.foreman, "orchestrator-sessions"));

export const loadSessions = (file: string) => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : []);

export function recordSession(file: string, id: string): void {
  if (loadSessions(file).includes(id)) return;
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, id + "\n");
}

/** A task's worker sessions, or the orchestrator's with no task, as the coding agent recorded them. */
export function history(repo: Repo, task?: Pick<Task, "id" | "worktree">): History {
  return agent().history(task?.worktree ?? repo.root, loadSessions(sessionsFile(repo, task?.id)), loadConfig(repo).budget?.prices);
}
