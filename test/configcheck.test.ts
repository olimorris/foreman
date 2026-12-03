import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import type { Config } from "../src/config.ts";
import { checkConfig, configProblems, jsonErrorAt } from "../src/configcheck.ts";
import { configChecks } from "../src/doctor.ts";
import { tempRepo } from "./helpers.ts";

// Required<Config> makes a new top-level setting show up here, so the check has to learn it too.
const everySetting: Required<Config> = {
  agent: "claude",
  context: "Ship by Friday",
  statusPane: true,
  models: { orchestrator: "opus", worker: "sonnet", reviewer: "opus" },
  workers: { max: 3, stallMinutes: 12.5, stack: false },
  rules: { never: ["Merge a release PR"], always: [], protect: ["src/**"], breaking: { means: "a flag stops working", surface: ["CLI"] } },
  autonomy: { merging: { maxRisk: "high", withoutChecks: true, maxLines: 400, maxFiles: 15, maxRounds: 2, requireTests: true, categories: ["docs"], perRun: 3, cooldownMinutes: 15 }, decisions: "all" },
  budget: { perTask: 5, plan: 50, tasks: { "my-task": 2.5 }, overage: "$5", prices: { "claude-opus": { input: 15, output: 75, cacheRead: 0 } } },
  tests: { command: "bun test", minutes: 10 },
  decisions: {
    record: "adr",
    adr: { dir: "docs/decisions", pad: 0, separator: "-", title: "# {N}: {title}", status: { kind: "line", label: "Status:", accepted: "Accepted" }, supersededLine: "Superseded by {n}.", readme: "docs/decisions/README.md", template: "t.md", supersededDir: "old" },
  },
  screenshots: { adapter: "macos", build: "make", app: "App.app", settleSeconds: 2, env: { A: "1" }, inPRs: "local" },
  telegram: { when: "always" },
};

describe("checking .foreman/config.json", () => {
  test("an empty object and a config with every setting pass", () => {
    expect(configProblems("{}")).toEqual([]);
    expect(checkConfig(everySetting)).toEqual([]);
    expect(checkConfig({ screenshots: { adapter: "web", start: "bun dev", url: "http://localhost:3000", readySeconds: 5, inPRs: "branch" } })).toEqual([]);
    expect(checkConfig({ decisions: { record: "ledger", adr: { status: { kind: "none" } } } })).toEqual([]);
  });

  test("broken JSON names where it breaks", () => {
    expect(configProblems('{\n  "a": 1,\n  "b" 2\n}')).toEqual([".foreman/config.json isn't valid JSON at line 3, column 7: Expected ':' before value in object property definition"]);
    expect(configProblems('{"a": 1,}')[0]).toStartWith(".foreman/config.json isn't valid JSON at line 1, column 9: ");
    expect(configProblems("")[0]).toStartWith(".foreman/config.json isn't valid JSON at line 1, column 1: ");
    expect(configProblems("[]")).toEqual(['.foreman/config.json is [], but it must be an object of settings, like { "workers": { "max": 2 } }']);
  });

  test("finds where JSON breaks, and nothing in valid JSON", () => {
    expect(jsonErrorAt('{"a": [1, -2.5e3, true, null, "x\\"\\u00e9"], "b": {}}')).toBeUndefined();
    expect(jsonErrorAt('{"a": tru}')).toBe(6);
    expect(jsonErrorAt('{"a": 1} x')).toBe(9);
    expect(jsonErrorAt('{"a": "unclosed')).toBe(15);
    expect(jsonErrorAt("[1,]")).toBe(3);
  });

  test("an unknown key suggests the closest one at its level", () => {
    expect(checkConfig({ autonomi: {} })).toEqual(["autonomi isn't a setting Foreman reads. Did you mean autonomy?"]);
    expect(checkConfig({ chekIns: {} })).toEqual(["chekIns isn't a setting Foreman reads. Did you mean autonomy?"]);
    expect(checkConfig({ checkins: {} })).toEqual(["checkins isn't a setting Foreman reads. Did you mean autonomy?"]);
    expect(checkConfig({ autonomy: { merging: { maxrisk: "low" } } })).toEqual(["autonomy.merging.maxrisk isn't a setting Foreman reads. Did you mean autonomy.merging.maxRisk?"]);
    expect(checkConfig({ budget: { pertask: 5 } })).toEqual(["budget.pertask isn't a setting Foreman reads. Did you mean budget.perTask?"]);
    expect(checkConfig({ telegram: { xyz: 1 } })).toEqual(["telegram.xyz isn't a setting Foreman reads. Foreman reads telegram.when"]);
  });

  test("a wrong value names the key, the value and what's allowed", () => {
    expect(checkConfig({ autonomy: { merging: { maxRisk: "lo" } } })).toEqual(['autonomy.merging.maxRisk is "lo", but it must be "none", "low", "medium" or "high"']);
    expect(checkConfig({ autonomy: { merging: { maxRisk: 2, withoutChecks: "yes" }, decisions: 1 } })).toEqual([
      'autonomy.merging.maxRisk is 2, but it must be "none", "low", "medium" or "high"',
      'autonomy.merging.withoutChecks is "yes", but it must be true or false',
      'autonomy.decisions is 1, but it must be "none", "breaking", "visible" or "all"',
    ]);
    expect(checkConfig({ autonomy: { merging: { maxLines: 0, maxFiles: "15", maxRounds: 1.5, requireTests: "yes", categories: "docs" } } })).toEqual([
      "autonomy.merging.maxLines is 0, but it must be a whole number above 0",
      'autonomy.merging.maxFiles is "15", but it must be a whole number above 0',
      "autonomy.merging.maxRounds is 1.5, but it must be a whole number above 0",
      'autonomy.merging.requireTests is "yes", but it must be true or false',
      'autonomy.merging.categories is "docs", but it must be a list of strings, like ["first", "second"]',
    ]);
    expect(checkConfig({ autonomy: { merging: { perRun: 0, cooldownMinutes: -1 } } })).toEqual([
      "autonomy.merging.perRun is 0, but it must be a whole number above 0",
      "autonomy.merging.cooldownMinutes is -1, but it must be a number, 0 or more",
    ]);
    expect(checkConfig({ budget: { overage: "lots" } })).toEqual(['budget.overage is "lots", but it must be a percentage like "25%" or dollars like "$5"']);
    expect(checkConfig({ workers: { max: "two" } })).toEqual(['workers.max is "two", but it must be a whole number above 0']);
    expect(checkConfig({ workers: { max: 1.5, stallMinutes: 0 } })).toEqual(["workers.max is 1.5, but it must be a whole number above 0", "workers.stallMinutes is 0, but it must be a number above 0"]);
    expect(checkConfig({ budget: { perTask: -1, tasks: { a: "2" }, prices: { m: { input: -1 } } } })).toEqual([
      "budget.perTask is -1, but it must be a number above 0",
      'budget.tasks.a is "2", but it must be a number above 0',
      "budget.prices.m.input is -1, but it must be a number, 0 or more",
    ]);
    expect(checkConfig({ rules: { never: "x", breaking: { surface: [1] } } })).toEqual(['rules.never is "x", but it must be a list of strings, like ["first", "second"]', 'rules.breaking.surface is [1], but it must be a list of strings, like ["first", "second"]']);
    expect(checkConfig({ statusPane: "yes", agent: 1 })).toEqual(['statusPane is "yes", but it must be true or false', "agent is 1, but it must be a string"]);
    expect(checkConfig({ decisions: { record: "adrs" } })).toEqual(['decisions.record is "adrs", but it must be "adr" or "ledger"']);
    expect(checkConfig({ models: "opus" })).toEqual(['models is "opus", but it must be an object of settings']);
  });

  test("screenshots and ADR status are checked against their adapter and kind", () => {
    expect(checkConfig({ screenshots: { inPRs: "remote", adapter: "web", start: "x", url: "y" } })).toEqual(['screenshots.inPRs is "remote", but it must be "branch" or "local"']);
    expect(checkConfig({ screenshots: { adapter: "macos", build: "b", app: "a", readySeconds: 3 } })).toEqual([
      'screenshots.readySeconds isn\'t a setting Foreman reads when screenshots.adapter is "macos". Foreman reads screenshots.adapter, screenshots.prepare, screenshots.build, screenshots.app, screenshots.settleSeconds, screenshots.env or screenshots.inPRs',
    ]);
    expect(checkConfig({ screenshots: { start: "x" } })).toEqual(['screenshots.adapter is missing, but it must be "web" or "macos"']);
    expect(checkConfig({ decisions: { adr: { status: { kind: "box" } } } })).toEqual(['decisions.adr.status.kind is "box", but it must be "none", "line", "section" or "frontmatter"']);
  });

  test("old top-level keys are left to their moved-key line", () => {
    expect(checkConfig({ maxWorkers: 2, adr: false, automerge: {}, prScreenshots: "local", checkIns: { merging: 2 } })).toEqual([]);
  });
});

