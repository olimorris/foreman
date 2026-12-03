import { describe, expect, test } from "bun:test";
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempRepo } from "../../test/helpers.ts";
import { saveConfig } from "../config.ts";
import { parsePlan, savePlan } from "../plan.ts";
import { mergeGate, reasonText, type GateInput } from "./gate.ts";
import { paceInput, paceReasons, paceRefusal, recordMerge, runMerges } from "./pace.ts";

const MIN = 60_000;
const at = (minutes: number) => minutes * MIN;
const gate = (extra: Partial<GateInput> = {}) => mergeGate({ required: ["test"], checks: [{ name: "test", state: "pass" }], baseline: { files: [], unlocated: false }, changed: () => [], ...extra });
const holds = (pace: { perRun: number; cooldownMinutes: number }, merges: number[] | undefined, now: number) => {
  const g = gate({ pace: { pace, merges, now } });
  return g.verdict === "allow" ? "allow" : g.reasons.map(reasonText);
};

describe("the pace rules", () => {
  test("a PR merges while the run is under its quota and past its cooldown", () => {
    expect(holds({ perRun: 3, cooldownMinutes: 0 }, [at(1), at(2)], at(2))).toBe("allow");
    expect(holds({ perRun: 3, cooldownMinutes: 10 }, [at(1)], at(11))).toBe("allow");
    expect(holds({ perRun: 3, cooldownMinutes: 10 }, [], at(0))).toBe("allow");
  });

  test("the merge after the quota is held as quota reached", () => {
    expect(holds({ perRun: 2, cooldownMinutes: 0 }, [at(1), at(2)], at(3))).toEqual(["quota reached: Foreman already merged 2 in this run (perRun is 2)"]);
    expect(holds({ perRun: 1, cooldownMinutes: 0 }, [at(1), at(2)], at(3))).toHaveLength(1);
  });

  test("a merge inside the cooldown is held, and says how long is left", () => {
    expect(holds({ perRun: 3, cooldownMinutes: 10 }, [at(1)], at(5))).toEqual(["cooldown: it waits 6 more minutes after the last merge (cooldownMinutes is 10)"]);
    expect(holds({ perRun: 3, cooldownMinutes: 10 }, [at(1)], at(10.5))).toEqual(["cooldown: it waits 1 more minute after the last merge (cooldownMinutes is 10)"]);
  });

  test("the cooldown counts from the latest merge, not the first", () => {
    expect(holds({ perRun: 5, cooldownMinutes: 10 }, [at(1), at(30)], at(35))).toHaveLength(1);
  });

  test("a hit quota and a cooldown are both named", () => {
    expect(paceReasons({ pace: { perRun: 1, cooldownMinutes: 10 }, merges: [at(1)], now: at(2) }).map((r) => r.why)).toEqual(["quota-reached", "cooldown"]);
  });

  test("a record that can't be read holds the PR", () => {
    expect(holds({ perRun: 3, cooldownMinutes: 0 }, undefined, 0)).toEqual(["Foreman's record of its merges in this run couldn't be read"]);
  });

  test("the pace is only checked when the caller gives one", () => {
    expect(gate().verdict).toBe("allow");
  });
});

describe("the record of merges", () => {
  test("counts Foreman's merges, and survives a restart because it is read from disk", () => {
    const repo = tempRepo();
    expect(runMerges(repo)).toEqual([]);
    recordMerge(repo, { id: "T1", number: 4 }, at(1));
    recordMerge(repo, { id: "T2", number: 5 }, at(2));
    expect(runMerges(repo)).toEqual([at(1), at(2)]);
  });

  test("with a plan, only merges since it started count", () => {
    const repo = tempRepo();
    recordMerge(repo, { id: "T1", number: 4 }, at(1));
    recordMerge(repo, { id: "T2", number: 5 }, at(100));
    savePlan(repo, { ...parsePlan("# Plan: x\n\n## T3: y\n- Brief: z\n"), startedAt: new Date(at(50)).toISOString() });
    expect(runMerges(repo)).toEqual([at(100)]);
  });

  test("a damaged line makes it unreadable, so the PR is held", () => {
    const repo = tempRepo();
    recordMerge(repo, { id: "T1", number: 4 }, at(1));
    appendFileSync(join(repo.foreman, "merges.jsonl"), "not json\n");
    expect(runMerges(repo)).toBeUndefined();
    expect(paceRefusal(repo)).toContain("couldn't be read");
  });

  test("a merge the user made never counts, since only the watcher records", () => {
    const repo = tempRepo();
    expect(paceRefusal(repo)).toBeUndefined();
  });

  test("perRun defaults to 3 and the config sets it", () => {
    const repo = tempRepo();
    for (const n of [1, 2, 3]) recordMerge(repo, { id: `T${n}`, number: n });
    expect(paceInput(repo).pace).toEqual({ perRun: 3, cooldownMinutes: 0 });
    expect(paceRefusal(repo)).toContain("quota reached");
    saveConfig(repo, { autonomy: { merging: { maxRisk: "low", perRun: 4, cooldownMinutes: 30 } } });
    expect(paceRefusal(repo)).toContain("cooldown");
  });

  test("a bad setting leaves the merges unread, so nothing merges", () => {
    const repo = tempRepo();
    saveConfig(repo, { autonomy: { merging: { maxRisk: "low", perRun: 0 } } });
    expect(paceRefusal(repo)).toContain("couldn't be read");
    writeFileSync(join(repo.foreman, "merges.jsonl"), "");
  });
});
