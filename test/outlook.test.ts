import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Check, PrView } from "../src/automerge.ts";
import { saveConfig } from "../src/config.ts";
import { must } from "../src/exec.ts";
import { checksComing, decide, decideDecisions, decisionsHoldLine, hasCi, holdLine, outlook, runsOnPrs, type DecisionsRules, type Rules } from "../src/outlook.ts";
import { parsePlan, savePlan } from "../src/plan.ts";
import type { Task } from "../src/state.ts";
import { tempRepo, writeRound } from "./helpers.ts";

const task = (extra: Partial<Task> = {}): Task => ({ id: "T1", status: "pr-open", branch: "foreman/T1", base: "main", worktree: "/w/T1", owns: [], socket: "", pr: 41, createdAt: "", ...extra });
const pass: Check = { name: "test", state: "pass" };
const pr = (extra: Partial<PrView> = {}): PrView => ({ state: "OPEN", base: "main", head: "foreman/T1", sha: "abc", checks: [pass], ...extra });
const rules = (extra: Partial<Rules> = {}): Rules => ({ maxRisk: "low", verdict: { verdict: "approve", risk: "low" }, withoutChecks: false, protect: [], changed: () => [], now: 0, ...extra });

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
    expect(decide(task(), pr({ checks: [pass, { name: "lint", state: "pending" }] }), rules())).toEqual({ state: "checks" });
    expect(decide(task(), pr({ checks: [{ name: "lint", state: "fail" }, { name: "e2e", state: "pending" }] }), rules())).toEqual({ state: "failing", failing: ["lint"] });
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

  test("a PR with no checks waits for the user unless withoutChecks is on", () => {
    expect(decide(task(), pr({ checks: [] }), rules())).toEqual({ state: "user", hold: { noChecks: true } });
    expect(decide(task(), pr({ checks: undefined }), rules())).toEqual({ state: "user", hold: { noChecks: true } });
    expect(decide(task(), pr({ checks: [] }), rules({ withoutChecks: true }))).toEqual({ state: "merge" });
  });

  test("a PR with no checks waits for them to start for five minutes from when its head was first seen", () => {
    const now = 10 * 60_000;
    expect(decide(task(), pr({ checks: [], seenAt: now - 60_000 }), rules({ now }))).toEqual({ state: "checks" });
    expect(decide(task(), pr({ checks: [], seenAt: now - 60_000 }), rules({ now, withoutChecks: true }))).toEqual({ state: "checks" });
    expect(decide(task(), pr({ checks: [], seenAt: now - 5 * 60_000 }), rules({ now }))).toEqual({ state: "user", hold: { noChecks: true } });
    expect(decide(task(), pr({ checks: [], seenAt: now - 5 * 60_000 }), rules({ now, withoutChecks: true }))).toEqual({ state: "merge" });
  });

  test("a PR with no checks waits while GitHub says checks are coming, and no longer than that, whatever the time", () => {
    const now = 10 * 60_000;
    expect(decide(task(), pr({ checks: [], seenAt: now - 60 * 60_000, checksComing: true }), rules({ now }))).toEqual({ state: "checks" });
    expect(decide(task(), pr({ checks: [], seenAt: now, checksComing: false }), rules({ now }))).toEqual({ state: "user", hold: { noChecks: true } });
    expect(decide(task(), pr({ checks: [], seenAt: now, checksComing: false }), rules({ now, withoutChecks: true }))).toEqual({ state: "merge" });
  });

  test("a fresh PR in a repo with CI keeps waiting when only idle app suites are registered, until the grace ends", () => {
    const now = 10 * 60_000;
    const idle = { checks: [], checksComing: false, ci: true };
    expect(decide(task(), pr({ ...idle, seenAt: now - 10_000 }), rules({ now }))).toEqual({ state: "checks" });
    expect(decide(task(), pr({ ...idle, seenAt: now - 10_000 }), rules({ now, withoutChecks: true }))).toEqual({ state: "checks" });
    expect(decide(task(), pr({ ...idle, seenAt: now - 5 * 60_000 }), rules({ now }))).toEqual({ state: "user", hold: { noChecks: true } });
    expect(decide(task(), pr({ ...idle, seenAt: now - 10_000, ci: false }), rules({ now }))).toEqual({ state: "merge" });
  });

  test("in a repo with no CI, an approved PR with no checks merges once the wait for its checks ends, with withoutChecks off", () => {
    const now = 10 * 60_000;
    expect(decide(task(), pr({ checks: [], seenAt: now - 5 * 60_000, ci: false }), rules({ now }))).toEqual({ state: "merge" });
    expect(decide(task(), pr({ checks: [], seenAt: now, checksComing: false, ci: false }), rules({ now }))).toEqual({ state: "merge" });
    expect(decide(task(), pr({ checks: [], seenAt: now - 60_000, ci: false }), rules({ now }))).toEqual({ state: "checks" });
    expect(decide(task(), pr({ checks: [], seenAt: now, checksComing: true, ci: false }), rules({ now }))).toEqual({ state: "checks" });
  });

  test("in a repo with no CI every other guard still holds a PR with no checks", () => {
    const bare = pr({ checks: [], checksComing: false, ci: false });
    expect(decide(task(), bare, rules({ verdict: { verdict: "approve", risk: "high" } }))).toEqual({ state: "user", hold: { tooRisky: "high", maxRisk: "low" } });
    expect(decide(task(), bare, rules({ verdict: { verdict: "approve", risk: "low", breaking: true, breaking_note: "drops a flag" } }))).toEqual({ state: "user", hold: { breaking: "drops a flag" } });
    expect(decide(task(), bare, rules({ protect: ["bun.lock"], changed: () => ["bun.lock"] }))).toEqual({ state: "user", hold: { protected: ["bun.lock"] } });
    expect(decide(task(), bare, rules({ verdict: { verdict: "changes", risk: "low" } }))).toEqual({ state: "ineligible" });
    expect(decide(task(), bare, rules({ maxRisk: "none" }))).toEqual({ state: "ineligible" });
    expect(decide(task(), { ...bare, head: "release-please--main" }, rules())).toEqual({ state: "ineligible" });
  });

  test("in a repo with CI, or when GitHub couldn't say, a PR with no checks waits for the user unless withoutChecks is on", () => {
    const now = 10 * 60_000;
    for (const ci of [true, undefined]) {
      expect(decide(task(), pr({ checks: [], checksComing: false, ci }), rules({ now }))).toEqual({ state: "user", hold: { noChecks: true } });
      expect(decide(task(), pr({ checks: [], checksComing: false, ci }), rules({ now, withoutChecks: true }))).toEqual({ state: "merge" });
    }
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
    expect(decide(task(), pr({ checks: [{ name: "test", state: "pending" }] }), risky)).toEqual({ state: "checks", hold: { tooRisky: "high", maxRisk: "low" } });
    expect(decide(task(), pr({ checks: [{ name: "test", state: "fail" }] }), risky)).toEqual({ state: "failing", failing: ["test"], hold: { tooRisky: "high", maxRisk: "low" } });
  });

  test("without a PR view the checks count as not run yet, and holds still show", () => {
    expect(decide(task(), undefined, rules())).toEqual({ state: "checks" });
    expect(decide(task(), undefined, rules({ protect: ["migrations/**"], changed: () => ["migrations/1.sql"] }))).toEqual({ state: "checks", hold: { protected: ["migrations/1.sql"] } });
  });

  test("each hold reads as a line for status and the pane", () => {
    expect(holdLine({ tooRisky: "medium", maxRisk: "low" })).toBe('waits for you: risk medium is above maxRisk "low", where Foreman merges low-risk PRs');
    expect(holdLine({ protected: ["migrations/1.sql", "bun.lock"] })).toBe("waits for you: touches protected paths migrations/1.sql, bun.lock");
    expect(holdLine({ protected: [] })).toBe("waits for you: it may touch a protected path, as its changed files couldn't be listed");
    expect(holdLine({ noChecks: true })).toBe("waits for you: no checks ran on it though the repo has CI, and autonomy.merging.withoutChecks is off");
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

  const delivered = task({ reviews: 1 });
  expect(outlook(repo, delivered)).toEqual({ state: "ineligible" });
  saveConfig(repo, { autonomy: { merging: { maxRisk: "low" } } });
  expect(outlook(repo, delivered)).toEqual({ state: "checks" });
  saveConfig(repo, { autonomy: { merging: { maxRisk: "low" } }, rules: { protect: ["migrations/**"] } });
  expect(outlook(repo, delivered)).toEqual({ state: "checks", hold: { protected: ["migrations/1.sql"] } });
  expect(outlook(repo, delivered, pr({ sha: "foreman/T1" }))).toEqual({ state: "user", hold: { protected: ["migrations/1.sql"] } });
  saveConfig(repo, { rules: { protect: ["migrations/**"] }, autonomy: { merging: { maxRisk: "low", withoutChecks: true } } });
  expect(outlook(repo, delivered, pr({ sha: "foreman/T1", checks: [] }))).toEqual({ state: "user", hold: { protected: ["migrations/1.sql"] } });
  saveConfig(repo, { rules: { protect: [] } });
  expect(outlook(repo, delivered, pr({ sha: "foreman/T1", checks: [] }))).toEqual({ state: "merge" });
});

