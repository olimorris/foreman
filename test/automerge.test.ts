import { describe, expect, test } from "bun:test";
import { allowNoChecks, checksOf, mergeLimit, mergeMethod, mergingLevel, protectedHits, type Check, type Risk } from "../src/automerge.ts";
import { protectedLines } from "../src/brief.ts";
import { saveConfig, type Level } from "../src/config.ts";
import { loadPlan, parsePlan, savePlan, updatePlan } from "../src/plan.ts";
import type { Repo } from "../src/paths.ts";
import { withTasks, type Task } from "../src/state.ts";
import { decide, type Suite } from "../src/outlook.ts";
import { scan, type Clock, type Cursor, type PrState, type Probes, type TrackedPr } from "../src/watch.ts";
import { tempRepo } from "./helpers.ts";

const task = (id: string, extra: Partial<Task> = {}): Task => ({
  id, status: "pr-open", branch: `foreman/${id}`, base: "main", worktree: `/w/${id}`, owns: ["src/"], socket: "", pr: 41, createdAt: "", ...extra,
});

const pass = (name = "test"): Check => ({ name, state: "pass" });
const open = (extra: Partial<PrState> = {}): PrState => ({ state: "OPEN", comments: 0, base: "main", head: "foreman/T1", sha: "abc", checks: [pass()], ...extra });

const tracked: TrackedPr[] = [{ key: "T1", number: 41, base: "main" }];
const start: Cursor = { events: {}, main: "aaa" };

type Opts = { suites?: Suite[]; now?: number; merging?: Level; approved?: boolean; noChecks?: boolean; risk?: Risk | null; breaking?: string; protect?: string[]; changed?: string[] | null | (() => string[]) };

// risk null stands for an old verdict written before the reviewer gave one.
function probes(pr: PrState, opts: Opts = {}): Probes {
  const verdict = { verdict: opts.approved === false ? ("changes" as const) : ("approve" as const), ...(opts.risk === null ? {} : { risk: opts.risk ?? "low" }), ...(opts.breaking ? { breaking: true, breaking_note: opts.breaking } : {}) };
  const changed = () => (typeof opts.changed === "function" ? opts.changed() : opts.changed === null ? undefined : opts.changed ?? []);
  const rules = { merging: opts.merging ?? 2, verdict, allowNoChecks: opts.noChecks ?? false, protect: opts.protect ?? [], changed, now: opts.now ?? Date.now() };
  return { events: () => [], mainSha: () => "aaa", alive: () => true, pr: () => pr, suites: () => opts.suites, outlook: (task, view) => decide(task, view, rules) };
}

