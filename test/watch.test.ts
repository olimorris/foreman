import { describe, expect, test } from "bun:test";
import type { TaskEvent } from "../src/events.ts";
import type { Task } from "../src/state.ts";
import type { Proc } from "../src/procs.ts";
import { applyPass, MERGE_RETRY_MS, scan, type Clock, type Cursor, type Effects, type PrState, type Probes, type ScanResult } from "../src/watch.ts";
import type { PermissionBlock } from "../src/permissions.ts";
import type { DecisionsOutlook } from "../src/outlook.ts";

process.env.TZ = "UTC";

const task = (id: string, extra: Partial<Task> = {}): Task => ({
  id,
  status: "running",
  branch: `foreman/${id}`,
  base: "main",
  worktree: `/w/${id}`,
  owns: ["src/"],
  socket: "",
  tab: { session: "s", window: "w", pane: `b-${id}` },
  createdAt: "",
  ...extra,
});

const ev = (type: TaskEvent["type"], note?: string): TaskEvent => ({ at: "", type, note });

function probes(events: Record<string, TaskEvent[]>, sha = "aaa", dead: string[] = []): Probes {
  return { events: (id) => events[id] ?? [], mainSha: () => sha, alive: (t) => !dead.includes(t.id) };
}

const empty: Cursor = { events: {} };

test("first scan records main without reporting it", () => {
  const r = scan([], empty, probes({}));
  expect(r.reasons).toEqual([]);
  expect(r.cursor.main).toBe("aaa");
});

test("reports each new event once", () => {
  const events = { T1: [ev("done", "built the pane")] };
  const first = scan([task("T1")], { ...empty, main: "aaa" }, probes(events));
  expect(first.reasons).toEqual(["done T1: built the pane"]);
  expect(scan([task("T1")], first.cursor, probes(events)).reasons).toEqual([]);
});

test("syncs itself when main moves with no merge, and hands a closed worker's tab to the lifecycle", () => {
  const p = probes({}, "bbb", ["T2"]);
  const first = scan([task("T1"), task("T2")], { ...empty, main: "aaa" }, p);
  expect(first).toMatchObject({ reasons: [], closed: ["T2"], sync: true });
  expect(scan([task("T1"), task("T2", { workerClosed: true })], first.cursor, p)).toMatchObject({ reasons: [], closed: [], sync: false });
});

test("leaves main moving to the orchestrator when a PR merged in the same pass", () => {
  const p: Probes = { ...probes({}, "bbb"), pr: () => ({ state: "MERGED", comments: 0 }) };
  const r = scan([task("T1", { pr: 7 })], { ...empty, main: "aaa", prs: { "7": { state: "OPEN", comments: 0 } } }, p, [{ key: "T1", number: 7 }]);
  expect(r).toMatchObject({ reasons: ["merged T1 #7", "main-moved bbb"], sync: false });
});

describe("rebased lines", () => {
  const start = { ...empty, main: "aaa" };
  const reasons = (t: Task, note: string) => scan([t], start, probes({ [t.id]: [ev("rebased", note)] })).reasons;

  test("a clean rebase of a task with no PR doesn't wake the orchestrator", () => {
    expect(reasons(task("T1"), "rebased onto main, tests pass")).toEqual([]);
  });

  test("a rebase of a task with a PR wakes it, since it has to deliver again", () => {
    expect(reasons(task("T1", { pr: 7 }), "rebased onto main, tests pass")).toEqual(["rebased T1: rebased onto main, tests pass"]);
  });

  test("a rebase with a conflict, a failing test or work left undone wakes it", () => {
    expect(reasons(task("T1"), "resolved a conflict in src/a.ts")).toHaveLength(1);
    expect(reasons(task("T1"), "rebased, but one test fails")).toHaveLength(1);
    expect(reasons(task("T1"), "rebased, the docs are still to do")).toHaveLength(1);
  });

  test("a rebase of a stacked task wakes it, since deliver may be waiting on it", () => {
    expect(reasons(task("T2", { stackedOn: "T1" }), "rebased onto main")).toHaveLength(1);
  });
});

test("finds a resumed worker's tab closing again, never a worker Foreman stopped, and reports the closed line once", () => {
  const start = { ...empty, main: "aaa" };
  expect(scan([task("T1")], start, probes({}, "aaa", ["T1"])).closed).toEqual(["T1"]);
  expect(scan([task("T2", { status: "over-budget" })], start, probes({}, "aaa", ["T2"])).closed).toEqual([]);
  const line = probes({ T1: [ev("worker-closed")] }, "aaa", ["T1"]);
  const woke = scan([task("T1", { workerClosed: true })], start, line);
  expect(woke).toMatchObject({ reasons: ["worker-closed T1"], closed: [] });
  expect(scan([task("T1", { workerClosed: true })], woke.cursor, line).reasons).toEqual([]);
});

