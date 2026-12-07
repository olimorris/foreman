import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Check, PrView } from "../src/automerge.ts";
import { saveConfig } from "../src/config.ts";
import { must } from "../src/exec.ts";
import { checksComing, decide, decideDecisions, decisionsHoldLine, gateLines, hasCi, holdLine, outlook, rulesFor, runsOnPrs, type DecisionsRules, type Rules } from "../src/outlook.ts";
import type { Reason } from "../src/merging/gate.ts";
import { parsePlan, savePlan } from "../src/plan.ts";
import type { Repo } from "../src/paths.ts";
import type { Task } from "../src/state.ts";
import { tempRepo, writeRound } from "./helpers.ts";

const task = (extra: Partial<Task> = {}): Task => ({ id: "T1", status: "pr-open", branch: "foreman/T1", base: "main", worktree: "/w/T1", owns: ["migrations/"], socket: "", pr: 41, createdAt: "", ...extra });
const pass: Check = { name: "test", state: "pass" };
const pr = (extra: Partial<PrView> = {}): PrView => ({ state: "OPEN", base: "main", head: "foreman/T1", sha: "abc", checks: [pass], required: ["test"], ...extra });
const clean = { files: [], unlocated: false };
const missing: Reason[] = [{ why: "missing-checks", checks: ["test"] }];
const rules = (extra: Partial<Rules> = {}): Rules => ({ maxRisk: "low", verdict: { verdict: "approve", risk: "low" }, baseline: clean, protect: [], changed: () => [], changes: () => [], raised: { calls: [], proposals: [] }, now: 0, ...extra });

