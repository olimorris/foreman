import { describe, expect, test } from "bun:test";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempRepo } from "../../test/helpers.ts";
import { maxRisk, prChanges, type Change, type PrView } from "../automerge.ts";
import { saveConfig, type MergeLimits } from "../config.ts";
import { must } from "../exec.ts";
import { decide, gateLines, holdOn, type Rules } from "../outlook.ts";
import type { Task } from "../state.ts";
import { statusText } from "../status.ts";
import { PLAIN } from "../style.ts";
import { startLines } from "../up.ts";
import { mergeGate, reasonText, type GateInput } from "./gate.ts";
import { isTest, policyLines, suggestedPolicy, type PolicyInput } from "./policy.ts";

const change = (file: string, lines: number | undefined = 10, deleted = false): Change => ({ file, deleted, ...(lines === undefined ? {} : { lines }) });
const binary = (file: string): Change => ({ file, deleted: false });
const limits: MergeLimits = { maxLines: 400, maxFiles: 15, maxRounds: 2, requireTests: true, categories: ["docs", "tests", "refactor"] };
const passing: Change[] = [change("src/a.ts"), change("test/a.test.ts")];
const input = (extra: Partial<PolicyInput> = {}): GateInput => ({
  required: ["test"], checks: [{ name: "test", state: "pass" }], baseline: { files: [], unlocated: false }, changed: () => [],
  policy: { limits, maxRisk: "low", protect: ["migrations/**"], risk: "low", rounds: 2, category: "refactor", changes: () => passing, ...extra },
});
const why = (extra: Partial<PolicyInput> = {}) => {
  const gate = mergeGate(input(extra));
  return gate.verdict === "allow" ? "allow" : gate.reasons.map(reasonText);
};
const only = (one: MergeLimits, extra: Partial<PolicyInput> = {}) => why({ limits: one, ...extra });

describe("each rule of the merge policy", () => {
  test("a PR within every rule is allowed", () => {
    expect(why()).toBe("allow");
  });

  test("maxLines allows up to the limit and holds above it", () => {
    const of = (lines: number) => ({ changes: () => [change("src/a.ts", lines - 1), change("b.ts", 1)] });
    expect(only({ maxLines: 400 }, of(400))).toBe("allow");
    expect(only({ maxLines: 400 }, of(401))).toEqual(["it changes 401 lines (maxLines is 400)"]);
  });

  test("maxLines holds a file whose lines can't be counted, and without maxLines it doesn't matter", () => {
    expect(only({ maxLines: 400 }, { changes: () => [binary("logo.png")] })).toEqual(["the lines it changes in logo.png couldn't be counted (maxLines is 400)"]);
    expect(only({ maxFiles: 1 }, { changes: () => [binary("logo.png")] })).toBe("allow");
  });

  test("maxFiles allows up to the limit and holds above it", () => {
    const files = (n: number) => ({ changes: () => Array.from({ length: n }, (_, i) => change(`src/${i}.ts`)) });
    expect(only({ maxFiles: 15 }, files(15))).toBe("allow");
    expect(only({ maxFiles: 15 }, files(16))).toEqual(["it changes 16 files (maxFiles is 15)"]);
  });

  test("maxRounds allows up to the limit, and holds above it or when the rounds aren't known", () => {
    expect(only({ maxRounds: 2 }, { rounds: 2 })).toBe("allow");
    expect(only({ maxRounds: 2 }, { rounds: 3 })).toEqual(["it took 3 review rounds (maxRounds is 2)"]);
    expect(only({ maxRounds: 2 }, { rounds: undefined })).toEqual(["its review rounds couldn't be counted (maxRounds is 2)"]);
  });

  test("requireTests allows source with a test added or changed, and a PR with no source", () => {
    const tests = (...changed: Change[]) => only({ requireTests: true }, { changes: () => changed });
    expect(tests(change("src/a.ts"), change("src/a.test.ts"))).toBe("allow");
    expect(tests(change("README.md"), change("package.json"), binary("logo.png"), change(".gitignore"))).toBe("allow");
    expect(tests(change("test/a.test.ts", 4, true))).toBe("allow");
  });

  test("requireTests holds source with no test, a deleted test, an untouched one or only a fixture", () => {
    const tests = (...changed: Change[]) => only({ requireTests: true }, { changes: () => changed });
    const held = ["it changes src/a.ts with no test added or changed (requireTests)"];
    expect(tests(change("src/a.ts"))).toEqual(held);
    expect(tests(change("src/a.ts"), change("test/a.test.ts", 20, true))).toEqual(held);
    expect(tests(change("src/a.ts"), change("test/a.test.ts", 0))).toEqual(held);
    expect(tests(change("src/a.ts"), change("test/fixtures/a.json"), change("test/README.md"))).toEqual(held);
    expect(tests(change("Makefile"), change("lib/a.zig"))).toEqual(["it changes Makefile and lib/a.zig with no test added or changed (requireTests)"]);
  });

  test("categories allows a task with a listed category, and holds another, none and an empty list", () => {
    const categories = ["docs", "tests"];
    expect(only({ categories }, { category: "docs" })).toBe("allow");
    expect(only({ categories }, { category: " Docs " })).toBe("allow");
    expect(only({ categories }, { category: "feature" })).toEqual(["its category is feature (categories allows docs and tests)"]);
    expect(only({ categories }, { category: undefined })).toEqual(["it has no category (categories allows docs and tests)"]);
    expect(only({ categories: [] }, { category: "docs" })).toEqual(["its category is docs (categories allows none)"]);
  });

  test("maxRisk allows up to the level, and holds above it or a verdict without a risk", () => {
    expect(why({ risk: "medium", maxRisk: "medium" })).toBe("allow");
    expect(why({ risk: "medium" })).toEqual(['its risk is medium (maxRisk is "low")']);
    expect(why({ risk: undefined })).toEqual(['its risk is medium (maxRisk is "low")']);
  });

  test("rules.protect allows a PR that touches no glob, and any match holds", () => {
    expect(why({ protect: ["migrations/**", ".github/workflows/**"] })).toBe("allow");
    const changes = () => [...passing, change("migrations/1.sql")];
    expect(why({ changes })).toEqual(["it touches protected path migrations/1.sql (rules.protect)"]);
  });

  test("a breaking PR holds whatever else passes", () => {
    expect(why({ breaking: "drops a flag" })).toEqual(["it's a breaking change: drops a flag"]);
  });

  test("changes that can't be listed hold when a rule needs them", () => {
    const held = ["its changes couldn't be listed to check them against the merge policy"];
    for (const one of [{ maxLines: 1 }, { maxFiles: 1 }, { requireTests: true }]) expect(only(one, { protect: [], changes: () => undefined })).toEqual(held);
    expect(only({ maxRounds: 2 }, { changes: () => undefined })).toEqual(held);
    expect(only({ maxRounds: 2 }, { protect: [], changes: () => undefined })).toBe("allow");
  });

  test("every rule that fires is named, beside the checks that failed", () => {
    const changes = () => [change("src/a.ts", 500), change("migrations/1.sql", 1), ...Array.from({ length: 14 }, (_, i) => change(`src/${i}.ts`, 0))];
    const gate = mergeGate({ ...input({ breaking: "drops a flag", risk: "high", rounds: 3, category: "feature", changes }), checks: [{ name: "test", state: "fail" }] });
    expect(gate.verdict === "hold" && gate.reasons.map((r) => r.why)).toEqual(["failed-checks", "breaking", "max-risk", "protect", "max-lines", "max-files", "require-tests", "max-rounds", "categories"]);
  });
});