describe("stalls", () => {
  const min = 60_000;
  const quiet = (last: number): Probes => ({ ...probes({}), lastActivity: () => last });
  const check = (now: number, waiting: string[] = []) => ({ now, stallMs: 20 * min, waiting: () => waiting });
  const start = { ...empty, main: "aaa" };

  test("nudges at the threshold and restarts at twice it, without waking the orchestrator", () => {
    expect(scan([task("T1")], start, quiet(0), [], check(19 * min)).nudge).toEqual([]);
    const nudged = scan([task("T1")], start, quiet(0), [], check(20 * min));
    expect(nudged).toMatchObject({ nudge: [{ id: "T1" }], restart: [], reasons: [] });
    expect(scan([task("T1")], nudged.cursor, quiet(0), [], check(30 * min))).toMatchObject({ nudge: [], restart: [] });
    const restarted = scan([task("T1")], nudged.cursor, quiet(0), [], check(40 * min));
    expect(restarted).toMatchObject({ restart: ["T1"], reasons: [] });
    expect(scan([task("T1")], restarted.cursor, quiet(0), [], check(90 * min)).restart).toEqual([]);
    expect(scan([task("T1")], restarted.cursor, quiet(50 * min), [], check(70 * min)).nudge.map((n) => n.id)).toEqual(["T1"]);
  });

  test("tells the orchestrator once a worker hangs again after two restarts", () => {
    let cursor: Cursor = start;
    let last = 0;
    for (let i = 0; i < 2; i++) {
      cursor = scan([task("T1")], cursor, quiet(last), [], check(last + 40 * min)).cursor;
      last += 50 * min;
    }
    const r = scan([task("T1")], cursor, quiet(last), [], check(last + 40 * min, ["T6"]));
    expect(r).toMatchObject({ restart: [], reasons: ["stuck T1: hung again after 2 restarts, and T6 waits on it"] });
  });

  describe("by CPU use", () => {
    const worker = task("T1", { socket: "/tmp/foreman-x/T1.sock" });
    // A worker running a build, with CPU time that grows by the given seconds each minute until it stops at quietFrom.
    const building = (perMinute: number, quietFrom = Infinity) => (now: number): Proc[] => [
      { pid: 10, ppid: 5, cpuMs: 1000, ageMs: now, command: "claude --messaging-socket-path /tmp/foreman-x/T1.sock" },
      { pid: 11, ppid: 10, cpuMs: 0, ageMs: now, command: "/bin/zsh -c source snapshot.sh && eval 'swift build'" },
      { pid: 12, ppid: 11, cpuMs: (Math.min(now, quietFrom) / min) * perMinute * 1000, ageMs: now, command: "/usr/bin/swift build -c release" },
    ];
    // One pass a minute for the given minutes, as the watcher would make, with the worker silent from minute 0.
    function passes(minutes: number, procs: (now: number) => Proc[], cursor: Cursor = start) {
      const seen: { at: number; nudge: string[]; restart: string[]; reasons: string[] }[] = [];
      for (let m = 0; m <= minutes; m++) {
        const now = m * min;
        const r = scan([worker], cursor, { ...probes({}), lastActivity: () => 0, processes: () => procs(now) }, [], check(now));
        cursor = r.cursor;
        if (r.nudge.length || r.restart.length || r.reasons.length) seen.push({ at: m, nudge: r.nudge.map((n) => n.text), restart: r.restart, reasons: r.reasons });
      }
      return seen;
    }

    test("leaves a silent worker alone while its commands use CPU, until four times the stall period", () => {
      expect(passes(90, building(30))).toEqual([{ at: 80, nudge: [], restart: ["T1"], reasons: [] }]);
    });

    test("nudges once its commands go quiet, naming the command, and restarts at twice the stall period", () => {
      const seen = passes(90, building(30, 30 * min));
      expect(seen.map((s) => [s.at, s.restart])).toEqual([[50, []], [70, ["T1"]]]);
      expect(seen[0]!.nudge[0]).toContain('"swift build -c release" in your worktree has used no CPU for 20 minutes');
    });

    test("counts a trickle of CPU under the busy line as quiet", () => {
      expect(passes(40, building(1)).map((s) => s.at)).toEqual([20, 40]);
    });

    test("says in the stuck line whether the command was busy or quiet", () => {
      const twice = { ...start, restarts: { T1: 2 } };
      expect(passes(80, building(30), twice).at(-1)!.reasons).toEqual(['stuck T1: hung again after 2 restarts, though "swift build -c release" is still using CPU']);
      expect(passes(40, building(0), twice).at(-1)!.reasons).toEqual(['stuck T1: hung again after 2 restarts, waiting on "swift build -c release", which uses no CPU']);
    });

    test("waits for a second look at CPU use before judging a worker that has been silent since before the watcher started", () => {
      const p = (now: number) => ({ ...probes({}), lastActivity: () => 0, processes: () => building(30)(now) });
      const first = scan([worker], start, p(50 * min), [], check(50 * min));
      expect(first).toMatchObject({ nudge: [], restart: [] });
      expect(scan([worker], first.cursor, p(51 * min), [], check(51 * min))).toMatchObject({ nudge: [], restart: [] });
    });

    test("leaves a serial make alone, whose compiler runs exit before ps can count their CPU", () => {
      const make = (now: number): Proc[] => [...building(0)(now).slice(0, 2), { pid: 12, ppid: 11, cpuMs: 50, ageMs: now, command: "make" }, { pid: 100 + now / min, ppid: 12, cpuMs: 20, ageMs: 1000, command: "cc -c foo.c" }];
      expect(passes(90, make).map((s) => [s.at, s.restart])).toEqual([[80, ["T1"]]]);
    });

    test("nudges about the hung test, not the dev server running beside it", () => {
      const both = (now: number): Proc[] => [
        ...building(0)(now),
        { pid: 20, ppid: 10, cpuMs: 0, ageMs: now, command: "/bin/zsh -c eval 'swift test'" },
        { pid: 21, ppid: 20, cpuMs: 0, ageMs: now - min, command: "swift test --filter Export" },
      ];
      expect(passes(20, both).at(-1)!.nudge[0]).toContain('"swift test --filter Export" in your worktree');
    });

    test("never counts the worker's own CPU use", () => {
      const thinking = (now: number) => [{ pid: 10, ppid: 5, cpuMs: now, ageMs: now, command: "claude --messaging-socket-path /tmp/foreman-x/T1.sock" }];
      expect(passes(20, thinking).map((s) => s.at)).toEqual([20]);
    });
  });

  test("never nudges or restarts a worker waiting at a permission prompt, and counts its silence afresh once it's answered", () => {
    const prompt: PermissionBlock = { role: "worker", task: "T1", id: "p1", at: "", kind: "prompt", tool: "Bash", action: "run", target: "gh pr merge 41", rule: "Bash(gh pr merge *)" };
    const waiting = (last: number): Probes => ({ ...quiet(last), blocks: () => [prompt] });
    let cursor = scan([task("T1")], start, waiting(0), [], check(20 * min)).cursor;
    for (const now of [40, 90, 200]) {
      const r = scan([task("T1")], cursor, waiting(0), [], check(now * min));
      expect(r).toMatchObject({ nudge: [], restart: [] });
      expect(r.reasons.filter((l) => l.startsWith("stuck"))).toEqual([]);
      cursor = r.cursor;
    }
    expect(scan([task("T1")], cursor, quiet(200 * min), [], check(210 * min)).nudge).toEqual([]);
  });

  test("leaves workers alone that aren't running", () => {
    expect(scan([task("T1", { status: "done" })], start, quiet(0), [], check(60 * min)).reasons).toEqual([]);
    expect(scan([task("T1", { status: "blocked" })], start, quiet(0), [], check(60 * min)).reasons).toEqual([]);
  });
});