describe("merging approved PRs", () => {
  test("an approved PR with green checks merges at its head", () => {
    expect(scan([task("T1")], start, probes(open()), tracked).merge).toEqual([{ id: "T1", number: 41, sha: "abc" }]);
  });

  const at = (now: number): Clock => ({ now, stallMs: 20 * 60_000 });
  const later = 5 * 60_000;

  test("a new PR with no checks waits for them to start without waking the orchestrator", () => {
    const r = scan([task("T1")], start, probes(open({ checks: [] }), { now: 0 }), tracked, at(0));
    expect(r).toMatchObject({ merge: [], reasons: [] });
    expect(r.cursor.prs!["41"]!.seenAt).toBe(0);
  });

  test("when its check suites can't be read, a PR still with no checks five minutes after its head was first seen waits, and the orchestrator hears about it once per PR", () => {
    const bare = open({ checks: [] });
    const seen = scan([task("T1")], start, probes(bare, { now: 0 }), tracked, at(0)).cursor;
    const first = scan([task("T1")], seen, probes(bare, { now: later }), tracked, at(later));
    expect(first).toMatchObject({ merge: [], reasons: ["no-checks T1 #41"] });
    expect(first.cursor.prs!["41"]!.seenAt).toBe(0);
    expect(scan([task("T1")], first.cursor, probes(bare, { now: later }), tracked, at(later))).toMatchObject({ merge: [], reasons: [] });
    expect(scan([task("T1")], first.cursor, probes(open({ checks: [], sha: "def" }), { now: 2 * later }), tracked, at(2 * later))).toMatchObject({ merge: [], reasons: [] });
    expect(scan([task("T1")], first.cursor, probes(open(), { now: later }), tracked, at(later)).merge).toEqual([{ id: "T1", number: 41, sha: "abc" }]);
  });

  test("a PR whose checks appear within five minutes merges once they pass, with no no-checks line", () => {
    const seen = scan([task("T1")], start, probes(open({ checks: [] }), { now: 0 }), tracked, at(0));
    const pending = scan([task("T1")], seen.cursor, probes(open({ checks: [{ name: "test", state: "pending" }] }), { now: 60_000 }), tracked, at(60_000));
    const passed = scan([task("T1")], pending.cursor, probes(open(), { now: 2 * later }), tracked, at(2 * later));
    expect([seen, pending, passed].flatMap((r) => r.reasons)).toEqual([]);
    expect(passed.merge).toEqual([{ id: "T1", number: 41, sha: "abc" }]);
  });

  test("a PR whose Actions suite is queued with no runs yet waits for its checks, however long it takes", () => {
    const actions: Suite[] = [{ app: "github-actions", status: "queued", runs: 0 }, { app: "claude", status: "queued", runs: 0 }];
    const seen = scan([task("T1")], start, probes(open({ checks: [] }), { now: 0, suites: actions }), tracked, at(0));
    const r = scan([task("T1")], seen.cursor, probes(open({ checks: [] }), { now: 2 * later, suites: actions }), tracked, at(2 * later));
    expect([seen, r].flatMap((x) => x.reasons)).toEqual([]);
    expect(r.merge).toEqual([]);
    expect(r.cursor.prs!["41"]!.checksComing).toBe(true);
  });

  test("a PR whose only unfinished suites are queued with no runs has no checks on the first poll", () => {
    const idle: Suite[] = [{ app: "claude", status: "queued", runs: 0 }, { app: "mintlify", status: "queued", runs: 0 }, { app: "greptile-apps", status: "completed", runs: 1 }];
    expect(scan([task("T1")], start, probes(open({ checks: [] }), { now: 0, suites: idle }), tracked, at(0)).reasons).toEqual(["no-checks T1 #41"]);
  });

  test("a PR with checks never asks GitHub for its check suites", () => {
    let asked = 0;
    const p = { ...probes(open()), suites: () => (asked++, []) };
    scan([task("T1")], start, p, tracked);
    expect(asked).toBe(0);
  });

  test("a push restarts the wait for checks, and a restarted watcher keeps the head's first sighting", () => {
    const seen = scan([task("T1")], start, probes(open({ checks: [] }), { now: 0 }), tracked, at(0)).cursor;
    const pushed = scan([task("T1")], seen, probes(open({ checks: [], sha: "def" }), { now: later }), tracked, at(later));
    expect(pushed).toMatchObject({ merge: [], reasons: [] });
    expect(pushed.cursor.prs!["41"]!.seenAt).toBe(later);
    const restarted = JSON.parse(JSON.stringify(pushed.cursor));
    expect(scan([task("T1")], restarted, probes(open({ checks: [], sha: "def" }), { now: 2 * later }), tracked, at(2 * later)).reasons).toEqual(["no-checks T1 #41"]);
  });

  test("a PR with no checks merges once approved when allowNoChecks is on, after the wait for its checks", () => {
    const seen = scan([task("T1")], start, probes(open({ checks: [] }), { now: 0, noChecks: true }), tracked, at(0));
    expect(seen).toMatchObject({ merge: [], reasons: [] });
    const r = scan([task("T1")], seen.cursor, probes(open({ checks: [] }), { now: later, noChecks: true }), tracked, at(later));
    expect(r).toMatchObject({ merge: [{ id: "T1", number: 41, sha: "abc" }], reasons: [] });
  });

  test("pending checks wait without waking the orchestrator", () => {
    const r = scan([task("T1")], start, probes(open({ checks: [pass(), { name: "lint", state: "pending" }] })), tracked);
    expect(r).toMatchObject({ merge: [], reasons: [] });
  });

  test("a failing check never merges, and the orchestrator hears about it once per head", () => {
    const failing = open({ checks: [pass("lint"), { name: "test", state: "fail" }, { name: "build", state: "pending" }] });
    const first = scan([task("T1")], start, probes(failing), tracked);
    expect(first).toMatchObject({ merge: [], reasons: ["check-failed T1 #41: test"] });
    expect(scan([task("T1")], first.cursor, probes(failing), tracked).reasons).toEqual([]);
    const fixed = scan([task("T1")], first.cursor, probes(open({ sha: "def" })), tracked);
    expect(fixed.merge).toEqual([{ id: "T1", number: 41, sha: "def" }]);
  });

  test("a PR the reviewer hasn't approved, or that isn't delivered yet, waits", () => {
    expect(scan([task("T1")], start, probes(open(), { approved: false }), tracked).merge).toEqual([]);
    expect(scan([task("T1", { status: "done" })], start, probes(open()), tracked).merge).toEqual([]);
  });

  test("a PR that isn't from the task's foreman branch is never merged", () => {
    const decisions: TrackedPr[] = [{ key: "decisions", number: 41 }];
    expect(scan([task("T1")], start, probes(open({ head: "foreman/decisions" })), decisions).merge).toEqual([]);
    expect(scan([task("T1")], start, probes(open({ head: "release-please--branches--main" })), tracked).merge).toEqual([]);
  });

  test("a stacked PR waits until it targets the base branch", () => {
    const stacked = task("T2", { stackedOn: "T1" });
    const prs: TrackedPr[] = [{ key: "T2", number: 42, base: "main" }];
    const onParent = open({ head: "foreman/T2", base: "foreman/T1" });
    expect(scan([stacked], start, probes(onParent), prs).merge).toEqual([]);
    expect(scan([stacked], start, probes({ ...onParent, base: "main" }), prs).merge).toEqual([{ id: "T2", number: 42, sha: "abc" }]);
  });

  test("a draft, merged or closed PR waits", () => {
    for (const pr of [open({ draft: true }), open({ state: "MERGED" }), open({ state: "CLOSED" })]) {
      expect(scan([task("T1")], start, probes(pr), tracked).merge).toEqual([]);
    }
  });

  test("at merging 3 nothing merges, whatever its risk, and failing checks stay quiet", () => {
    for (const risk of ["low", "medium", "high"] as const) expect(scan([task("T1")], start, probes(open(), { merging: 3, risk }), tracked)).toMatchObject({ merge: [], reasons: [] });
    expect(scan([task("T1")], start, probes(open({ checks: [{ name: "test", state: "fail" }] }), { merging: 3 }), tracked).reasons).toEqual([]);
  });

  test("at merging 2 a low-risk PR merges, and a medium one waits with a too-risky line", () => {
    expect(scan([task("T1")], start, probes(open(), { merging: 2, risk: "low" }), tracked).merge).toEqual([{ id: "T1", number: 41, sha: "abc" }]);
    expect(scan([task("T1")], start, probes(open(), { merging: 2, risk: "medium" }), tracked)).toMatchObject({ merge: [], reasons: ["too-risky T1 #41: risk medium is above merging 2, where Foreman merges low-risk PRs"] });
    expect(scan([task("T1")], start, probes(open(), { merging: 2, risk: null }), tracked)).toMatchObject({ merge: [], reasons: ["too-risky T1 #41: risk medium is above merging 2, where Foreman merges low-risk PRs"] });
  });

  test("merging 1 merges up to medium risk and 0 up to high risk", () => {
    const merged = [{ id: "T1", number: 41, sha: "abc" }];
    expect(scan([task("T1")], start, probes(open(), { merging: 1, risk: "medium" }), tracked).merge).toEqual(merged);
    expect(scan([task("T1")], start, probes(open(), { merging: 1, risk: "high" }), tracked)).toMatchObject({ merge: [], reasons: ["too-risky T1 #41: risk high is above merging 1, where Foreman merges PRs up to medium risk"] });
    expect(scan([task("T1")], start, probes(open(), { merging: 0, risk: "high" }), tracked).merge).toEqual(merged);
  });

  test("a PR above the merging level is reported once, and merges if a later round lowers its risk", () => {
    const first = scan([task("T1")], start, probes(open(), { risk: "medium" }), tracked);
    expect(scan([task("T1")], first.cursor, probes(open({ sha: "def" }), { risk: "medium" }), tracked)).toMatchObject({ merge: [], reasons: [] });
    expect(scan([task("T1")], first.cursor, probes(open(), { risk: "low" }), tracked).merge).toHaveLength(1);
  });

  test("a PR above the merging level with a failing check goes back to its worker first", () => {
    const failing = open({ checks: [{ name: "test", state: "fail" }] });
    expect(scan([task("T1")], start, probes(failing, { risk: "high" }), tracked).reasons).toEqual(["check-failed T1 #41: test"]);
    expect(scan([task("T1")], start, probes(open({ checks: [{ name: "test", state: "pending" }] }), { risk: "high" }), tracked).reasons).toEqual([]);
  });

  test("a PR the reviewer marked breaking waits at every merging level, and the orchestrator hears why once per PR", () => {
    const breaking = "renames the --plan flag with no alias";
    for (const merging of [0, 1, 2] as const) {
      const first = scan([task("T1")], start, probes(open(), { merging, risk: "low", breaking }), tracked);
      expect(first).toMatchObject({ merge: [], reasons: [`breaking T1 #41: ${breaking}`] });
      expect(scan([task("T1")], first.cursor, probes(open({ sha: "def" }), { merging, risk: "low", breaking }), tracked)).toMatchObject({ merge: [], reasons: [] });
    }
    expect(scan([task("T1")], start, probes(open(), { merging: 3, risk: "low", breaking }), tracked)).toMatchObject({ merge: [], reasons: [] });
  });

  test("a breaking PR merges once a later round finds a backwards-compatible route", () => {
    const first = scan([task("T1")], start, probes(open(), { breaking: "drops a config key" }), tracked);
    expect(scan([task("T1")], first.cursor, probes(open({ sha: "def" })), tracked).merge).toEqual([{ id: "T1", number: 41, sha: "def" }]);
  });

  test("a PR that touches a protected path waits, and the orchestrator hears the matched paths once per PR", () => {
    const opts = { protect: ["migrations/**", ".github/"], changed: ["src/a.ts", "migrations/0004.sql", ".github/workflows/ci.yml"] };
    const first = scan([task("T1")], start, probes(open(), opts), tracked);
    expect(first).toMatchObject({ merge: [], reasons: ["protected T1 #41: migrations/0004.sql, .github/workflows/ci.yml"] });
    expect(scan([task("T1")], first.cursor, probes(open({ sha: "def" }), opts), tracked)).toMatchObject({ merge: [], reasons: [] });
    expect(scan([task("T1")], first.cursor, probes(open({ sha: "def" }), { ...opts, changed: ["src/a.ts"] }), tracked).merge).toEqual([{ id: "T1", number: 41, sha: "def" }]);
  });

  test("a PR that touches no protected path merges, and with no protect list the files aren't listed", () => {
    expect(scan([task("T1")], start, probes(open(), { protect: ["migrations/**"], changed: ["src/a.ts"] }), tracked).merge).toHaveLength(1);
    let listed = false;
    const listing = { changed: () => ((listed = true), ["migrations/0004.sql"]) };
    expect(scan([task("T1")], start, probes(open(), listing), tracked).merge).toHaveLength(1);
    expect(scan([task("T1")], start, probes(open(), { ...listing, protect: [] }), tracked).merge).toHaveLength(1);
    expect(listed).toBe(false);
  });

  test("with a protect list, a PR whose files can't be listed waits", () => {
    expect(scan([task("T1")], start, probes(open(), { protect: ["migrations/**"], changed: null }), tracked)).toMatchObject({ merge: [], reasons: ["protected T1 #41: couldn't list its changed files, so it waits"] });
  });

  test("a protected PR with a failing check goes back to its worker first", () => {
    const failing = open({ checks: [{ name: "test", state: "fail" }] });
    expect(scan([task("T1")], start, probes(failing, { protect: ["migrations/**"], changed: ["migrations/1.sql"] }), tracked).reasons).toEqual(["check-failed T1 #41: test"]);
  });

  test("a failing check that's rerun and passes on the same commit merges", () => {
    const failed = scan([task("T1")], start, probes(open({ checks: [{ name: "test", state: "fail" }] })), tracked);
    expect(failed.reasons).toEqual(["check-failed T1 #41: test"]);
    const rerun = scan([task("T1")], failed.cursor, probes(open({ checks: [{ name: "test", state: "pending" }] })), tracked);
    expect(rerun).toMatchObject({ merge: [], reasons: [] });
    expect(scan([task("T1")], rerun.cursor, probes(open()), tracked).merge).toEqual([{ id: "T1", number: 41, sha: "abc" }]);
  });

  test("the same failure on an unchanged PR is reported once, and a different failure is reported too", () => {
    const failing = (...names: string[]) => probes(open({ checks: names.map((name) => ({ name, state: "fail" as const })) }));
    const first = scan([task("T1")], start, failing("test"), tracked);
    const again = scan([task("T1")], first.cursor, failing("test"), tracked);
    expect(again.reasons).toEqual([]);
    expect(scan([task("T1")], again.cursor, failing("test", "lint"), tracked).reasons).toEqual(["check-failed T1 #41: test, lint"]);
  });

  test("a check that fails again after passing is reported again", () => {
    const failing = probes(open({ checks: [{ name: "test", state: "fail" }] }));
    const first = scan([task("T1")], start, failing, tracked);
    const passed = scan([task("T1")], first.cursor, probes(open()), tracked);
    expect(scan([task("T1")], passed.cursor, failing, tracked).reasons).toEqual(["check-failed T1 #41: test"]);
  });

  test("a cursor from an older watcher, which keyed refused merges to a commit, still loads and the PR is tried again", () => {
    const r = scan([task("T1")], { ...start, unmergeable: { "41": "abc" } }, probes(open()), tracked);
    expect(r.merge).toEqual([{ id: "T1", number: 41, sha: "abc" }]);
    expect(r.cursor.unmergeable).toBeUndefined();
  });
});