describe("foreman doctor's config lines", () => {
  const linesFor = (text?: string) => {
    const repo = tempRepo();
    if (text !== undefined) {
      mkdirSync(repo.foreman, { recursive: true });
      writeFileSync(join(repo.foreman, "config.json"), text);
    }
    return configChecks(repo);
  };

  test("a missing file and a good one both pass", () => {
    expect(linesFor()).toEqual([{ name: "config", ok: true, detail: "no .foreman/config.json, so Foreman uses its defaults" }]);
    expect(linesFor("{}")).toEqual([{ name: "config", ok: true, detail: ".foreman/config.json has only settings Foreman reads, each with an allowed value" }]);
    expect(linesFor(JSON.stringify(everySetting))).toEqual([{ name: "config", ok: true, detail: ".foreman/config.json has only settings Foreman reads, each with an allowed value" }]);
  });

  test("each problem fails on its own line", () => {
    expect(linesFor('{"autonomy": {"decisions": "some"}, "workers": {"max": "two"}}')).toEqual([
      { name: "config", ok: false, detail: 'autonomy.decisions is "some", but it must be "none", "breaking", "visible" or "all"' },
      { name: "config", ok: false, detail: 'workers.max is "two", but it must be a whole number above 0' },
    ]);
    expect(linesFor("{")).toHaveLength(1);
  });

  test("an old key gets only its moved-key line", () => {
    expect(linesFor('{"maxWorkers": 2}')).toEqual([{ name: "config", ok: false, detail: '.foreman/config.json still has "maxWorkers", which Foreman no longer reads. Move it to workers.max' }]);
    expect(linesFor('{"checkIns": {"merging": 2, "decisions": 0, "allowNoChecks": true}}').map((l) => l.detail)).toEqual([
      '.foreman/config.json still has "checkIns.merging", which Foreman no longer reads. Move it to autonomy.merging.maxRisk, set to "low"',
      '.foreman/config.json still has "checkIns.decisions", which Foreman no longer reads. Move it to autonomy.decisions, set to "none"',
      '.foreman/config.json still has "checkIns.allowNoChecks", which Foreman no longer reads. Remove allowNoChecks. A PR without passing required checks always waits for you',
    ]);
  });
});