test("reports new PR comments and a merge once each, only when gh was polled", () => {
  const prs = [{ key: "T1", number: 41 }];
  const p = (state: string, comments: number): Probes => ({ ...probes({}), pr: () => ({ state, comments }) });
  const first = scan([], { ...empty, main: "aaa" }, p("OPEN", 1), prs);
  expect(first.reasons).toEqual([]);
  const second = scan([], first.cursor, p("MERGED", 3), prs);
  expect(second.reasons).toEqual(["pr-comments T1 #41 (+2)", "merged T1 #41"]);
  expect(scan([], second.cursor, p("MERGED", 3), prs).reasons).toEqual([]);
  expect(scan([], first.cursor, probes({}), prs).reasons).toEqual([]);
});

test("clips long notes so the wake line stays one line", () => {
  const r = scan([task("T1")], { ...empty, main: "aaa" }, probes({ T1: [ev("blocked", "x".repeat(300))] }));
  expect(r.reasons[0]!.length).toBeLessThan(120);
});

describe("usage limit", () => {
  const min = 60_000;
  const at = (hhmm: string) => Date.parse(`2026-11-25T${hhmm}:00Z`);
  const hit = { at: at("14:00"), resetsAt: at("15:45"), guessed: false };
  const limited = (atLimit: string[], events: Record<string, TaskEvent[]> = {}, sha = "aaa"): Probes => ({
    ...probes(events, sha),
    lastActivity: () => at("13:00"),
    limit: (t) => (atLimit.includes(t.id) ? hit : undefined),
  });
  const check = (hhmm: string) => ({ now: at(hhmm), stallMs: 20 * min });
  const crew = (status: Task["status"] = "running") => [task("T1", { status }), task("T2", { status }), task("T3", { status: "done" })];
  const start = { ...empty, main: "aaa" };

  test("a worker at the limit pauses every running worker, with no nudge, restart or stuck line", () => {
    const r = scan(crew(), start, limited(["T1"]), [], check("14:00"));
    expect(r).toMatchObject({ pause: ["T1", "T2"], nudge: [], restart: [], resume: [], reasons: [] });
    expect(r.notice).toBe("usage-limit: T1 hit the usage limit, which resets at 15:45. T1 and T2 are paused and reviews wait until then");
    expect(r.cursor.limit).toMatchObject({ by: "T1", resetsAt: at("15:45"), paused: ["T1", "T2"], announced: true });
  });

  test("holds everything else until the reset, then resumes the workers and reports what it held", () => {
    const hitPass = scan(crew(), start, limited(["T1"]), [], check("14:00"));
    const events = { T3: [ev("reviewed", "approve, round 1, risk low: fine")] };
    const waiting = scan(crew("limited"), hitPass.cursor, limited(["T1"], events, "bbb"), [], check("15:00"));
    expect(waiting).toMatchObject({ reasons: [], pause: [], resume: [], nudge: [], restart: [] });
    expect(waiting.notice).toBeUndefined();
    expect(scan(crew("limited"), waiting.cursor, limited(["T1"], events, "bbb"), [], check("15:45")).resume).toEqual([]);

    const reset = scan(crew("limited"), waiting.cursor, limited(["T1"], events, "bbb"), [], check("15:46"));
    expect(reset.resume).toEqual(["T1", "T2"]);
    expect(reset.reasons).toEqual(["usage-limit-reset: resumed T1 and T2", "reviewed T3: approve, round 1, risk low: fine", "main-moved bbb"]);
    expect(reset.cursor.limit).toBeUndefined();
  });

  test("a resumed worker's old limit line doesn't pause it again, and its silence counts from the resume", () => {
    const hitPass = scan(crew(), start, limited(["T1"]), [], check("14:00"));
    const reset = scan(crew("limited"), hitPass.cursor, limited(["T1"]), [], check("15:46"));
    const after = scan(crew(), reset.cursor, limited(["T1"]), [], check("16:00"));
    expect(after).toMatchObject({ pause: [], nudge: [], restart: [], reasons: [] });
    expect(scan(crew(), after.cursor, limited(["T1"]), [], check("16:06")).nudge.map((n) => n.id)).toEqual(["T1", "T2"]);
  });

  test("a worker that starts working again during the wait is paused too", () => {
    const hitPass = scan(crew(), start, limited(["T1"]), [], check("14:00"));
    const tasks = [task("T1", { status: "limited" }), task("T2", { status: "limited" }), task("T3")];
    const r = scan(tasks, hitPass.cursor, limited([]), [], check("14:30"));
    expect(r.pause).toEqual(["T3"]);
    expect(r.cursor.limit!.paused).toEqual(["T1", "T2", "T3"]);
  });

  test("a limit the reviewer recorded pauses the workers on the next pass", () => {
    const fromReviewer = { ...start, limit: { since: at("14:00"), resetsAt: at("15:45"), by: "T3's reviewer", paused: [] } };
    const r = scan(crew(), fromReviewer, limited([]), [], check("14:01"));
    expect(r.pause).toEqual(["T1", "T2"]);
    expect(r.notice).toStartWith("usage-limit: T3's reviewer hit the usage limit, which resets at 15:45");
  });

  test("a wait whose time has already passed when the watcher first sees it ends without a line", () => {
    const stale = { ...start, limit: { since: at("14:00"), resetsAt: at("15:45"), by: "T3's reviewer", paused: [] } };
    const r = scan(crew(), stale, limited([]), [], check("17:00"));
    expect(r).toMatchObject({ pause: [], resume: [], reasons: [] });
    expect(r.cursor.limit).toBeUndefined();
  });
});

