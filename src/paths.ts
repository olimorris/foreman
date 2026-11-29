import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { run } from "./exec.ts";

export type Repo = { root: string; foreman: string };

const repos = new Map<string, Repo>();

// Choosing the coding agent reads the repo's config, so a command that finds its repo too would otherwise run git twice.
export function findRepo(cwd = process.cwd()): Repo {
  const known = repos.get(cwd);
  if (known) return { ...known };
  const r = run(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd });
  if (r.code !== 0) throw new Error(`not inside a git repository: ${cwd}`);
  const root = dirname(realpathSync(r.stdout.trim()));
  repos.set(cwd, { root, foreman: join(root, ".foreman") });
  return { root, foreman: join(root, ".foreman") };
}

// Foreman's own files stay out of the user's commits without touching their .gitignore.
export function ensureForeman(repo: Repo): void {
  mkdirSync(join(repo.foreman, "tasks"), { recursive: true });
  const exclude = join(repo.root, ".git", "info", "exclude");
  const current = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
  if (!current.split("\n").includes(".foreman/")) {
    mkdirSync(join(repo.root, ".git", "info"), { recursive: true });
    appendFileSync(exclude, (current && !current.endsWith("\n") ? "\n" : "") + ".foreman/\n");
  }
}

export function taskDir(repo: Repo, id: string): string {
  return join(repo.foreman, "tasks", id);
}

export function worktreeDir(repo: Repo, id: string): string {
  return join(repo.foreman, "worktrees", id);
}

export function isInside(path: string, dir: string): boolean {
  const rel = relative(resolve(dir), resolve(path));
  return !rel.startsWith("..") && !isAbsolute(rel);
}

// Claude Code refuses a socket in a symlinked or shared directory, and macOS caps socket paths at ~104 bytes.
export function socketPath(repo: Repo, name: string): string {
  const dir = join(realpathSync(tmpdir()), `foreman-${Bun.hash(repo.root).toString(36).slice(0, 8)}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  return join(dir, `${name}.sock`);
}

// The main checkout may be on a feature branch, so its current branch says nothing about where work should land.
export function defaultBase(repo: Repo): string {
  const git = (...args: string[]) => run(["git", "-C", repo.root, ...args]);
  const remoteHead = git("symbolic-ref", "--short", "-q", "refs/remotes/origin/HEAD").stdout.trim();
  if (remoteHead) return remoteHead.replace(/^origin\//, "");
  const local = ["main", "master"].find((b) => git("rev-parse", "--verify", "-q", `refs/heads/${b}`).code === 0);
  return local ?? (git("symbolic-ref", "--short", "HEAD").stdout.trim() || "main");
}

// brew cleanup deletes the versioned Cellar folder after an upgrade, which would break the hooks of every running session.
export function stableRoot(root: string, exists: (path: string) => boolean = existsSync): string {
  const cellar = root.match(/^(.+)\/Cellar\/([^/]+)\/[^/]+\/libexec$/);
  if (!cellar) return root;
  const opt = join(cellar[1]!, "opt", cellar[2]!, "libexec");
  return exists(opt) ? opt : root;
}

export const pluginRoot = stableRoot(resolve(import.meta.dir, ".."));

// Each agent adds its own lines to these.
export const sharedPrompt = (role: "orchestrator" | "worker" | "reviewer", root = pluginRoot) => readFileSync(join(root, "prompts", `${role}.md`), "utf8");