describe("the merge outlook", () => {
  test("an approved PR with passing checks is one Foreman merges", () => {
    expect(decide(task(), pr(), rules())).toEqual({ state: "merge" });
  });

  test("when the user merges every PR, an unapproved verdict or a task not delivered yet, it's not Foreman's to merge", () => {
    expect(decide(task(), pr(), rules({ maxRisk: "none" }))).toEqual({ state: "ineligible" });
    expect(decide(task(), pr(), rules({ verdict: { verdict: "changes", risk: "low" } }))).toEqual({ state: "ineligible" });
    expect(decide(task(), pr(), rules({ verdict: undefined }))).toEqual({ state: "ineligible" });
    expect(decide(task({ status: "done" }), pr(), rules())).toEqual({ state: "ineligible" });
  });

  test("a draft, closed, headless, foreign or stacked PR is not Foreman's to merge", () => {
    for (const view of [pr({ draft: true }), pr({ state: "MERGED" }), pr({ state: "CLOSED" }), pr({ sha: undefined }), pr({ head: "release-please--branches--main" }), pr({ base: "foreman/T0" }), pr({ base: undefined })]) {
      expect(decide(task(), view, rules())).toEqual({ state: "ineligible" });
    }
  });

  test("pending checks wait, and failing checks name the ones that failed", () => {
    expect(decide(task(), pr({ checks: [pass, { name: "lint", state: "pending" }] }), rules())).toEqual({ state: "checks", gate: [{ why: "pending-checks", checks: ["lint"] }] });
    expect(decide(task(), pr({ checks: [pass, { name: "lint", state: "fail" }, { name: "e2e", state: "pending" }] }), rules())).toEqual({ state: "failing", failing: ["lint"], gate: [{ why: "pending-checks", checks: ["e2e"] }, { why: "failed-checks", checks: ["lint"] }] });
  });

  test("a PR above maxRisk waits for the user, and a verdict without a risk counts as medium", () => {
    expect(decide(task(), pr(), rules({ verdict: { verdict: "approve", risk: "high" }, maxRisk: "medium" }))).toEqual({ state: "user", hold: { tooRisky: "high", maxRisk: "medium" } });
    expect(decide(task(), pr(), rules({ verdict: { verdict: "approve" } }))).toEqual({ state: "user", hold: { tooRisky: "medium", maxRisk: "low" } });
    expect(decide(task(), pr(), rules({ verdict: { verdict: "approve", risk: "medium" }, maxRisk: "medium" }))).toEqual({ state: "merge" });
    expect(decide(task(), pr(), rules({ verdict: { verdict: "approve", risk: "high" }, maxRisk: "high" }))).toEqual({ state: "merge" });
  });

  test("a PR touching a protected path waits for the user, with the paths it touches", () => {
    const protect = ["migrations/**"];
    expect(decide(task(), pr(), rules({ protect, changed: () => ["src/a.ts", "migrations/1.sql"] }))).toEqual({ state: "user", hold: { protected: ["migrations/1.sql"] } });
    expect(decide(task(), pr(), rules({ protect, changed: () => undefined }))).toEqual({ state: "user", hold: { protected: [] } });
    expect(decide(task(), pr(), rules({ protect, changed: () => ["src/a.ts"] }))).toEqual({ state: "merge" });
  });

  test("the files are listed against the PR's base and head, or the task's branch without a PR view, and not at all without a protect list", () => {
    const asked: string[] = [];
    const changed = (base: string, head: string) => (asked.push(`${base}...${head}`), []);
    decide(task(), pr(), rules({ protect: ["migrations/**"], changed }));
    decide(task(), undefined, rules({ protect: ["migrations/**"], changed }));
    decide(task(), pr(), rules({ changed }));
    expect(asked).toEqual(["main...abc", "main...foreman/T1"]);
  });

  test("a PR marked breaking waits for the user at any maxRisk, ahead of risk and protected paths", () => {
    const verdict = { verdict: "approve" as const, risk: "high" as const, breaking: true, breaking_note: "removes the foreman plan command" };
    for (const maxRisk of ["low", "medium", "high"] as const) {
      expect(decide(task(), pr(), rules({ maxRisk, verdict, protect: ["**"], changed: () => ["a"] }))).toEqual({ state: "user", hold: { breaking: "removes the foreman plan command" } });
    }
    expect(decide(task(), pr(), rules({ verdict: { verdict: "approve", risk: "low", breaking: true } }))).toEqual({ state: "user", hold: { breaking: "the reviewer marked it breaking" } });
    expect(decide(task(), pr(), rules({ verdict: { verdict: "approve", risk: "low", breaking: false } }))).toEqual({ state: "merge" });
    expect(holdLine({ breaking: "removes the foreman plan command" })).toBe("waits for you: it's a breaking change, removes the foreman plan command");
  });

  test("risk is the reason given when a PR is both too risky and protected", () => {
    expect(decide(task(), pr(), rules({ verdict: { verdict: "approve", risk: "high" }, protect: ["**"], changed: () => ["a"] }))).toEqual({ state: "user", hold: { tooRisky: "high", maxRisk: "low" } });
  });

  test("a PR with none of its required checks waits for the user", () => {
    expect(decide(task(), pr({ checks: [] }), rules())).toEqual({ state: "user", gate: missing });
    expect(decide(task(), pr({ checks: undefined }), rules())).toEqual({ state: "user", gate: missing });
    expect(decide(task(), pr({ checks: [{ name: "lint", state: "pass" }] }), rules())).toEqual({ state: "user", gate: missing });
  });

  test("a PR on a repo with no required checks never merges, whether or not checks ran on it", () => {
    for (const checks of [[], [pass]]) {
      for (const ci of [true, false, undefined]) {
        for (const checksComing of [true, false, undefined]) {
          expect(decide(task(), pr({ checks, ci, checksComing, required: [] }), rules({ maxRisk: "high" }))).toEqual({ state: "user", gate: [{ why: "no-required-checks" }] });
        }
      }
    }
  });

  test("a PR whose required checks couldn't be read waits for the user", () => {
    expect(decide(task(), pr({ required: undefined }), rules())).toEqual({ state: "user", gate: [{ why: "required-checks-unreadable" }] });
  });

  test("a PR that changes a file the baseline fails in waits for the user, and so does any PR when the baseline can't be read", () => {
    const baseline = { files: ["test/a.test.ts"], unlocated: false };
    expect(decide(task(), pr(), rules({ baseline, changed: () => ["src/a.ts", "test/a.test.ts"] }))).toEqual({ state: "user", gate: [{ why: "baseline-fails", files: ["test/a.test.ts"] }] });
    expect(decide(task(), pr(), rules({ baseline, changed: () => ["src/a.ts"] }))).toEqual({ state: "merge" });
    expect(decide(task(), pr(), rules({ baseline: undefined }))).toEqual({ state: "user", gate: [{ why: "baseline-unreadable" }] });
  });

  test("a PR with missing checks waits for them to start for five minutes from when its head was first seen", () => {
    const now = 10 * 60_000;
    expect(decide(task(), pr({ checks: [], seenAt: now - 60_000 }), rules({ now }))).toEqual({ state: "checks", gate: missing });
    expect(decide(task(), pr({ checks: [], seenAt: now - 5 * 60_000 }), rules({ now }))).toEqual({ state: "user", gate: missing });
  });

  test("a PR with no checks waits while GitHub says checks are coming, and no longer than that, whatever the time", () => {
    const now = 10 * 60_000;
    expect(decide(task(), pr({ checks: [], seenAt: now - 60 * 60_000, checksComing: true }), rules({ now }))).toEqual({ state: "checks", gate: missing });
    expect(decide(task(), pr({ checks: [], seenAt: now, checksComing: false }), rules({ now }))).toEqual({ state: "user", gate: missing });
  });

  test("a fresh PR in a repo with CI keeps waiting when only idle app suites are registered, until the grace ends", () => {
    const now = 10 * 60_000;
    const idle = { checks: [], checksComing: false, ci: true };
    expect(decide(task(), pr({ ...idle, seenAt: now - 10_000 }), rules({ now }))).toEqual({ state: "checks", gate: missing });
    expect(decide(task(), pr({ ...idle, seenAt: now - 5 * 60_000 }), rules({ now }))).toEqual({ state: "user", gate: missing });
  });

  test("every other guard still holds a PR with no checks", () => {
    const bare = pr({ checks: [], checksComing: false, ci: false, required: [] });
    const gate: Reason[] = [{ why: "no-required-checks" }];
    expect(decide(task(), bare, rules({ verdict: { verdict: "approve", risk: "high" } }))).toEqual({ state: "user", hold: { tooRisky: "high", maxRisk: "low" }, gate });
    expect(decide(task(), bare, rules({ verdict: { verdict: "approve", risk: "low", breaking: true, breaking_note: "drops a flag" } }))).toEqual({ state: "user", hold: { breaking: "drops a flag" }, gate });
    expect(decide(task(), bare, rules({ protect: ["bun.lock"], changed: () => ["bun.lock"] }))).toEqual({ state: "user", hold: { protected: ["bun.lock"] }, gate });
    expect(decide(task(), bare, rules({ verdict: { verdict: "changes", risk: "low" } }))).toEqual({ state: "ineligible" });
    expect(decide(task(), bare, rules({ maxRisk: "none" }))).toEqual({ state: "ineligible" });
    expect(decide(task(), { ...bare, head: "release-please--main" }, rules())).toEqual({ state: "ineligible" });
  });

  test("a repo has CI when a workflow on its base runs on pull requests, or a recent merged PR had checks", () => {
    const release = "on:\n  push:\n    branches: [main]\n";
    expect(runsOnPrs([release, "on:\n  pull_request:\n"])).toBe(true);
    expect(runsOnPrs(["on: [push, pull_request_target]"])).toBe(true);
    expect(runsOnPrs(["on:\n  merge_group:\n"])).toBe(true);
    expect(runsOnPrs([release])).toBe(false);
    let asked = 0;
    expect(hasCi(["on: pull_request"], () => (asked++, false))).toBe(true);
    expect(asked).toBe(0);
    expect(hasCi([release], () => true)).toBe(true);
    expect(hasCi([], () => false)).toBe(false);
    expect(hasCi([], () => undefined)).toBeUndefined();
  });

  test("checks are coming while an Actions suite or one with runs is unfinished, and a queued suite with no runs doesn't count", () => {
    expect(checksComing([{ app: "github-actions", status: "queued", runs: 0 }, { app: "claude", status: "queued", runs: 0 }])).toBe(true);
    expect(checksComing([{ app: "greptile-apps", status: "in_progress", runs: 1 }])).toBe(true);
    expect(checksComing([{ app: "claude", status: "queued", runs: 0 }, { app: "mintlify", status: "queued", runs: 0 }, { app: "github-actions", status: "completed", runs: 1 }])).toBe(false);
    expect(checksComing([])).toBeUndefined();
    expect(checksComing(undefined)).toBeUndefined();
  });

  test("a held PR whose checks haven't settled still says why it will wait for the user", () => {
    const risky = rules({ verdict: { verdict: "approve", risk: "high" } });
    expect(decide(task(), pr({ checks: [{ name: "test", state: "pending" }] }), risky)).toEqual({ state: "checks", hold: { tooRisky: "high", maxRisk: "low" }, gate: [{ why: "pending-checks", checks: ["test"] }] });
    expect(decide(task(), pr({ checks: [{ name: "test", state: "fail" }] }), risky)).toEqual({ state: "failing", failing: ["test"], hold: { tooRisky: "high", maxRisk: "low" }, gate: [{ why: "failed-checks", checks: ["test"] }] });
  });

  test("without a PR view the checks count as not run yet, and holds still show", () => {
    expect(decide(task(), undefined, rules())).toEqual({ state: "checks" });
    expect(decide(task(), undefined, rules({ protect: ["migrations/**"], changed: () => ["migrations/1.sql"] }))).toEqual({ state: "checks", hold: { protected: ["migrations/1.sql"] } });
  });

  test("each hold reads as a line for status and the pane", () => {
    expect(holdLine({ tooRisky: "medium", maxRisk: "low" })).toBe('waits for you: risk medium is above maxRisk "low", where Foreman merges low-risk PRs');
    expect(holdLine({ protected: ["migrations/1.sql", "bun.lock"] })).toBe("waits for you: touches protected paths migrations/1.sql, bun.lock");
    expect(holdLine({ protected: [] })).toBe("waits for you: it may touch a protected path, as its changed files couldn't be listed");
    expect(gateLines({ state: "user", gate: [{ why: "no-required-checks" }, ...missing] })).toEqual(["held: the base branch has no required checks on GitHub", "held: required check test hasn't run on it"]);
  });
});