describe("permission blocks", () => {
  const b = (id: string, extra: Partial<PermissionBlock> = {}): PermissionBlock =>
    ({ role: "worker", task: "T5", worker: "W2", id, at: "", kind: "judged", tool: "Bash", action: "run", target: "gh pr merge 41", rule: "Bash(gh pr merge *)", ...extra });
  const start = { ...empty, main: "aaa" };
  const blocked = (blocks: PermissionBlock[]): Probes => ({ ...probes({}), blocks: () => blocks });

  test("wakes the orchestrator once per block with the line to tell the user", () => {
    const first = scan([task("T5")], start, blocked([b("x1")]));
    expect(first.reasons).toEqual(["permission T5: W2 on T5 was blocked from running `gh pr merge 41` by auto mode. To allow it, add `Bash(gh pr merge *)` in /permissions in that worker's tab, or tell me to skip it."]);
    expect(scan([task("T5")], first.cursor, blocked([b("x1")])).reasons).toEqual([]);
    const second = scan([task("T5")], first.cursor, blocked([b("x1"), b("x2", { target: "gh pr merge 42" })]));
    expect(second.reasons).toHaveLength(1);
    expect(second.reasons[0]).toContain("`gh pr merge 42`");
  });

  test("never wakes the orchestrator for its own blocks", () => {
    expect(scan([], start, blocked([b("o1", { role: "orchestrator", task: undefined, worker: undefined })])).reasons).toEqual([]);
  });
});

