import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agent } from "./agents/index.ts";
import { socketPath, taskDir, type Repo } from "./paths.ts";
import type { Terminal } from "./terminal.ts";
import type { Task } from "./state.ts";

// Typing long text into the TUI drops characters and Enters, so the fallback types only a pointer to a file.
export function sendToTask(repo: Repo, task: Task, text: string, term: Terminal): "socket" | "typed" {
  const body = `[foreman] ${text}`;
  if (agent().send(task.socket, body)) return "socket";
  if (!task.tab) throw new Error(`task ${task.id} has no socket and no tab to type into`);
  const inbox = join(taskDir(repo, task.id), "inbox");
  mkdirSync(inbox, { recursive: true });
  const file = join(inbox, `${Date.now()}.md`);
  writeFileSync(file, body + "\n");
  term.send(task.tab, `Foreman message waiting: read ${file} and act on it.`);
  return "typed";
}

export function notifyOrchestrator(repo: Repo, text: string): boolean {
  return agent().send(socketPath(repo, "orchestrator"), text);
}