test("outlook reads autonomy.merging, the verdict, the config and the changed files from the repo", () => {
  const repo = tempRepo();
  const git = (...args: string[]) => must(["git", "-C", repo.root, ...args]);
  git("checkout", "-qb", "foreman/T1");
  mkdirSync(join(repo.root, "migrations"));
  writeFileSync(join(repo.root, "migrations", "1.sql"), "create table notes;\n");
  git("add", ".");
  git("commit", "-qm", "add a migration");
  git("checkout", "-q", "main");
  writeRound(repo, "T1", 1, { verdict: { verdict: "approve", summary: "", issues: [], risk: "low", risk_note: "", decisions_touched: [] } });

  const writeBaseline = (repo: Repo, runs: object[]) => {
    mkdirSync(join(repo.foreman, "baseline"), { recursive: true });
    writeFileSync(join(repo.foreman, "baseline", "result.json"), JSON.stringify({ base: "main", runs }));
  };
  writeBaseline(repo, [{ code: 0 }]);
  const delivered = task({ reviews: 1 });
  expect(outlook(repo, delivered)).toEqual({ state: "ineligible" });
  saveConfig(repo, { autonomy: { merging: { maxRisk: "low" } } });
  expect(outlook(repo, delivered)).toEqual({ state: "checks" });
  saveConfig(repo, { autonomy: { merging: { maxRisk: "low" } }, rules: { protect: ["migrations/**"] } });
  expect(outlook(repo, delivered)).toEqual({ state: "checks", hold: { protected: ["migrations/1.sql"] } });
  expect(outlook(repo, delivered, pr({ sha: "foreman/T1" }))).toEqual({ state: "user", hold: { protected: ["migrations/1.sql"] } });
  saveConfig(repo, { rules: { protect: ["migrations/**"] }, autonomy: { merging: { maxRisk: "low", withoutChecks: true } } });
  const bare = pr({ sha: "foreman/T1", checks: [], required: [] });
  expect(outlook(repo, delivered, bare)).toEqual({ state: "user", hold: { protected: ["migrations/1.sql"] } });
  saveConfig(repo, { rules: { protect: [] } });
  expect(outlook(repo, delivered, bare)).toEqual({ state: "merge" });
  saveConfig(repo, { autonomy: { merging: { maxRisk: "low" } } });
  expect(outlook(repo, delivered, bare)).toEqual({ state: "user", gate: [{ why: "no-required-checks" }] });
  expect(outlook(repo, delivered, pr({ sha: "foreman/T1" }))).toEqual({ state: "merge" });
  writeBaseline(repo, [{ code: 1, failures: ["adds a note"], files: ["migrations/1.sql"] }]);
  expect(outlook(repo, delivered, pr({ sha: "foreman/T1" }))).toEqual({ state: "user", gate: [{ why: "baseline-fails", files: ["migrations/1.sql"] }] });
});

