import { describe, expect, test } from "bun:test";
import { defaultConvention } from "../src/adr.ts";
import { adrConvention, paceOf, alwaysRules, ASK_ABOUT, autonomy, breakingOf, decisionsMeaning, ledgerOnly, loadConfig, MAX_RISKS, mergeLimits, mergingMeaning, movedKeyLines, withoutChecksLines, neverRules, protectedGlobs, saveConfig, type Config } from "../src/config.ts";
import { gatherPane } from "../src/pane.ts";
import { STALL_MINUTES } from "../src/watch.ts";
import { tempRepo } from "./helpers.ts";
import { overageLine, overageUsd, parseOverage } from "../src/cost.ts";

describe("autonomy", () => {
  test('defaults to maxRisk "none" and decisions "breaking"', () => {
    expect(autonomy({})).toEqual({ maxRisk: "none", decisions: "breaking" });
    expect(autonomy({ autonomy: { decisions: "none" } })).toEqual({ maxRisk: "none", decisions: "none" });
    expect(autonomy({ autonomy: { merging: { maxRisk: "medium" } } })).toEqual({ maxRisk: "medium", decisions: "breaking" });
  });

  test("every word has its meaning", () => {
    for (const risk of MAX_RISKS) expect(mergingMeaning(risk).length).toBeGreaterThan(10);
    for (const ask of ASK_ABOUT) expect(decisionsMeaning(ask).length).toBeGreaterThan(10);
    expect(mergingMeaning("none")).toBe("you merge every PR");
    expect(mergingMeaning("low")).toBe("Foreman merges low-risk PRs");
    expect(decisionsMeaning("none")).toBe("the orchestrator never asks, and lists its calls in the PR");
  });

  test("refuses a bad value with a line that names the setting and the words it takes", () => {
    const bad = (autonomy: unknown) => ({ autonomy }) as Config;
    expect(() => autonomy(bad({ merging: { maxRisk: "lo" } }))).toThrow('autonomy.merging.maxRisk in .foreman/config.json must be "none", "low", "medium" or "high", not "lo"');
    expect(() => autonomy(bad({ decisions: 2 }))).toThrow('autonomy.decisions in .foreman/config.json must be "none", "breaking", "visible" or "all", not 2');
    expect(() => autonomy(bad([]))).toThrow("autonomy in .foreman/config.json must be an object");
    expect(() => autonomy(bad({ merging: "low" }))).toThrow("autonomy.merging in .foreman/config.json must be an object");
  });
});

describe("the merge limits", () => {
  const read = (merging: unknown) => mergeLimits({ autonomy: { merging } } as Config);

  test("are undefined when none is set, and read when they are", () => {
    for (const merging of [undefined, {}, { maxRisk: "low", withoutChecks: true }, { requireTests: false }]) expect(read(merging)).toBeUndefined();
    expect(read({ maxRisk: "low", maxLines: 1, maxFiles: 2, maxRounds: 3, requireTests: true, categories: [" Docs ", ""] })).toEqual({ maxLines: 1, maxFiles: 2, maxRounds: 3, requireTests: true, categories: ["docs"] });
    expect(read({ categories: [] })).toEqual({ categories: [] });
  });

  test("refuse a bad value with a line that names the setting", () => {
    for (const key of ["maxLines", "maxFiles", "maxRounds"]) for (const bad of [0, -1, 1.5, "4", null]) expect(() => read({ [key]: bad })).toThrow(`autonomy.merging.${key} in .foreman/config.json must be a whole number above 0, not ${JSON.stringify(bad)}`);
    expect(() => read({ requireTests: "yes" })).toThrow("autonomy.merging.requireTests in .foreman/config.json must be true or false");
    for (const bad of ["docs", [1], null]) expect(() => read({ categories: bad })).toThrow("autonomy.merging.categories in .foreman/config.json must be a list of strings");
  });
});