test("reads check runs and commit statuses from gh", () => {
  expect(checksOf([
    { __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" },
    { __typename: "CheckRun", name: "docs", status: "COMPLETED", conclusion: "SKIPPED" },
    { __typename: "CheckRun", name: "lint", status: "IN_PROGRESS", conclusion: "" },
    { __typename: "CheckRun", name: "e2e", status: "COMPLETED", conclusion: "CANCELLED" },
    { __typename: "StatusContext", context: "ci/legacy", state: "PENDING" },
    { __typename: "StatusContext", context: "ci/deploy", state: "ERROR" },
  ])).toEqual([
    { name: "test", state: "pass" },
    { name: "docs", state: "pass" },
    { name: "lint", state: "pending" },
    { name: "e2e", state: "fail" },
    { name: "ci/legacy", state: "pending" },
    { name: "ci/deploy", state: "fail" },
  ]);
});

test("prefers squash, then a merge commit, then rebase", () => {
  expect(mergeMethod({ squashMergeAllowed: true, mergeCommitAllowed: true, rebaseMergeAllowed: true })).toBe("squash");
  expect(mergeMethod({ mergeCommitAllowed: true, rebaseMergeAllowed: true })).toBe("merge");
  expect(mergeMethod({ rebaseMergeAllowed: true })).toBe("rebase");
});

const PLAN = `# Plan: Tags

## T1: feat: notes carry tags
- Owns: src/types.ts

### Intent
Notes have tags.

### Spec
Add tags to Note.
`;

describe("the merging level", () => {
  test("is 3 unless the config says otherwise, and a bad value counts as 3", () => {
    const repo = tempRepo();
    expect(mergingLevel(repo)).toBe(3);
    saveConfig(repo, { checkIns: { merging: 1 } });
    expect(mergingLevel(repo)).toBe(1);
    saveConfig(repo, { checkIns: { merging: "2" as unknown as Level } });
    expect(mergingLevel(repo)).toBe(3);
  });

  test("sets the riskiest PR Foreman merges", () => {
    expect([3, 2, 1, 0].map((l) => mergeLimit(l as Level))).toEqual([undefined, "low", "medium", "high"]);
  });

  test("allowNoChecks is off unless the config turns it on", () => {
    const repo = tempRepo();
    expect(allowNoChecks(repo)).toBe(false);
    saveConfig(repo, { checkIns: { allowNoChecks: true } });
    expect(allowNoChecks(repo)).toBe(true);
  });
});

describe("protected paths", () => {
  test("match changed files with the owned-path globs", () => {
    expect(protectedHits([], ["migrations/1.sql"])).toBeUndefined();
    expect(protectedHits(["migrations/**"], ["src/a.ts"])).toBeUndefined();
    expect(protectedHits(["migrations/**", "*.lock"], ["migrations/1.sql", "bun.lock", "src/a.ts"])).toEqual(["migrations/1.sql", "bun.lock"]);
    expect(protectedHits(["migrations/**"], undefined)).toEqual([]);
  });

  test("every brief lists them, saying the PR then stays with the user", () => {
    expect(protectedLines({})).toEqual([]);
    expect(protectedLines({ rules: { protect: ["migrations/**", ".github/**"] } })).toEqual(["- Protected paths: `migrations/**`, `.github/**`. You can edit these, but a PR that touches one never automerges and stays with the user"]);
  });
});