describe("the decisions PR outlook", () => {
  const dpr = (extra: Partial<PrView> = {}): PrView => ({ state: "OPEN", base: "main", head: "foreman/decisions-202611301200", sha: "abc", checks: [pass], required: ["test"], ...extra });
  const folders = ["docs/decisions", "docs/decisions/README.md", "docs/decisions/superseded"];
  const drules = (extra: Partial<DecisionsRules> = {}): DecisionsRules => ({ maxRisk: "low", base: "main", baseline: clean, protect: [], folders, changed: () => ["docs/decisions/0207-a.md", "docs/decisions/superseded/0002-b.md", "docs/decisions/README.md"], now: 0, ...extra });

  test("merges at maxRisk low once its checks pass", () => {
    expect(decideDecisions(dpr(), drules())).toEqual({ state: "merge" });
    expect(decideDecisions(dpr(), drules({ maxRisk: "high" }))).toEqual({ state: "merge" });
  });

  test("never merges at maxRisk none", () => {
    expect(decideDecisions(dpr(), drules({ maxRisk: "none" }))).toEqual({ state: "ineligible" });
  });

  test("waits for the user when it changes a file outside the decisions folder", () => {
    expect(decideDecisions(dpr(), drules({ changed: () => ["docs/decisions/0207-a.md", "src/a.ts"] }))).toEqual({ state: "user", hold: { outside: ["src/a.ts"] } });
    expect(decideDecisions(dpr(), drules({ changed: () => ["docs/decisions-extra/x.md"] }))).toEqual({ state: "user", hold: { outside: ["docs/decisions-extra/x.md"] } });
    expect(decideDecisions(dpr(), drules({ changed: () => undefined }))).toEqual({ state: "user", hold: { outside: [] } });
    expect(decideDecisions(dpr(), drules({ folders: undefined }))).toEqual({ state: "user", hold: { outside: [] } });
  });

  test("waits for the user when it doesn't target the base branch", () => {
    expect(decideDecisions(dpr({ base: "foreman/T1" }), drules())).toEqual({ state: "user", hold: { base: "foreman/T1", expected: "main" } });
  });

  test("a failing check stops the merge and names the check, and pending checks wait", () => {
    expect(decideDecisions(dpr({ checks: [pass, { name: "lint", state: "fail" }] }), drules())).toEqual({ state: "failing", failing: ["lint"], gate: [{ why: "failed-checks", checks: ["lint"] }] });
    expect(decideDecisions(dpr({ checks: [pass, { name: "lint", state: "pending" }] }), drules())).toEqual({ state: "checks", gate: [{ why: "pending-checks", checks: ["lint"] }] });
  });

  test("says why the gate holds it even when something else holds it too", () => {
    expect(decideDecisions(dpr({ required: [] }), drules({ changed: () => ["src/a.ts"] }))).toEqual({ state: "user", hold: { outside: ["src/a.ts"] }, gate: [{ why: "no-required-checks" }] });
  });

  test("respects rules.protect", () => {
    expect(decideDecisions(dpr(), drules({ protect: ["docs/decisions/superseded/**"] }))).toEqual({ state: "user", hold: { protected: ["docs/decisions/superseded/0002-b.md"] } });
  });

  test("merges whatever the repo's never list says, since it only adds records", () => {
    expect(decideDecisions(dpr(), drules())).toEqual({ state: "merge" });
  });

  test("a fresh decisions PR in a repo with CI waits while only idle app suites are registered", () => {
    const now = 10 * 60_000;
    const idle = { checks: [], checksComing: false, ci: true };
    expect(decideDecisions(dpr({ ...idle, seenAt: now - 10_000 }), drules({ now }))).toEqual({ state: "checks", gate: missing });
    expect(decideDecisions(dpr({ ...idle, seenAt: now - 5 * 60_000 }), drules({ now }))).toEqual({ state: "user", gate: missing });
  });

  test("goes through the merge gate, so missing checks, no required checks and a failing baseline hold it", () => {
    expect(decideDecisions(dpr({ checks: [] }), drules())).toEqual({ state: "user", gate: missing });
    expect(decideDecisions(dpr({ checks: [], ci: false, required: [] }), drules())).toEqual({ state: "user", gate: [{ why: "no-required-checks" }] });
    expect(decideDecisions(dpr({ required: undefined }), drules())).toEqual({ state: "user", gate: [{ why: "required-checks-unreadable" }] });
    expect(decideDecisions(dpr(), drules({ baseline: undefined }))).toEqual({ state: "user", gate: [{ why: "baseline-unreadable" }] });
    expect(decideDecisions(dpr(), drules({ baseline: { files: ["docs/decisions/README.md"], unlocated: false } }))).toEqual({ state: "user", gate: [{ why: "baseline-fails", files: ["docs/decisions/README.md"] }] });
  });

  test("says why in one line", () => {
    expect(decisionsHoldLine({ outside: ["src/a.ts"] })).toBe("it changes files outside the decisions folder: src/a.ts");
    expect(decisionsHoldLine({ base: "dev", expected: "main" })).toBe("it targets dev, not the base branch main");
  });
});