describe("the merge pace", () => {
  const pace = (merging: unknown) => paceOf({ autonomy: { merging } } as Config);
  const read = (merging: unknown) => mergeLimits({ autonomy: { merging } } as Config);

  test("defaults to 3 merges a run with no cooldown", () => {
    for (const merging of [undefined, {}, { maxRisk: "low" }]) expect(pace(merging)).toEqual({ perRun: 3, cooldownMinutes: 0 });
    expect(pace({ perRun: 5, cooldownMinutes: 7.5 })).toEqual({ perRun: 5, cooldownMinutes: 7.5 });
  });

  test("refuse a bad value with a line that names the setting, and so does mergeLimits", () => {
    for (const bad of [0, -1, 1.5, "3", null]) {
      expect(() => pace({ perRun: bad })).toThrow(`autonomy.merging.perRun in .foreman/config.json must be a whole number above 0, not ${JSON.stringify(bad)}`);
      expect(() => read({ perRun: bad })).toThrow("autonomy.merging.perRun");
    }
    for (const bad of [-1, "10", null]) {
      expect(() => pace({ cooldownMinutes: bad })).toThrow(`autonomy.merging.cooldownMinutes in .foreman/config.json must be a number, 0 or more, not ${JSON.stringify(bad)}`);
      expect(() => read({ cooldownMinutes: bad })).toThrow("autonomy.merging.cooldownMinutes");
    }
  });

  test("don't count as merge limits", () => {
    expect(read({ perRun: 2, cooldownMinutes: 5 })).toBeUndefined();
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
    expect(lines({ automerge: { allowNoChecks: true } })[0]).toEndWith("which Foreman no longer reads. Remove allowNoChecks. A PR without passing required checks always waits for you");
    expect(lines({ automerge: { maxRisk: "low" } })[0]).toEndWith('Move it to autonomy.merging.maxRisk, set to "low"');
  });

  test("each checkIns key names its place under autonomy and the word for its old number", () => {
    const lines = (checkIns: unknown) => movedKeyLines({ checkIns } as Config).map((l) => l.replace(/^.*"(checkIns[^"]*)".*Move it to /, "$1 -> "));
    expect([0, 1, 2, 3].flatMap((merging) => lines({ merging }))).toEqual([
      'checkIns.merging -> autonomy.merging.maxRisk, set to "high"',
      'checkIns.merging -> autonomy.merging.maxRisk, set to "medium"',
      'checkIns.merging -> autonomy.merging.maxRisk, set to "low"',
      'checkIns.merging -> autonomy.merging.maxRisk, set to "none"',
    ]);
    expect([0, 1, 2, 3].flatMap((decisions) => lines({ decisions }))).toEqual([
      'checkIns.decisions -> autonomy.decisions, set to "none"',
      'checkIns.decisions -> autonomy.decisions, set to "breaking"',
      'checkIns.decisions -> autonomy.decisions, set to "visible"',
      'checkIns.decisions -> autonomy.decisions, set to "all"',
    ]);
    expect(lines({ allowNoChecks: false, merging: 9 })).toEqual([
      '.foreman/config.json still has "checkIns.allowNoChecks", which Foreman no longer reads. Remove allowNoChecks. A PR without passing required checks always waits for you',
      'checkIns.merging -> autonomy.merging.maxRisk, set to "none", "low", "medium" or "high"',
    ]);
    expect(lines({})).toEqual(["checkIns -> autonomy"]);
    expect(movedKeyLines({ checkIns: { decisions: 1 } } as Config)).toEqual(['.foreman/config.json still has "checkIns.decisions", which Foreman no longer reads. Move it to autonomy.decisions, set to "breaking"']);
  });

  test("withoutChecks set to true gets a line saying it has no effect, and the old default stays quiet", () => {
    expect(withoutChecksLines({ autonomy: { merging: { maxRisk: "low", withoutChecks: true } } })).toEqual(["autonomy.merging.withoutChecks in .foreman/config.json no longer has any effect. A PR without passing required checks always waits for you, so you can remove it"]);
    expect(withoutChecksLines({ autonomy: { merging: { withoutChecks: false } } })).toEqual([]);
    expect(withoutChecksLines({ autonomy: "low" } as never)).toEqual([]);
  });

  test("the new shape gets no lines", () => {
    expect(movedKeyLines({ models: { worker: "sonnet" }, workers: { max: 2 }, rules: { never: [] }, tests: { command: "x" }, decisions: { record: "ledger" } })).toEqual([]);
  });
});
