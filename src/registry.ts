import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { jsonStore } from "./store.ts";

export type KnownRepo = { root: string; terminal?: string; startedAt: string };

export function registryFile(env: Record<string, string | undefined> = process.env): string {
  const state = env.XDG_STATE_HOME || join(homedir(), ".local", "state");
  return join(state, "foreman", "repos.json");
}

const store = (file: string) => jsonStore<{ repos: KnownRepo[] }>(file, () => ({ repos: [] }));

export function recordRepo(root: string, terminal: string | undefined, file = registryFile(), now = new Date()): void {
  store(file).update((saved) => {
    saved.repos = [...(saved.repos ?? []).filter((r) => r.root !== root), { root, ...(terminal ? { terminal } : {}), startedAt: now.toISOString() }];
  });
}

const stillThere = (r: KnownRepo) => existsSync(join(r.root, ".foreman"));

// A repo whose folder was deleted or that ran foreman remove has nothing left to list, so it leaves the file too.
export function knownRepos(file = registryFile()): KnownRepo[] {
  if (!existsSync(file)) return [];
  return store(file).update((saved) => {
    saved.repos = (saved.repos ?? []).filter(stillThere);
    return [...saved.repos].sort((a, b) => repoName(a).localeCompare(repoName(b)) || a.root.localeCompare(b.root));
  });
}

export const repoName = (r: Pick<KnownRepo, "root">) => basename(r.root);

export type RepoChoice = { repo: KnownRepo } | { refused: string };

export function pickRepo(repos: KnownRepo[], arg: string, cwd = process.cwd()): RepoChoice {
  const given = resolve(cwd, arg);
  const path = existsSync(given) ? realpathSync(given) : given;
  const byPath = repos.find((r) => r.root === path);
  if (byPath) return { repo: byPath };
  const named = repos.filter((r) => repoName(r) === arg);
  if (named.length === 1) return { repo: named[0]! };
  if (named.length > 1) return { refused: [`${named.length} repos are called ${arg}. Run foreman down with the path of the one you mean:`, ...named.map((r) => `  ${r.root}`)].join("\n") };
  return { refused: `Foreman has no run in a repo called ${arg}. Run foreman list to see the repos it knows.` };
}