describe("settings that lift holds", () => {
  const raised = { calls: ["Q1, Tags are lowercase"], proposals: ["D4, Notes carry tags (accepted by Foreman)"] };

  test("withoutChecks lets an approved PR within maxRisk merge on a repo with no required checks", () => {
    for (const checks of [[], [pass]]) expect(decide(task(), pr({ checks, required: [] }), rules({ withoutChecks: true }))).toEqual({ state: "merge" });
    expect(decideDecisions({ state: "OPEN", base: "main", head: "foreman/decisions-1", sha: "abc", checks: [], required: [] }, { maxRisk: "low", base: "main", baseline: clean, protect: [], folders: ["docs/decisions"], changed: () => ["docs/decisions/0001-a.md"], now: 0, withoutChecks: true })).toEqual({ state: "merge" });
  });

  test("withoutChecks keeps every other hold", () => {
    const bare = pr({ checks: [], required: [] });
    expect(decide(task(), pr({ checks: [{ name: "lint", state: "fail" }], required: [] }), rules({ withoutChecks: true }))).toEqual({ state: "failing", failing: ["lint"], gate: [{ why: "failed-checks", checks: ["lint"] }] });
    expect(decide(task(), pr({ required: undefined }), rules({ withoutChecks: true }))).toEqual({ state: "user", gate: [{ why: "required-checks-unreadable" }] });
    expect(decide(task(), bare, rules({ withoutChecks: true, verdict: { verdict: "approve", risk: "high" } }))).toEqual({ state: "user", hold: { tooRisky: "high", maxRisk: "low" } });
    expect(decide(task(), bare, rules({ withoutChecks: true, verdict: { verdict: "approve", risk: "low", breaking: "drops a flag" } as never }))).toMatchObject({ state: "user" });
    expect(decide(task(), bare, rules({ withoutChecks: true, protect: ["migrations/**"], changed: () => ["migrations/1.sql"] }))).toEqual({ state: "user", hold: { protected: ["migrations/1.sql"] } });
  });

  test("a call or decision Foreman made itself holds a PR only with holdCalls on", () => {
    expect(decide(task(), pr(), rules({ raised }))).toEqual({ state: "merge" });
    expect(decide(task(), pr(), rules({ raised: undefined }))).toEqual({ state: "merge" });
    expect(decide(task(), pr(), rules({ raised, holdCalls: true }))).toEqual({ state: "user", gate: [{ why: "self-made-calls", calls: raised.calls }, { why: "proposed-decisions", proposals: raised.proposals }] });
    expect(decide(task(), pr(), rules({ raised: undefined, holdCalls: true }))).toEqual({ state: "user", gate: [{ why: "calls-unreadable" }] });
  });

  test("files outside the owned paths still hold the PR", () => {
    expect(decide(task(), pr(), rules({ raised, changes: () => [{ file: "README.md", deleted: false }] }))).toEqual({ state: "user", gate: [{ why: "out-of-scope", files: ["README.md"] }] });
  });

  test("Strata's settings merge a medium-risk PR with no required checks and a decision Foreman accepted", () => {
    const repo = tempRepo();
    saveConfig(repo, { autonomy: { merging: { maxRisk: "medium", withoutChecks: true }, decisions: "none" } });
    const read = rulesFor(repo, task(), "medium");
    expect(read).toMatchObject({ withoutChecks: true, holdCalls: false });
    const strata = { ...read, verdict: { verdict: "approve" as const, risk: "medium" as const }, baseline: clean, changes: () => [], changed: () => [], raised };
    expect(decide(task(), pr({ checks: [], required: [] }), strata)).toEqual({ state: "merge" });
  });
});