describe("a whole pass", () => {
  const start: Cursor = { ...empty, main: "aaa" };
  const cost = (id: string, total: number) => ({ id, worker: total, review: 0, total, unpriced: [] });

  function recording(fail: Partial<Record<keyof Effects, string>> = {}, closed: string[] = [], synced: string[] = [], paced?: () => string | undefined) {
    const calls: string[] = [];
    const act = (name: keyof Effects, what: string) => {
      calls.push(`${name} ${what}`);
      if (fail[name]) throw new Error(fail[name]);
    };
    const effects: Effects = {
      closed: (t) => act("closed", t.id),
      pause: (t, note) => act("pause", `${t.id}: ${note}`),
      resume: (t) => act("resume", t.id),
      nudge: (t) => act("nudge", t.id),
      restart: (t) => act("restart", t.id),
      merge: (pr) => (calls.push(`merge #${pr.number}`), fail.merge),
      flip: (pr) => (calls.push(`${pr.ready ? "ready" : "draft"} #${pr.number}`), fail.flip),
      comment: (pr) => (calls.push(`comment #${pr.number}: ${pr.held.join("; ")}`), fail.comment),
      stop: (t, note) => (calls.push(`stop ${t.id}: ${note}`), !closed.includes(t.id)),
      sync: () => (act("sync", "main"), synced),
      ...(paced ? { paced } : {}),
    };
    return { calls, effects };
  }

  test("a pass doesn't merge a ready PR while the pace says to wait, and the decisions PR isn't paced", () => {
    const tasks = [task("T1")];
    const ready = (id: string, number: number) => ({ id, number, sha: "abc" });
    const merges = (paced: () => string | undefined, ids: string[]) => {
      const { calls, effects } = recording({}, [], [], paced);
      applyPass({ ...scan(tasks, start, probes({})), merge: ids.map((id, i) => ready(id, 40 + i)) }, tasks, effects, 0);
      return calls.filter((c) => c.startsWith("merge"));
    };
    expect(merges(() => "quota reached", ["T1", "T2"])).toEqual([]);
    expect(merges(() => undefined, ["T1", "T2"])).toEqual(["merge #40", "merge #41"]);
    let merged = 0;
    const once = () => (merged++ ? "quota reached" : undefined);
    const { calls, effects } = recording({}, [], [], once);
    applyPass({ ...scan(tasks, start, probes({})), merge: [ready("T1", 40), ready("T2", 41)] }, tasks, { ...effects, merge: (pr) => (calls.push(`merge #${pr.number}`), undefined) }, 0);
    expect(calls.filter((c) => c.startsWith("merge"))).toEqual(["merge #40"]);
    expect(merges(() => "quota reached", ["decisions"])).toEqual(["merge #40"]);
  });

  test("a task over its limit is stopped, and the orchestrator hears about it once", () => {
    const tasks = [task("T1"), task("T2")];
    const p: Probes = { ...probes({}), spend: () => ({ costs: [cost("T1", 6.5), cost("T2", 1)], plan: 7.5, budget: { perTask: 5, plan: 40 } }) };
    const { calls, effects } = recording();
    const first = scan(tasks, start, p);
    applyPass(first, tasks, effects, 0);
    expect(first.reasons).toEqual(["over-budget T1: $6.50 of $5.00", "stopped T1"]);
    expect(calls).toEqual(["stop T1: over budget, $6.50 of $5.00"]);

    const second = scan(tasks, first.cursor, p);
    applyPass(second, tasks, effects, 0);
    expect(second.reasons).toEqual(["stopped T1"]);
    const third = scan([task("T1", { status: "over-budget" }), task("T2")], second.cursor, p);
    applyPass(third, tasks, recording({}, ["T1"]).effects, 0);
    expect(third.reasons).toEqual([]);
  });

  test("with a 25% overage on a $20 limit, a task runs to $25 and stops there, naming the limit and the overage", () => {
    const tasks = [task("T1")];
    const at = (usd: number): Probes => ({ ...probes({}), spend: () => ({ costs: [cost("T1", usd)], plan: usd, budget: { perTask: 20, plan: 100, overage: "25%" } }) });
    expect(scan(tasks, start, at(24.99)).stop).toEqual([]);
    expect(scan(tasks, start, at(25)).stop).toEqual([]);
    const { calls, effects } = recording();
    const r = scan(tasks, start, at(25.01));
    applyPass(r, tasks, effects, 0);
    expect(r.reasons).toEqual(["over-budget T1: $25.01 of its $20.00 limit plus $5.00 overage", "stopped T1"]);
    expect(calls).toEqual(["stop T1: over budget, $25.01 of its $20.00 limit plus $5.00 overage"]);
  });

  test("with a 25% overage on a $100 plan, every task runs to $125 and stops there, naming the limit and the overage", () => {
    const tasks = [task("T1")];
    const at = (plan: number): Probes => ({ ...probes({}), spend: () => ({ costs: [cost("T1", 2)], plan, budget: { perTask: 5, plan: 100, overage: "25%" } }) });
    expect(scan(tasks, start, at(110)).stop).toEqual([]);
    expect(scan(tasks, start, at(125)).stop).toEqual([]);
    const { calls, effects } = recording();
    const r = scan(tasks, start, at(126));
    applyPass(r, tasks, effects, 0);
    expect(r.reasons).toEqual(["over-budget plan: $126.00 of its $100.00 limit plus $25.00 overage", "stopped T1"]);
    expect(calls).toEqual(["stop T1: the plan is over budget, $126.00 of its $100.00 limit plus $25.00 overage"]);
  });

  test("a dollar overage lets the plan run that many dollars past its limit", () => {
    const tasks = [task("T1")];
    const at = (plan: number): Probes => ({ ...probes({}), spend: () => ({ costs: [cost("T1", 2)], plan, budget: { perTask: 5, plan: 100, overage: "$5" } }) });
    expect(scan(tasks, start, at(105)).stop).toEqual([]);
    expect(scan(tasks, start, at(105.01)).stop).toEqual([{ id: "T1", note: "the plan is over budget, $105.01 of its $100.00 limit plus $5.00 overage" }]);
  });

  test("with no overage, a plan over its limit stops every task, naming why", () => {
    const tasks = [task("T1")];
    const p: Probes = { ...probes({}), spend: () => ({ costs: [cost("T1", 2)], plan: 41, budget: { perTask: 5, plan: 40 } }) };
    const { calls, effects } = recording();
    const r = scan(tasks, start, p);
    applyPass(r, tasks, effects, 0);
    expect(r.reasons).toEqual(["over-budget plan: $41.00 of $40.00", "stopped T1"]);
    expect(calls).toEqual(["stop T1: the plan is over budget"]);
  });

  test("a failed restart, resume or merge reaches the orchestrator", () => {
    const tasks = [task("T1"), task("T2", { status: "pr-open", pr: 9 })];
    const { calls, effects } = recording({ restart: "the tab won't open", merge: "Pull request is not mergeable" });
    const r = { ...scan(tasks, start, probes({})), restart: ["T1"], resume: [], merge: [{ id: "T2", number: 9, sha: "abc" }] };
    expect(applyPass(r, tasks, effects, 0)).toBe(0);
    expect(calls).toEqual(["restart T1", "merge #9"]);
    expect(r.reasons).toEqual(["stuck T1: restarting its hung worker failed: the tab won't open", "not-merged T2 #9: Pull request is not mergeable"]);
    expect(r.cursor.refusedAt).toEqual({ "9": 0 });
  });

  describe("a refused merge", () => {
    const tasks = [task("T2", { status: "pr-open", pr: 9 })];
    const tracked = [{ key: "T2", number: 9, base: "main" }];
    const pr: PrState = { state: "OPEN", comments: 0, base: "main", head: "foreman/T2", sha: "abc", checks: [{ name: "test", state: "pass" }] };
    const github = (delivered?: number): Probes => ({ ...probes({}), pr: () => pr, outlook: () => ({ state: "merge" }), deliveredAt: () => delivered });
    const at = (now: number): Clock => ({ now, stallMs: 20 * 60_000 });
    const refused = (cursor: Cursor, now: number) => {
      const r = scan(tasks, cursor, github(), tracked, at(now));
      applyPass(r, tasks, recording({ merge: "Pull request is not mergeable" }).effects, now);
      return r;
    };

    test("waits five minutes before the watcher tries it again on the same commit, and the same refusal is reported once", () => {
      const first = refused(start, 0);
      expect(first.reasons).toEqual(["not-merged T2 #9: Pull request is not mergeable"]);
      expect(scan(tasks, first.cursor, github(), tracked, at(MERGE_RETRY_MS - 1)).merge).toEqual([]);
      const second = refused(first.cursor, MERGE_RETRY_MS);
      expect(second.merge).toEqual([{ id: "T2", number: 9, sha: "abc" }]);
      expect(second.reasons).toEqual([]);
    });

    test("is tried again straight after deliver pushes the same commit, and its refusal is reported again", () => {
      const first = refused(start, 0);
      const delivered = scan(tasks, first.cursor, github(30_000), tracked, at(60_000));
      expect(delivered.merge).toEqual([{ id: "T2", number: 9, sha: "abc" }]);
      applyPass(delivered, tasks, recording({ merge: "Pull request is not mergeable" }).effects, 60_000);
      expect(delivered.reasons).toEqual(["not-merged T2 #9: Pull request is not mergeable"]);
    });
  });

  test("a sync with nothing for the orchestrator keeps the watch going", () => {
    const { calls, effects } = recording();
    const r = scan([task("T1")], start, probes({}, "bbb"));
    applyPass(r, [task("T1")], effects, 0);
    expect(calls).toEqual(["sync main"]);
    expect(r.reasons).toEqual([]);
  });

  test("a sync that finds a merge, or fails, wakes the orchestrator", () => {
    const found = scan([task("T1")], start, probes({}, "bbbbbbbbbb"));
    applyPass(found, [task("T1")], recording({}, [], ["merged: T1. Tear them down, then call next"]).effects, 0);
    expect(found.reasons).toEqual(["main-moved bbbbbbbb, and the watcher's sync found: merged: T1. Tear them down, then call next"]);
    const failed = scan([task("T1")], start, probes({}, "bbb"));
    applyPass(failed, [task("T1")], recording({ sync: "no origin" }).effects, 0);
    expect(failed.reasons).toEqual(["main-moved bbb, and the watcher's sync failed, so call sync: no origin"]);
  });

  test("a worker at the usage limit is paused with the time it resets in the log", () => {
    const tasks = [task("T1")];
    const p: Probes = { ...probes({}), limit: () => ({ at: Date.parse("2026-11-25T14:00:00Z"), resetsAt: Date.parse("2026-11-25T15:45:00Z"), guessed: false }) };
    const { calls, effects } = recording();
    const r = scan(tasks, start, p, [], { now: Date.parse("2026-11-25T14:01:00Z"), stallMs: 20 * 60_000 });
    applyPass(r, tasks, effects, Date.parse("2026-11-25T14:01:00Z"));
    expect(calls).toEqual(["pause T1: usage limit, resets 15:45"]);
  });
});

