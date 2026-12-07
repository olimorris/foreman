import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { must } from "../src/exec.ts";
import { checksOf, maxRisk, mergeMethod, protectedHits, type Check, type Risk } from "../src/automerge.ts";
import type { Raised } from "../src/merging/beyond.ts";
import type { PaceInput } from "../src/merging/pace.ts";
import type { BaselineFailures } from "../src/baseline.ts";
import { protectedLines } from "../src/brief.ts";
import { saveConfig, type MaxRisk } from "../src/config.ts";
import { loadPlan, parsePlan, savePlan, updatePlan } from "../src/plan.ts";
import type { Repo } from "../src/paths.ts";
import { withTasks, type Task } from "../src/state.ts";
import { asJudged, decide, type Suite } from "../src/outlook.ts";
import { clear, holdComment } from "../src/merging/ready.ts";
import { applyPass, repoCi, scan, type Clock, type Cursor, type Effects, type PrState, type Probes, type TrackedPr } from "../src/watch.ts";
import { tempRepo } from "./helpers.ts";

const task = (id: string, extra: Partial<Task> = {}): Task => ({
  id, status: "pr-open", branch: `foreman/${id}`, base: "main", worktree: `/w/${id}`, owns: ["src/"], socket: "", pr: 41, createdAt: "", ...extra,
});

const pass = (name = "test"): Check => ({ name, state: "pass" });
const open = (extra: Partial<PrState> = {}): PrState => ({ state: "OPEN", comments: 0, base: "main", head: "foreman/T1", sha: "abc", checks: [pass()], ...extra });

const tracked: TrackedPr[] = [{ key: "T1", number: 41, base: "main" }];
const start: Cursor = { events: {}, main: "aaa" };

type Opts = { suites?: Suite[]; ci?: boolean; now?: number; maxRisk?: MaxRisk; approved?: boolean; required?: string[] | null; baseline?: BaselineFailures | null; risk?: Risk | null; breaking?: string; protect?: string[]; changed?: string[] | null | (() => string[]); raised?: Raised; files?: string[] | null; pace?: PaceInput; holdCalls?: boolean; withoutChecks?: boolean };

// risk null stands for an old verdict written before the reviewer gave one, and required and baseline null for ones that can't be read.
function probes(pr: PrState, opts: Opts = {}): Probes {
  const verdict = { verdict: opts.approved === false ? ("changes" as const) : ("approve" as const), ...(opts.risk === null ? {} : { risk: opts.risk ?? "low" }), ...(opts.breaking ? { breaking: true, breaking_note: opts.breaking } : {}) };
  const changed = () => (typeof opts.changed === "function" ? opts.changed() : opts.changed === null ? undefined : opts.changed ?? []);
  const rules = { maxRisk: opts.maxRisk ?? "low", verdict, baseline: opts.baseline === null ? undefined : opts.baseline ?? { files: [], unlocated: false }, protect: opts.protect ?? [], changed, now: opts.now ?? Date.now(),
    raised: opts.raised ?? { calls: [], proposals: [] }, pace: opts.pace, holdCalls: opts.holdCalls, withoutChecks: opts.withoutChecks, changes: () => (opts.files === null ? undefined : (opts.files ?? []).map((file) => ({ file, lines: 1, deleted: false }))) };
  return { events: () => [], mainSha: () => "aaa", alive: () => true, pr: () => pr, suites: () => opts.suites, ci: () => opts.ci, required: () => (opts.required === null ? undefined : opts.required ?? ["test"]), outlook: (task, view) => decide(task, view, rules), clearance: (task, view) => clear(task, view, rules) };
}

