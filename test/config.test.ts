import { describe, expect, test } from "bun:test";
import { defaultConvention } from "../src/adr.ts";
import { adrConvention, alwaysRules, breakingOf, checkInLines, checkIns, ledgerOnly, levelMeaning, loadConfig, movedKeyLines, neverRules, protectedGlobs, saveConfig, type Config, type Level } from "../src/config.ts";
import { gatherPane } from "../src/pane.ts";
import { STALL_MINUTES } from "../src/watch.ts";
import { tempRepo } from "./helpers.ts";
import { overageLine, overageUsd, parseOverage } from "../src/cost.ts";

describe("check-in levels", () => {
  test("default to merging 3 and decisions 1", () => {
    expect(checkIns({})).toEqual({ merging: 3, decisions: 1 });
    expect(checkIns({ checkIns: { decisions: 0 } })).toEqual({ merging: 3, decisions: 0 });
  });

  test("every level of every area has its meaning in words", () => {
    for (const level of [0, 1, 2, 3] as Level[]) for (const area of ["merging", "decisions"] as const) expect(levelMeaning(area, level).length).toBeGreaterThan(10);
    expect(levelMeaning("merging", 3)).toBe("you merge every PR");
    expect(levelMeaning("merging", 2)).toBe("Foreman merges low-risk PRs");
    expect(levelMeaning("decisions", 0)).toBe("the orchestrator never asks, and lists its calls in the PR");
    expect(checkInLines({ merging: 3, decisions: 1 })).toEqual([
      "Merging 3: you merge every PR",
      "Decisions 1: the orchestrator asks only when a call would make a breaking change or touch a protected path",
    ]);
  });

  test("refuse a bad value with a line that names the setting", () => {
    const bad = (checkIns: unknown) => ({ checkIns }) as Config;
    expect(() => checkIns(bad({ merging: 4 }))).toThrow("checkIns.merging in .foreman/config.json must be 0, 1, 2 or 3, not 4");
    expect(() => checkIns(bad({ decisions: "2" }))).toThrow('checkIns.decisions in .foreman/config.json must be 0, 1, 2 or 3, not "2"');
    expect(() => checkIns(bad({ merging: 1.5 }))).toThrow("checkIns.merging");
    expect(() => checkIns(bad([]))).toThrow("checkIns in .foreman/config.json must be an object");
  });
});

describe("budget overage", () => {
  test("reads a percentage or dollars", () => {
    expect(parseOverage(undefined)).toBeUndefined();
    expect(parseOverage("25%")).toEqual({ percent: 25 });
    expect(parseOverage(" 12.5 % ")).toEqual({ percent: 12.5 });
    expect(parseOverage("$5")).toEqual({ usd: 5 });
    expect(parseOverage("$2.50")).toEqual({ usd: 2.5 });
  });

  test("refuses anything else with a line that names the setting", () => {
    for (const bad of ["25", "5$", "-$5", "lots", "", 25]) expect(() => parseOverage(bad)).toThrow(`budget.overage in .foreman/config.json must be a percentage such as "25%" or dollars such as "$5", not ${JSON.stringify(bad)}`);
  });

  test("comes out in dollars against a limit", () => {
    expect(overageUsd(undefined, 20)).toBe(0);
    expect(overageUsd({ percent: 25 }, 20)).toBe(5);
    expect(overageUsd({ usd: 3 }, 20)).toBe(3);
  });

  test("says in dollars how far a task may run past its limit", () => {
    expect(overageLine({ perTask: 5 })).toBeUndefined();
    expect(overageLine({ perTask: 5, overage: "25%" })).toBe("Overage 25%: a task may run $1.25 past its $5.00 limit");
    expect(overageLine({ perTask: 5, overage: "$5" })).toBe("Overage $5: a task may run $5.00 past its $5.00 limit");
    expect(overageLine({ overage: "$5" })).toBe("Overage $5: a task may run $5.00 past its limit");
    expect(overageLine({ overage: "25%" })).toBe("Overage 25%: a task may run 25% past its limit");
  });
});