describe("the decisions PR", () => {
  const prs = [{ key: "decisions", number: 41 }];
  const github = (outlook: DecisionsOutlook): Probes => ({ ...probes({}), pr: () => ({ state: "OPEN", comments: 0, sha: "abc" }), decisions: () => outlook });

  test("is merged once the outlook says merge, and the merge goes through the usual refusal handling", () => {
    const r = scan([], { ...empty, main: "aaa" }, github({ state: "merge" }), prs);
    expect(r.merge).toEqual([{ id: "decisions", number: 41, sha: "abc" }]);
  });

  test("says why it waits once, in one line", () => {
    const o: DecisionsOutlook = { state: "user", hold: { outside: ["src/a.ts"] } };
    const first = scan([], { ...empty, main: "aaa" }, github(o), prs);
    expect(first.merge).toEqual([]);
    expect(first.reasons).toEqual(["decisions-waits decisions #41: it changes files outside the decisions folder: src/a.ts"]);
    expect(scan([], first.cursor, github(o), prs).reasons).toEqual([]);
  });

  test("held by the merge gate it never merges, says why once and keeps the reasons for status", () => {
    const o: DecisionsOutlook = { state: "user", gate: [{ why: "no-required-checks" }, { why: "baseline-unreadable" }] };
    const first = scan([], { ...empty, main: "aaa" }, github(o), prs);
    expect(first.merge).toEqual([]);
    expect(first.reasons).toEqual(["decisions-waits decisions #41: the base branch has no required checks on GitHub and there's no baseline of its base branch to read, so run baseline"]);
    expect(first.cursor.prs!["41"]!.gate).toEqual(["held: the base branch has no required checks on GitHub", "held: there's no baseline of its base branch to read, so run baseline"]);
    expect(scan([], first.cursor, github(o), prs).reasons).toEqual([]);
    expect(scan([], first.cursor, github({ state: "merge" }), prs).cursor.prs!["41"]!.gate).toBeUndefined();
  });

  test("a failing check is reported by name and nothing merges", () => {
    const r = scan([], { ...empty, main: "aaa" }, github({ state: "failing", failing: ["test"], gate: [{ why: "failed-checks", checks: ["test"] }] }), prs);
    expect(r.reasons).toEqual(["decisions-waits decisions #41: check test failed"]);
    expect(r.merge).toEqual([]);
  });
});