test("a test file is known by its folder or its name in the languages Foreman meets", () => {
  for (const f of ["test/a.ts", "Tests/AppTests/LoginTests.swift", "src/a.test.tsx", "pkg/a_test.go", "test_a.py", "app/LoginTest.kt", "spec/a_spec.rb", "src/__tests__/a.js"]) expect([f, isTest(f)]).toEqual([f, true]);
  for (const f of ["src/latest.ts", "src/contest.ts", "src/a.ts", "test/README.md", "test/data.json"]) expect([f, isTest(f)]).toEqual([f, false]);
});

describe("the outlook with a merge policy", () => {
  const task = (extra: Partial<Task> = {}): Task => ({ id: "T1", status: "pr-open", branch: "foreman/T1", base: "main", worktree: "/w", owns: ["**"], socket: "", pr: 41, reviews: 1, category: "docs", createdAt: "", ...extra });
  const pr = (extra: Partial<PrView> = {}): PrView => ({ state: "OPEN", base: "main", head: "foreman/T1", sha: "abc", checks: [{ name: "test", state: "pass" }], required: ["test"], ...extra });
  const rules = (extra: Partial<Rules> = {}): Rules => ({ maxRisk: "low", verdict: { verdict: "approve", risk: "low" }, baseline: { files: [], unlocated: false }, protect: ["migrations/**"], changed: () => [], limits, changes: () => passing, raised: { calls: [], proposals: [] }, now: 0, ...extra });

  test("a PR within the policy merges, and the task's rounds and category are the ones checked", () => {
    expect(decide(task(), pr(), rules())).toEqual({ state: "merge" });
    const o = decide(task({ reviews: 3, category: undefined }), pr(), rules());
    expect(o.state).toBe("user");
    expect(gateLines(o)).toEqual(["held: it took 3 review rounds (maxRounds is 2)", "held: it has no category (categories allows docs, tests and refactor)"]);
  });

  test("breaking, risk and protected paths still hold, named together with the rules that fired", () => {
    const o = decide(task({ reviews: 3 }), pr(), rules({ verdict: { verdict: "approve", risk: "high", breaking: true }, changes: () => [change("migrations/1.sql"), change("test/a.test.ts")] }));
    expect(o.state).toBe("user");
    expect(holdOn(o)).toBeUndefined();
    expect(gateLines(o)).toEqual(["held: it's a breaking change: the reviewer marked it breaking", 'held: its risk is high (maxRisk is "low")', "held: it touches protected path migrations/1.sql (rules.protect)", "held: it took 3 review rounds (maxRounds is 2)"]);
  });

  test("each of breaking, risk and protected paths holds alone with a policy set", () => {
    for (const extra of [{ verdict: { verdict: "approve" as const, risk: "low" as const, breaking: true } }, { verdict: { verdict: "approve" as const, risk: "medium" as const } }, { changes: () => [change("migrations/1.sql"), change("test/a.test.ts")] }]) expect(decide(task(), pr(), rules(extra)).state).toBe("user");
  });

  test("a PR that breaks a rule while a required check hasn't registered goes to the user, and changes that can't be read hold", () => {
    expect(decide(task({ reviews: 3 }), pr({ checks: [], checksComing: true }), rules()).state).toBe("user");
    expect(decide(task(), pr(), rules({ changes: undefined })).state).toBe("user");
  });

  test("a PR that moves a file out of a protected path holds with limits set", () => {
    const o = decide(task(), pr(), rules({ limits: { maxRounds: 2 }, changes: () => [change("migrations/1.sql", 5, true), change("1.sql", 5)] }));
    expect(gateLines(o)).toEqual(["held: it touches protected path migrations/1.sql (rules.protect)"]);
  });

  test("with no limits, the same PR merges as it did without a policy", () => {
    expect(decide(task({ reviews: 9, category: undefined }), pr(), rules({ limits: undefined, changes: () => [change("src/a.ts", 9999)] }))).toEqual({ state: "merge" });
  });
});

