import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { knownRepos, pickRepo, recordRepo, registryFile, type KnownRepo } from "../src/registry.ts";

const scratch = () => realpathSync(mkdtempSync(join(tmpdir(), "foreman-registry-")));

function repoAt(dir: string): string {
  mkdirSync(join(dir, ".foreman"), { recursive: true });
  return dir;
}

test("the registry lives under XDG_STATE_HOME, or ~/.local/state without it", () => {
  expect(registryFile({ XDG_STATE_HOME: "/state" })).toBe("/state/foreman/repos.json");
  expect(registryFile({})).toEndWith("/.local/state/foreman/repos.json");
});

test("foreman up records each repo once, with the terminal it ran in", () => {
  const file = join(scratch(), "repos.json");
  const a = repoAt(join(scratch(), "app"));
  const b = repoAt(join(scratch(), "api"));
  recordRepo(a, "rex", file);
  recordRepo(b, "ghostty", file);
  recordRepo(a, "herdr", file);
  expect(knownRepos(file).map((r) => [r.root, r.terminal])).toEqual([[b, "ghostty"], [a, "herdr"]]);
});

test("a repo whose folder or .foreman folder is gone drops out of the file", () => {
  const file = join(scratch(), "repos.json");
  const kept = repoAt(join(scratch(), "kept"));
  const deleted = repoAt(join(scratch(), "deleted"));
  const removed = repoAt(join(scratch(), "removed"));
  for (const root of [kept, deleted, removed]) recordRepo(root, "rex", file);
  rmSync(deleted, { recursive: true });
  rmSync(join(removed, ".foreman"), { recursive: true });
  expect(knownRepos(file).map((r) => r.root)).toEqual([kept]);
  recordRepo(kept, "rex", file);
  expect(knownRepos(file)).toHaveLength(1);
});

test("no file means no repos", () => {
  expect(knownRepos(join(scratch(), "missing.json"))).toEqual([]);
});

test("foreman down finds a repo by its folder name or its path, and refuses a name two repos share", () => {
  const known = (root: string): KnownRepo => ({ root, startedAt: "" });
  const repos = [known("/code/app"), known("/work/app"), known("/code/api")];
  expect(pickRepo(repos, "api")).toEqual({ repo: repos[2]! });
  expect(pickRepo(repos, "/work/app")).toEqual({ repo: repos[1]! });
  expect(pickRepo(repos, "app", "/work")).toEqual({ repo: repos[1]! });
  const twice = pickRepo(repos, "app", "/elsewhere");
  expect("refused" in twice && twice.refused).toBe("2 repos are called app. Run foreman down with the path of the one you mean:\n  /code/app\n  /work/app");
  const unknown = pickRepo(repos, "web", "/elsewhere");
  expect("refused" in unknown && unknown.refused).toContain("Run foreman list");
});