describe("a pass after foreman halt", () => {
  const pass = (extra: Partial<ScanResult> = {}): ScanResult => ({ reasons: [], cursor: { events: {}, main: "aaa" }, closed: [], nudge: [], restart: [], pause: [], resume: [], merge: [], flip: [], comment: [], stop: [], sync: false, ...extra });

  function effectsWith(halted: { merge?: string; start?: string }) {
    const calls: string[] = [];
    const effects: Effects = {
      closed: () => {},
      pause: () => {},
      resume: (t) => void calls.push(`resume ${t.id}`),
      nudge: () => {},
      restart: (t) => void calls.push(`restart ${t.id}`),
      merge: (pr) => (calls.push(`merge #${pr.number}`), undefined),
      flip: () => undefined,
      comment: () => undefined,
      stop: () => false,
      sync: () => [],
      halted: () => halted,
    };
    return { calls, effects };
  }

  test("merges nothing, and the orchestrator hears why once", () => {
    const { calls, effects } = effectsWith({ merge: "foreman halt turned merging off" });
    const first = pass({ merge: [{ id: "T1", number: 41, sha: "s" }] });
    expect(applyPass(first, [task("T1")], effects, 0)).toBe(0);
    expect(calls).toEqual([]);
    expect(first.reasons).toEqual(["not-merged T1 #41: foreman halt turned merging off"]);
    const second = pass({ cursor: first.cursor, merge: [{ id: "T1", number: 41, sha: "s" }] });
    applyPass(second, [task("T1")], effects, 0);
    expect(second.reasons).toEqual([]);
    expect(calls).toEqual([]);
  });

  test("starts no worker, whether resuming after the usage limit or restarting a hung one", () => {
    const { calls, effects } = effectsWith({ start: "Foreman is halted" });
    const r = pass({ resume: ["T1"], restart: ["T2"] });
    applyPass(r, [task("T1"), task("T2")], effects, 0);
    expect(calls).toEqual([]);
    expect(r.reasons).toEqual(["not-resumed T1: Foreman is halted", "stuck T2: not restarted, Foreman is halted"]);
  });

  test("merges and starts as usual once nothing holds", () => {
    const { calls, effects } = effectsWith({});
    applyPass(pass({ resume: ["T1"], restart: ["T2"], merge: [{ id: "T3", number: 7, sha: "s" }] }), [task("T1"), task("T2"), task("T3")], effects, 0);
    expect(calls).toEqual(["resume T1", "restart T2", "merge #7"]);
  });
});
