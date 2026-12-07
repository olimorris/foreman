import { baseRef } from "./base.ts";
import { loadConfig, maxRiskOf, mergeLimits, type MaxRisk } from "./config.ts";
import { run } from "./exec.ts";
import { owned } from "./ownership/globs.ts";
import type { Repo } from "./paths.ts";
import { latest, type Verdict } from "./rounds.ts";
import type { Task } from "./state.ts";

export type Check = { name: string; state: "pass" | "fail" | "pending" };
// seenAt is when the watcher first saw the PR at this head commit. ci is whether the repo has CI, unknown when GitHub couldn't say. required is the checks GitHub requires on its base, missing when they couldn't be read. userDraft is a draft the user made by hand, not one Foreman keeps until the gate passes.
export type PrView = { state: string; base?: string; head?: string; sha?: string; draft?: boolean; checks?: Check[]; seenAt?: number; checksComing?: boolean; ci?: boolean; required?: string[]; userDraft?: boolean };
export type Risk = Verdict["risk"];
export type Merge = { id: string; number: number; sha: string };

const RISKS: Risk[] = ["low", "medium", "high"];

// A bad value counts as "none", so a typo never lets Foreman merge. foreman status shows the problem.
export function maxRisk(repo: Repo): MaxRisk {
  try {
    const config = loadConfig(repo);
    mergeLimits(config);
    return maxRiskOf(config);
  } catch {
    return "none";
  }
}

// The reviewer fills a missing risk with medium, so an old verdict without one counts as medium here too.
export const aboveRisk = (risk: Risk | undefined, max: Risk): boolean => RISKS.indexOf(risk ?? "medium") > RISKS.indexOf(max);

export type LatestVerdict = Pick<Verdict, "verdict" | "breaking" | "breaking_note"> & { risk?: Risk };

export const latestVerdict = (repo: Repo, task: Task): LatestVerdict | undefined => latest(repo, task)?.verdict;

// Returns the changed files that match a protected glob, an empty list when the files are unknown, or undefined when nothing is protected.
export function protectedHits(protect: string[], changed: string[] | undefined): string[] | undefined {
  if (!protect.length) return undefined;
  if (!changed) return [];
  const hits = changed.filter((f) => owned(f, protect));
  return hits.length ? hits : undefined;
}

// Against origin's base, since the user's local base lags behind merged PRs and would add their files to the list.
export function changedFiles(repo: Repo, base: string, head: string): string[] | undefined {
  const r = run(["git", "-C", repo.root, "diff", "--name-only", `${baseRef(repo, base)}...${head}`]);
  return r.code === 0 ? r.stdout.split("\n").filter(Boolean) : undefined;
}

// lines is missing for a file git can't count lines in, such as an image.
export type Change = { file: string; lines?: number; deleted: boolean };

/** Every file a PR changes. A moved file counts as one deleted and one added, so moving a file out of a protected path still shows. */
export function prChanges(repo: Repo, base: string, head: string): Change[] | undefined {
  const r = run(["git", "-C", repo.root, "diff", "-z", "--raw", "--numstat", "--no-renames", "--no-ext-diff", "--no-textconv", `${baseRef(repo, base)}...${head}`]);
  if (r.code !== 0) return undefined;
  const words = r.stdout.split("\0");
  const deleted = new Set<string>();
  const changes: Change[] = [];
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    if (word.startsWith(":")) {
      const file = words[++i]!;
      if (word.endsWith(" D")) deleted.add(file);
    } else if (word) {
      const [, added, removed, file] = word.match(/^(\d+|-)\t(\d+|-)\t([^]+)$/) ?? [];
      if (file === undefined) return undefined;
      changes.push({ file, deleted: deleted.has(file), ...(added === "-" ? {} : { lines: Number(added) + Number(removed) }) });
    }
  }
  return changes;
}

type Rollup = { __typename?: string; name?: string; context?: string; status?: string; conclusion?: string; state?: string };

const PASSED = ["SUCCESS", "NEUTRAL", "SKIPPED"];

// gh mixes GitHub Actions check runs with the older commit statuses, and they spell their results differently.
export function checksOf(rollup: Rollup[] = []): Check[] {
  return rollup.map((c) => {
    const name = c.name || c.context || "an unnamed check";
    if (c.__typename === "StatusContext") return { name, state: c.state === "SUCCESS" ? "pass" : c.state === "PENDING" || c.state === "EXPECTED" ? "pending" : "fail" };
    if (c.status !== "COMPLETED") return { name, state: "pending" };
    return { name, state: PASSED.includes(c.conclusion ?? "") ? "pass" : "fail" };
  });
}

export type MergeMethod = "squash" | "merge" | "rebase";
export type Allowed = { squashMergeAllowed?: boolean; mergeCommitAllowed?: boolean; rebaseMergeAllowed?: boolean };

export function mergeMethod(allowed: Allowed): MergeMethod {
  if (allowed.squashMergeAllowed) return "squash";
  if (allowed.mergeCommitAllowed) return "merge";
  return allowed.rebaseMergeAllowed ? "rebase" : "squash";
}

export function repoMergeMethod(root: string): MergeMethod {
  const r = run(["gh", "repo", "view", "--json", "squashMergeAllowed,mergeCommitAllowed,rebaseMergeAllowed"], { cwd: root });
  try {
    return mergeMethod(r.code === 0 ? JSON.parse(r.stdout) : {});
  } catch {
    return "squash";
  }
}

// Returns why the merge failed, or undefined once it merged.
export function mergePr(root: string, pr: Merge, method: MergeMethod): string | undefined {
  // A push after the checks ran would otherwise merge code nobody checked.
  const r = run(["gh", "pr", "merge", String(pr.number), `--${method}`, "--match-head-commit", pr.sha], { cwd: root });
  if (r.code === 0) return undefined;
  return (r.stderr || r.stdout).trim().split("\n")[0] || `gh pr merge exited with ${r.code}`;
}