describe("the settings file's groups", () => {
  test("saving one setting in a group keeps the rest of that group, and undefined drops a key", () => {
    const repo = tempRepo();
    saveConfig(repo, { budget: { perTask: 5, prices: { m: { input: 1, output: 2, cacheRead: 0 } } }, rules: { never: ["a"], always: ["b"] } });
    saveConfig(repo, { budget: { perTask: 8 }, rules: { never: undefined } });
    expect(loadConfig(repo)).toEqual({ budget: { perTask: 8, prices: { m: { input: 1, output: 2, cacheRead: 0 } } }, rules: { always: ["b"] } });
  });

  test("rules hold the never and always lists, the protected paths and the breaking-change definition", () => {
    const config: Config = { rules: { never: ["n", " "], always: ["a"], protect: [" migrations/** "], breaking: { means: "m", surface: ["CLI flags"] } } };
    expect(neverRules(config)).toEqual(["n"]);
    expect(alwaysRules(config)).toEqual(["a"]);
    expect(protectedGlobs(config)).toEqual(["migrations/**"]);
    expect(breakingOf(config)).toEqual({ means: "m", surface: ["CLI flags"] });
  });

  test('decisions.record "ledger" keeps decisions in the ledger and ignores any ADR convention left beside it', () => {
    const adr = defaultConvention("docs/decisions");
    expect(ledgerOnly({})).toBe(false);
    expect(adrConvention({ decisions: { record: "adr", adr } })).toEqual(adr);
    expect(ledgerOnly({ decisions: { record: "ledger", adr } })).toBe(true);
    expect(adrConvention({ decisions: { record: "ledger", adr } })).toBeUndefined();
  });

  test("workers.stallMinutes sets when a quiet worker counts as stalled", () => {
    const repo = tempRepo();
    expect(gatherPane(repo).stallMs).toBe(STALL_MINUTES * 60_000);
    saveConfig(repo, { workers: { stallMinutes: 4 } });
    expect(gatherPane(repo).stallMs).toBe(4 * 60_000);
  });
});

describe("old keys", () => {
  test("each gets one line naming where it moved", () => {
    const old = { orchestratorModel: "opus", workerModel: "sonnet", reviewerModel: "sonnet", maxWorkers: 3, stallMinutes: 10, stackTasks: true, never: [], always: [], protect: [], breaking: {}, prices: {}, test: "bun test", testMinutes: 15, prScreenshots: "branch", agent: "claude", budget: {} } as unknown as Config;
    expect(movedKeyLines(old).map((l) => l.replace(/^.*still has "(\w+)".*Move it to /, "$1 -> "))).toEqual([
      "orchestratorModel -> models.orchestrator",
      "workerModel -> models.worker",
      "reviewerModel -> models.reviewer",
      "maxWorkers -> workers.max",
      "stallMinutes -> workers.stallMinutes",
      "stackTasks -> workers.stack",
      "never -> rules.never",
      "always -> rules.always",
      "protect -> rules.protect",
      "breaking -> rules.breaking",
      "prices -> budget.prices",
      "test -> tests.command",
      "testMinutes -> tests.minutes",
      "prScreenshots -> screenshots.inPRs",
    ]);
    expect(movedKeyLines(old)[0]).toBe('.foreman/config.json still has "orchestratorModel", which Foreman no longer reads. Move it to models.orchestrator');
  });

  test('"adr" and "automerge" name the setting that replaces them', () => {
    const lines = (config: object) => movedKeyLines(config as Config);
    expect(lines({ adr: false })).toEqual(['.foreman/config.json still has "adr", which Foreman no longer reads. Move it to decisions.record, set to "ledger"']);
    expect(lines({ adr: { dir: "docs/adr" } })[0]).toEndWith('Move it to decisions.adr, with decisions.record set to "adr"');
    expect(lines({ automerge: { allowNoChecks: true } })[0]).toEndWith("Move it to checkIns.allowNoChecks");
    expect(lines({ automerge: { maxRisk: "low" } })[0]).toEndWith("Move it to checkIns.merging, where 2 merges low-risk PRs, 1 up to medium and 0 up to high");
  });

  test("the new shape gets no lines", () => {
    expect(movedKeyLines({ models: { worker: "sonnet" }, workers: { max: 2 }, rules: { never: [] }, tests: { command: "x" }, decisions: { record: "ledger" } })).toEqual([]);
  });
});