describe("the merge pace", () => {
  const now = 10 * 60_000;
  const paced = (pace: PaceInput, view = open()) => scan([task("T1")], start, probes(view, { pace }), tracked);

  test("an approved PR merges while the run is under its quota", () => {
    expect(paced({ pace: { perRun: 3, cooldownMinutes: 0 }, merges: [1, 2], now }).merge).toEqual([{ id: "T1", number: 41, sha: "abc" }]);
  });

  test("an approved PR past the quota doesn't merge, and the orchestrator hears why once", () => {
    const first = paced({ pace: { perRun: 2, cooldownMinutes: 0 }, merges: [1, 2], now });
    expect(first.merge).toEqual([]);
    expect(first.reasons).toEqual(["held T1 #41: quota reached: Foreman already merged 2 in this run (perRun is 2)"]);
    expect(scan([task("T1")], first.cursor, probes(open(), { pace: { pace: { perRun: 2, cooldownMinutes: 0 }, merges: [1, 2], now } }), tracked).reasons).toEqual([]);
  });

  test("a PR inside the cooldown waits quietly, then merges once it ends", () => {
    const waiting = paced({ pace: { perRun: 3, cooldownMinutes: 10 }, merges: [now - 60_000], now });
    expect(waiting.merge).toEqual([]);
    expect(waiting.reasons).toEqual([]);
    expect(paced({ pace: { perRun: 3, cooldownMinutes: 10 }, merges: [now - 10 * 60_000], now }).merge).toHaveLength(1);
  });

  test("an unreadable record of merges holds the PR", () => {
    expect(paced({ pace: { perRun: 3, cooldownMinutes: 0 }, now }).merge).toEqual([]);
  });
});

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
    expect(first).toMatchObject({ merge: [], reasons: ["held T1 #41: required check test hasn't run on it"] });
    expect(first.cursor.prs!["41"]!.seenAt).toBe(0);
    expect(scan([task("T1")], first.cursor, probes(bare, { now: later }), tracked, at(later))).toMatchObject({ merge: [], reasons: [] });
    expect(scan([task("T1")], first.cursor, probes(open({ checks: [], sha: "def" }), { now: 2 * later }), tracked, at(2 * later))).toMatchObject({ merge: [], reasons: [] });
    expect(scan([task("T1")], first.cursor, probes(open(), { now: later }), tracked, at(later)).merge).toEqual([{ id: "T1", number: 41, sha: "abc" }]);
  });

  test("a PR whose checks appear within five minutes merges once they pass, with no held line", () => {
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
    expect(scan([task("T1")], start, probes(open({ checks: [] }), { now: 0, suites: idle }), tracked, at(0)).reasons).toEqual(["held T1 #41: required check test hasn't run on it"]);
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
    expect(scan([task("T1")], restarted, probes(open({ checks: [], sha: "def" }), { now: 2 * later }), tracked, at(2 * later)).reasons).toEqual(["held T1 #41: required check test hasn't run on it"]);
  });

  test("a PR on a repo with no required checks never merges, with or without checks of its own, and the orchestrator hears why once", () => {
    for (const checks of [[], [pass()]]) {
      const opts = { now: later, ci: false, required: [], maxRisk: "high" as const };
      const first = scan([task("T1")], start, probes(open({ checks }), opts), tracked, at(0));
      expect(first).toMatchObject({ merge: [], reasons: ["held T1 #41: the base branch has no required checks on GitHub"] });
      expect(scan([task("T1")], first.cursor, probes(open({ checks, sha: "def" }), opts), tracked, at(2 * later))).toMatchObject({ merge: [], reasons: [] });
    }
  });

  test("a PR whose required checks or baseline can't be read never merges", () => {
    expect(scan([task("T1")], start, probes(open(), { required: null }), tracked)).toMatchObject({ merge: [], reasons: ["held T1 #41: couldn't read the base branch's required checks from GitHub"] });
    expect(scan([task("T1")], start, probes(open(), { baseline: null }), tracked)).toMatchObject({ merge: [], reasons: ["held T1 #41: there's no baseline of its base branch to read, so run baseline"] });
  });

  test("a PR with every check but a required one never merges, and merges once it passes", () => {
    const opts = { required: ["test", "lint"], now: later };
    const seen = scan([task("T1")], start, probes(open(), { ...opts, now: 0 }), tracked, at(0));
    expect(seen).toMatchObject({ merge: [], reasons: [] });
    const held = scan([task("T1")], seen.cursor, probes(open(), opts), tracked, at(later));
    expect(held).toMatchObject({ merge: [], reasons: ["held T1 #41: required check lint hasn't run on it"] });
    expect(scan([task("T1")], held.cursor, probes(open({ checks: [pass(), pass("lint")] }), opts), tracked, at(later)).merge).toHaveLength(1);
  });

  test("a PR that changes a file the baseline fails in never merges, and one that doesn't still does", () => {
    const baseline = { files: ["test/a.test.ts"], unlocated: false };
    expect(scan([task("T1")], start, probes(open(), { baseline, changed: ["test/a.test.ts"] }), tracked)).toMatchObject({ merge: [], reasons: ["held T1 #41: the baseline already fails in test/a.test.ts, which it changes"] });
    expect(scan([task("T1")], start, probes(open(), { baseline, changed: ["src/a.ts"] }), tracked).merge).toHaveLength(1);
  });

  test("the required checks are asked for the PR's own base, and kept for status and the pane", () => {
    const asked: string[] = [];
    const r = scan([task("T1")], start, { ...probes(open()), required: (b) => (asked.push(b), ["test"]) }, tracked);
    expect(asked).toEqual(["main"]);
    expect(r.cursor.prs!["41"]!.required).toEqual(["test"]);
  });

  test("in a repo with CI, a PR with no checks still waits for the user, and one whose checks haven't registered yet waits for them", () => {
    const seen = scan([task("T1")], start, probes(open({ checks: [] }), { now: 0, ci: true }), tracked, at(0));
    expect(seen).toMatchObject({ merge: [], reasons: [] });
    expect(scan([task("T1")], seen.cursor, probes(open({ checks: [] }), { now: later, ci: true }), tracked, at(later))).toMatchObject({ merge: [], reasons: ["held T1 #41: required check test hasn't run on it"] });
  });

  test("a PR with checks, or with checks on their way, never asks whether the repo has CI", () => {
    let asked = 0;
    scan([task("T1")], start, { ...probes(open()), ci: () => (asked++, false) }, tracked);
    const actions: Suite[] = [{ app: "github-actions", status: "queued", runs: 0 }];
    scan([task("T1")], start, { ...probes(open({ checks: [] }), { suites: actions }), ci: () => (asked++, false) }, tracked);
    expect(asked).toBe(0);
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

  test("a merged or closed PR waits, and a draft only merges in the pass that marks it ready", () => {
    for (const pr of [open({ state: "MERGED" }), open({ state: "CLOSED" })]) {
      expect(scan([task("T1")], start, probes(pr), tracked)).toMatchObject({ merge: [], flip: [] });
    }
    const draft = scan([task("T1")], start, probes(open({ draft: true })), tracked);
    expect(draft).toMatchObject({ merge: [{ id: "T1", number: 41, sha: "abc" }], flip: [{ id: "T1", number: 41, ready: true }] });
    const { clearance: _, ...noClearance } = probes(open({ draft: true }));
    expect(scan([task("T1")], start, noClearance, tracked).merge).toEqual([]);
  });

  test("at maxRisk \"none\" nothing merges, whatever its risk, and failing checks stay quiet", () => {
    for (const risk of ["low", "medium", "high"] as const) expect(scan([task("T1")], start, probes(open(), { maxRisk: "none", risk }), tracked)).toMatchObject({ merge: [], reasons: [] });
    expect(scan([task("T1")], start, probes(open({ checks: [{ name: "test", state: "fail" }] }), { maxRisk: "none" }), tracked).reasons).toEqual([]);
  });

  test("at maxRisk \"low\" a low-risk PR merges, and a medium one waits with a too-risky line", () => {
    expect(scan([task("T1")], start, probes(open(), { maxRisk: "low", risk: "low" }), tracked).merge).toEqual([{ id: "T1", number: 41, sha: "abc" }]);
    expect(scan([task("T1")], start, probes(open(), { maxRisk: "low", risk: "medium" }), tracked)).toMatchObject({ merge: [], reasons: ['too-risky T1 #41: risk medium is above maxRisk "low", where Foreman merges low-risk PRs'] });
    expect(scan([task("T1")], start, probes(open(), { maxRisk: "low", risk: null }), tracked)).toMatchObject({ merge: [], reasons: ['too-risky T1 #41: risk medium is above maxRisk "low", where Foreman merges low-risk PRs'] });
  });

  test("maxRisk \"medium\" merges up to medium risk and \"high\" up to high risk", () => {
    const merged = [{ id: "T1", number: 41, sha: "abc" }];
    expect(scan([task("T1")], start, probes(open(), { maxRisk: "medium", risk: "medium" }), tracked).merge).toEqual(merged);
    expect(scan([task("T1")], start, probes(open(), { maxRisk: "medium", risk: "high" }), tracked)).toMatchObject({ merge: [], reasons: ['too-risky T1 #41: risk high is above maxRisk "medium", where Foreman merges PRs up to medium risk'] });
    expect(scan([task("T1")], start, probes(open(), { maxRisk: "high", risk: "high" }), tracked).merge).toEqual(merged);
  });

  test("a PR above maxRisk is reported once, and merges if a later round lowers its risk", () => {
    const first = scan([task("T1")], start, probes(open(), { risk: "medium" }), tracked);
    expect(scan([task("T1")], first.cursor, probes(open({ sha: "def" }), { risk: "medium" }), tracked)).toMatchObject({ merge: [], reasons: [] });
    expect(scan([task("T1")], first.cursor, probes(open(), { risk: "low" }), tracked).merge).toHaveLength(1);
  });

  test("a PR above maxRisk with a failing check goes back to its worker first", () => {
    const failing = open({ checks: [{ name: "test", state: "fail" }] });
    expect(scan([task("T1")], start, probes(failing, { risk: "high" }), tracked).reasons).toEqual(["check-failed T1 #41: test"]);
    expect(scan([task("T1")], start, probes(open({ checks: [{ name: "test", state: "pending" }] }), { risk: "high" }), tracked).reasons).toEqual([]);
  });

  test("a PR the reviewer marked breaking waits at any maxRisk, and the orchestrator hears why once per PR", () => {
    const breaking = "renames the --plan flag with no alias";
    for (const maxRisk of ["low", "medium", "high"] as const) {
      const first = scan([task("T1")], start, probes(open(), { maxRisk, risk: "low", breaking }), tracked);
      expect(first).toMatchObject({ merge: [], reasons: [`breaking T1 #41: ${breaking}`] });
      expect(scan([task("T1")], first.cursor, probes(open({ sha: "def" }), { maxRisk, risk: "low", breaking }), tracked)).toMatchObject({ merge: [], reasons: [] });
    }
    expect(scan([task("T1")], start, probes(open(), { maxRisk: "none", risk: "low", breaking }), tracked)).toMatchObject({ merge: [], reasons: [] });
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

  test("without holdCalls, a decision Foreman accepted itself merges, and with withoutChecks so does a PR on a repo with no required checks", () => {
    const raised = { calls: ["Q1, Tags are lowercase"], proposals: ["D4, Notes carry tags (accepted by Foreman)"] };
    expect(scan([task("T1")], start, probes(open(), { files: ["src/a.ts"], raised, maxRisk: "medium" }), tracked).merge).toHaveLength(1);
    expect(scan([task("T1")], start, probes(open(), { files: ["src/a.ts"], required: [], withoutChecks: true }), tracked).merge).toHaveLength(1);
  });

  test("a PR with a call Foreman made, a decision its worker proposed or files outside its owned paths never merges, and the orchestrator hears why once", () => {
    const merges = { files: ["src/a.ts"] };
    expect(scan([task("T1")], start, probes(open(), merges), tracked).merge).toHaveLength(1);
    const holds: [Opts, string][] = [
      [{ ...merges, holdCalls: true, raised: { calls: ["Q1, Tags are lowercase"], proposals: [] } }, "Foreman made a call on it without you: Q1, Tags are lowercase"],
      [{ ...merges, holdCalls: true, raised: { calls: [], proposals: ["D4, Notes carry tags (accepted by Foreman)"] } }, "its worker proposed a decision: D4, Notes carry tags (accepted by Foreman)"],
      [{ files: ["src/a.ts", "docs/b.md"] }, "it changes docs/b.md outside its owned paths"],
      [{ files: null }, "its changed files couldn't be listed to check them against its owned paths"],
    ];
    for (const [opts, why] of holds) {
      for (const maxRisk of ["low", "medium", "high"] as const) {
        const first = scan([task("T1")], start, probes(open(), { ...opts, maxRisk }), tracked);
        expect(first).toMatchObject({ merge: [], reasons: [`held T1 #41: ${why}`] });
        expect(scan([task("T1")], first.cursor, probes(open({ sha: "def" }), { ...opts, maxRisk }), tracked)).toMatchObject({ merge: [], reasons: [] });
      }
    }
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

describe("autonomy.merging", () => {
  test("maxRisk is \"none\" unless the config says otherwise, and a bad value counts as \"none\"", () => {
    const repo = tempRepo();
    expect(maxRisk(repo)).toBe("none");
    saveConfig(repo, { autonomy: { merging: { maxRisk: "medium" } } });
    expect(maxRisk(repo)).toBe("medium");
    saveConfig(repo, { autonomy: { merging: { maxRisk: 2 as unknown as MaxRisk } } });
    expect(maxRisk(repo)).toBe("none");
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

describe("telling whether a repo has CI", () => {
  const commit = (repo: Repo, file: string, text: string) => {
    mkdirSync(dirname(join(repo.root, file)), { recursive: true });
    writeFileSync(join(repo.root, file), text);
    must(["git", "-C", repo.root, "add", "."]);
    must(["git", "-C", repo.root, "commit", "-qm", file]);
  };

  test("a workflow on the base that runs on pull requests means CI, without asking GitHub", () => {
    const repo = tempRepo();
    commit(repo, ".github/workflows/test.yml", "on:\n  pull_request:\n");
    let asked = 0;
    expect(repoCi(repo, "main", new Map(), () => (asked++, false))).toBe(true);
    expect(asked).toBe(0);
  });

  test("with only release workflows, recent merged PRs decide, and the answer is asked once per base commit", () => {
    const repo = tempRepo();
    commit(repo, ".github/workflows/release.yml", "on:\n  push:\n    branches: [main]\n");
    const cache = new Map<string, boolean>();
    let asked = 0;
    const merged = () => (asked++, false);
    expect(repoCi(repo, "main", cache, merged)).toBe(false);
    expect(repoCi(repo, "main", cache, merged)).toBe(false);
    expect(asked).toBe(1);
    commit(repo, "src/a.ts", "");
    expect(repoCi(repo, "main", cache, () => true)).toBe(true);
  });

  test("when GitHub can't say, the answer is unknown and asked again next time", () => {
    const repo = tempRepo();
    const cache = new Map<string, boolean>();
    expect(repoCi(repo, "main", cache, () => undefined)).toBeUndefined();
    expect(repoCi(repo, "main", cache, () => false)).toBe(false);
  });
});

describe("task PRs stay draft until the gate passes", () => {
  const poll = (cursor: Cursor, view: PrState, opts: Opts = {}) => scan([task("T1")], cursor, probes(view, opts), tracked);
  const ready = { id: "T1", number: 41, ready: true };
  const draft = { id: "T1", number: 41, ready: false };

  test("an approved draft whose gate passes is marked ready, at every maxRisk, and merges only above \"none\"", () => {
    expect(poll(start, open({ draft: true }), { maxRisk: "low" })).toMatchObject({ flip: [ready], merge: [{ number: 41 }], comment: [] });
    expect(poll(start, open({ draft: true }), { maxRisk: "none" })).toMatchObject({ flip: [ready], merge: [], comment: [], reasons: [] });
  });

  test("at \"none\" the risk rule doesn't apply, and every other rule does", () => {
    expect(poll(start, open({ draft: true }), { maxRisk: "none", risk: "high" }).flip).toEqual([ready]);
    const breaking = poll(start, open({ draft: true }), { maxRisk: "none", breaking: "drops a flag" });
    expect(breaking).toMatchObject({ flip: [], comment: [{ number: 41, held: ["it's a breaking change: drops a flag"] }] });
    expect(poll(start, open({ draft: true }), { maxRisk: "none", required: [] }).flip).toEqual([]);
    expect(poll(start, open({ draft: true }), { maxRisk: "none", protect: ["src/**"], changed: ["src/a.ts"] }).flip).toEqual([]);
  });

  test("above \"none\" a PR over maxRisk stays draft, with the reason in a comment", () => {
    const r = poll(start, open({ draft: true }), { maxRisk: "low", risk: "high" });
    expect(r.flip).toEqual([]);
    expect(r.comment[0]!.held[0]).toContain("risk high is above maxRisk \"low\"");
  });

  test("a draft that isn't approved, has pending or failing checks, or isn't the task's own branch stays draft with no comment", () => {
    for (const [view, opts] of [[open({ draft: true }), { approved: false }], [open({ draft: true, checks: [{ name: "test", state: "pending" }] }), {}], [open({ draft: true, checks: [{ name: "test", state: "fail" }] }), {}], [open({ draft: true, base: "foreman/T0" }), {}]] as [PrState, Opts][]) {
      expect(poll(start, view, opts)).toMatchObject({ flip: [], merge: [], comment: [] });
    }
    expect(poll(start, open({ head: "someone/else" }))).toMatchObject({ flip: [], comment: [] });
  });

  test("a ready PR whose new commit fails the gate goes back to draft", () => {
    const first = poll(start, open({ draft: false }));
    expect(first.flip).toEqual([]);
    expect(poll(first.cursor, open({ draft: false, sha: "def", checks: [{ name: "test", state: "pending" }] }))).toMatchObject({ flip: [draft], merge: [] });
    expect(poll(first.cursor, open({ draft: false, sha: "def" }), { approved: false }).flip).toEqual([draft]);
  });

  test("a held PR gets one comment per distinct hold reason, not one per poll", () => {
    const held = open({ draft: true });
    const one = poll(start, held, { required: [] });
    expect(one.comment).toEqual([{ id: "T1", number: 41, held: ["the base branch has no required checks on GitHub"] }]);
    const { effects } = recordingEffects();
    applyPass(one, [task("T1")], effects, 0);
    expect(one.cursor.commented).toEqual({ "41": ["the base branch has no required checks on GitHub"] });
    const two = poll(one.cursor, held, { required: [] });
    expect(two.comment).toEqual([]);
    const three = poll(two.cursor, held, { required: [], breaking: "drops a flag" });
    expect(three.comment).toEqual([{ id: "T1", number: 41, held: ["it's a breaking change: drops a flag", "the base branch has no required checks on GitHub"] }]);
  });

  test("a comment that fails to post is tried again on the next poll", () => {
    const one = poll(start, open({ draft: true }), { required: [] });
    applyPass(one, [task("T1")], recordingEffects({ comment: "rate limited" }).effects, 0);
    expect(poll(one.cursor, open({ draft: true }), { required: [] }).comment).toHaveLength(1);
  });

  test("the hold comment names every reason and how to take the PR over", () => {
    const text = holdComment(["a", "b"]);
    expect(text).toContain("- a\n- b");
    expect(text).toContain("mark it ready for review and merge it");
  });

  test("a held PR the user marks ready stays ready until a new commit lands", () => {
    const held = { required: [] as string[] };
    const one = poll(start, open({ draft: true }), held);
    applyPass(one, [task("T1")], recordingEffects().effects, 0);
    const marked = poll(one.cursor, open({ draft: false }), held);
    expect(marked).toMatchObject({ flip: [], merge: [] });
    expect(poll(marked.cursor, open({ draft: false }), held).flip).toEqual([]);
    expect(poll(marked.cursor, open({ draft: false, sha: "def" }), held).flip).toEqual([draft]);
  });

  test("a passing PR the user puts back to draft is neither marked ready nor merged until a new commit lands", () => {
    const one = poll(start, open({ draft: false }));
    const pulled = poll(one.cursor, open({ draft: true }));
    expect(pulled).toMatchObject({ flip: [], merge: [] });
    expect(poll(pulled.cursor, open({ draft: true }))).toMatchObject({ flip: [], merge: [] });
    expect(poll(pulled.cursor, open({ draft: true, sha: "def" }))).toMatchObject({ flip: [ready], merge: [{ sha: "def" }] });
  });

  test("status and the summary judge Foreman's own draft like the watcher does, and leave the user's draft out", () => {
    const one = poll(start, open({ draft: false }));
    const pulled = poll(one.cursor, open({ draft: true }));
    expect(pulled.cursor.prs!["41"]!.userDraft).toBe(true);
    expect(poll(start, open({ draft: true })).cursor.prs!["41"]!.userDraft).toBeUndefined();
    expect(asJudged(open({ draft: true })).draft).toBe(false);
    expect(asJudged(open({ draft: true, userDraft: true })).draft).toBe(true);
  });

  test("Foreman's own flip isn't taken for the user's on the next poll", () => {
    const one = poll(start, open({ draft: true }), { maxRisk: "none" });
    applyPass(one, [task("T1")], recordingEffects().effects, 0);
    expect(one.cursor.prs!["41"]!.draft).toBe(false);
    const after = poll(one.cursor, open({ draft: false, sha: "def", checks: [{ name: "test", state: "pending" }] }), { maxRisk: "none" });
    expect(after.flip).toEqual([draft]);
  });

  test("a PR that couldn't be marked ready isn't merged, and the orchestrator hears why once", () => {
    const one = poll(start, open({ draft: true }));
    const { calls, effects } = recordingEffects({ flip: "GraphQL error" });
    expect(applyPass(one, [task("T1")], effects, 0)).toBe(0);
    expect(calls).toEqual(["ready #41"]);
    expect(one.reasons).toEqual(["not-ready T1 #41: GraphQL error"]);
  });

  test("a ready PR that couldn't be put back to draft reaches the orchestrator", () => {
    const r = poll(start, open({ draft: false }), { approved: false });
    applyPass(r, [task("T1")], recordingEffects({ flip: "no permission" }).effects, 0);
    expect(r.reasons).toEqual(["not-drafted T1 #41: no permission"]);
  });
});

function recordingEffects(fail: { flip?: string; comment?: string; merge?: string } = {}) {
  const calls: string[] = [];
  const effects: Effects = {
    closed: () => {}, pause: () => {}, resume: () => {}, nudge: () => {}, restart: () => {}, stop: () => false, sync: () => [],
    merge: (pr) => (calls.push(`merge #${pr.number}`), fail.merge),
    flip: (pr) => (calls.push(`${pr.ready ? "ready" : "draft"} #${pr.number}`), fail.flip),
    comment: (pr) => (calls.push(`comment #${pr.number}`), fail.comment),
  };
  return { calls, effects };
}