describe("the decisions PR outlook", () => {
  const dpr = (extra: Partial<PrView> = {}): PrView => ({ state: "OPEN", base: "main", head: "foreman/decisions-202611301200", sha: "abc", checks: [pass], ...extra });
  const folders = ["docs/decisions", "docs/decisions/README.md", "docs/decisions/superseded"];
  const drules = (extra: Partial<DecisionsRules> = {}): DecisionsRules => ({ maxRisk: "low", base: "main", withoutChecks: false, protect: [], folders, changed: () => ["docs/decisions/0207-a.md", "docs/decisions/superseded/0002-b.md", "docs/decisions/README.md"], now: 0, ...extra });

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
    expect(decideDecisions(dpr({ checks: [pass, { name: "lint", state: "fail" }] }), drules())).toEqual({ state: "failing", failing: ["lint"] });
    expect(decideDecisions(dpr({ checks: [{ name: "lint", state: "pending" }] }), drules())).toEqual({ state: "checks" });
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
    expect(decideDecisions(dpr({ ...idle, seenAt: now - 10_000 }), drules({ now }))).toEqual({ state: "checks" });
    expect(decideDecisions(dpr({ ...idle, seenAt: now - 5 * 60_000 }), drules({ now }))).toEqual({ state: "user", hold: { noChecks: true } });
  });

  test("with no checks, a repo with CI waits and one with no CI merges", () => {
    expect(decideDecisions(dpr({ checks: [], ci: true }), drules())).toEqual({ state: "user", hold: { noChecks: true } });
    expect(decideDecisions(dpr({ checks: [], ci: false }), drules())).toEqual({ state: "merge" });
    expect(decideDecisions(dpr({ checks: [], ci: true }), drules({ withoutChecks: true }))).toEqual({ state: "merge" });
  });

  test("says why in one line", () => {
    expect(decisionsHoldLine({ outside: ["src/a.ts"] })).toBe("it changes files outside the decisions folder: src/a.ts");
    expect(decisionsHoldLine({ base: "dev", expected: "main" })).toBe("it targets dev, not the base branch main");
  });
});
