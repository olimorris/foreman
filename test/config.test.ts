import { describe, expect, test } from "bun:test";
import { checkInLines, checkIns, levelMeaning, type Config, type Level } from "../src/config.ts";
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
      "Decisions 1: the orchestrator asks only when a call would reverse an accepted decision or touch a protected path",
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