test("the changes come from git, with lines, deletions, odd names, moves out of a folder and binary files", () => {
  const repo = tempRepo();
  const git = (...args: string[]) => must(["git", "-C", repo.root, ...args]);
  const write = (file: string, text: string | Uint8Array) => writeFileSync(join(repo.root, file), text);
  mkdirSync(join(repo.root, "migrations"));
  write("migrations/1.sql", "create table notes;\n".repeat(5));
  write("old.test.ts", "one\ntwo\n");
  git("add", "."), git("commit", "-qm", "base"), git("checkout", "-qb", "foreman/T1");
  renameSync(join(repo.root, "migrations/1.sql"), join(repo.root, "1.sql"));
  rmSync(join(repo.root, "old.test.ts"));
  write("é\n.ts", "a\n");
  write(":x.ts", "a\n");
  write("logo.bin", new Uint8Array([0, 1, 2]));
  git("add", "."), git("commit", "-qm", "change"), git("checkout", "-q", "main");
  const changes = prChanges(repo, "main", "foreman/T1")!;
  expect(changes.sort((a, b) => (a.file < b.file ? -1 : 1))).toEqual([
    { file: "1.sql", lines: 5, deleted: false },
    { file: ":x.ts", lines: 1, deleted: false },
    { file: "logo.bin", deleted: false },
    { file: "migrations/1.sql", lines: 5, deleted: true },
    { file: "old.test.ts", lines: 2, deleted: true },
    { file: "é\n.ts", lines: 1, deleted: false },
  ]);
  expect(prChanges(repo, "main", "nowhere")).toBeUndefined();
});

describe("the policy in force", () => {
  test("prints in foreman up and status when Foreman merges and a limit is set", () => {
    const repo = tempRepo();
    const line = "Merge policy: Foreman merges low-risk PRs (maxRisk), at most 400 lines changed (maxLines), only category docs (categories), nothing under *.lock (rules.protect)";
    saveConfig(repo, { autonomy: { merging: { maxRisk: "none", maxLines: 400 } } });
    expect(policyLines(repo)).toEqual([]);
    saveConfig(repo, { autonomy: { merging: { maxRisk: "low", maxLines: 400, categories: ["docs"] } }, rules: { protect: ["*.lock"] } });
    expect(startLines(repo, () => ["test"])).toEqual([line]);
    expect(statusText(repo, PLAIN, () => ["test"])).toContain(line);
    saveConfig(repo, { autonomy: { merging: { maxRisk: "low", requireTests: false } } });
    expect(policyLines(repo)).toEqual([]);
  });

  test("a bad value merges nothing, and foreman up and status name it", () => {
    const repo = tempRepo();
    saveConfig(repo, { autonomy: { merging: { maxRisk: "low", maxLines: "400" as unknown as number } } });
    expect(maxRisk(repo)).toBe("none");
    const problem = 'autonomy.merging.maxLines in .foreman/config.json must be a whole number above 0, not "400"';
    expect(startLines(repo, () => ["test"])).toEqual([`${problem}. Until you fix it, you merge every PR`]);
    expect(statusText(repo, PLAIN, () => ["test"])).toContain(problem);
  });
});

test("the suggested policy requires tests only where there are some, and protects package.json only where there is one", () => {
  const none = suggestedPolicy(["App/main.swift"]);
  expect(none.limits).toEqual({ maxLines: 400, maxFiles: 15, maxRounds: 2, categories: ["docs", "tests", "refactor"] });
  expect(none.protect).toEqual([".github/workflows/**", "**/migrations/**", "**/*.lock", ".foreman/**", "**/CODEOWNERS"]);
  const both = suggestedPolicy(["package.json", "src/a.test.ts"]);
  expect(both.limits.requireTests).toBe(true);
  expect(both.protect).toContain("**/package.json");
});
