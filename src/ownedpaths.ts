import { homedir } from "node:os";
import type { OwnedPath, PathFinding } from "./agent.ts";
import { agent } from "./agents/index.ts";
import { run } from "./exec.ts";
import type { Repo } from "./paths.ts";
import { recordBlocks, type PermissionBlock } from "./permissions.ts";
import type { Task } from "./state.ts";

const MANY = 50;

// A glob or a folder stands for the repo files under it, which is what the agent's rules are matched against.
export function ownedFiles(repo: Repo, paths: string[]): OwnedPath[] {
  const listed = run(["git", "-C", repo.root, "ls-files", "-co", "--exclude-standard"]);
  const all = listed.code === 0 ? listed.stdout.split("\n").filter(Boolean) : [];
  return paths.map((path) => {
    const clean = path.replace(/^\.\//, "");
    const folder = clean.replace(/\/+$/, "");
    const glob = /[*?[{]/.test(clean) ? new Bun.Glob(clean) : undefined;
    const files = all.filter((f) => (glob ? glob.match(f) : f === folder || f.startsWith(`${folder}/`)));
    return { path, files: files.slice(0, MANY) };
  });
}

/** The owned paths the task's worker will be asked about, or can never edit, by the permissions it loads. */
export function checkOwned(repo: Repo, task: Pick<Task, "worktree">, paths: string[]): PathFinding[] {
  const check = agent().pathPermissions;
  if (!check) return [];
  return check({ root: repo.root, worktree: task.worktree, home: homedir(), owned: ownedFiles(repo, paths) });
}

const named = (f: PathFinding) => (f.file && f.file !== f.owned ? `\`${f.owned}\` (which includes \`${f.file}\`)` : `\`${f.owned}\``);

export function findingLine(task: Pick<Task, "id">, f: PathFinding): string {
  if (f.outcome === "deny") {
    return `${task.id} owns ${named(f)}, but \`${f.rule}\` in ${f.settings} refuses every edit to it, so its worker can never edit it. Give that change to the user or drop it from the task.`;
  }
  return `${task.id} owns ${named(f)}, and \`${f.rule}\` in ${f.settings} makes its worker ask before every edit to it, so it will wait at a permission prompt. Ask the user now, as a question and before the worker reaches that edit, so they can be ready to answer it.`;
}

/** Remembers each finding as a block, so status and the pane list it under "Needs you" until the task finishes or the user deals with it. */
export function recordFindings(repo: Repo, task: Pick<Task, "id" | "worker">, findings: PathFinding[]): void {
  const who = { role: "worker" as const, task: task.id, ...(task.worker ? { worker: task.worker } : {}) };
  const at = new Date().toISOString();
  const blocks: PermissionBlock[] = findings.map((f) => ({
    ...who, id: `owned:${task.id}:${f.owned}:${f.rule}`, at, kind: f.outcome === "deny" ? "will-refuse" : "will-ask", tool: "Edit", action: "edit",
    target: f.file && f.file !== f.owned ? f.file : f.owned, rule: f.rule, reason: f.settings,
  }));
  recordBlocks(repo, blocks);
}

/** Checks the owned paths, records what it finds and returns the lines for the tool's result. */
export function warnAboutOwned(repo: Repo, task: Pick<Task, "id" | "worker" | "worktree">, paths: string[]): string[] {
  const findings = checkOwned(repo, task, paths);
  recordFindings(repo, task, findings);
  return findings.map((f) => findingLine(task, f));
}
