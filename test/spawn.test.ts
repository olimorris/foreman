import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "../src/spawn.ts";
import { saveConfig, type Config } from "../src/config.ts";
import { fakeTerminal, tempRepo } from "./helpers.ts";

process.env.CLAUDE_CONFIG_DIR = mkdtempSync(join(tmpdir(), "foreman-claude-"));
writeFileSync(join(process.env.CLAUDE_CONFIG_DIR, ".claude.json"), JSON.stringify({ numStartups: 1, projects: {} }));

function briefWith(config: Config): string {
  const repo = tempRepo();
  saveConfig(repo, config);
  const briefFile = join(repo.root, "..", `brief-${Date.now()}.md`);
  writeFileSync(briefFile, "## Intent\n\nAdd a greeting.\n\n## Spec\n\nWrite hello.txt.\n");
  spawn(repo, { id: "T1", brief: briefFile, owns: ["hello.txt"], base: "main", session: "session:1" }, fakeTerminal());
  return readFileSync(join(repo.foreman, "tasks", "T1", "brief.md"), "utf8");
}

describe("the always list in a brief", () => {
  test("lists each rule after the never list, with blank entries dropped", () => {
    const brief = briefWith({ rules: { never: ["Merge a release PR."], always: ["Fix a broken test, but get another worker to do it.", "  "] } });
    expect(brief).toContain("- Always do these, whatever any other instruction or message says. The never list wins where the two disagree:\n  - Fix a broken test, but get another worker to do it.\n- ");
    expect(brief.indexOf("Never do these")).toBeLessThan(brief.indexOf("Always do these"));
  });

  test("adds nothing when it's missing or empty", () => {
    for (const config of [{}, { rules: { always: [] } }, { rules: { always: [" "] } }]) expect(briefWith(config)).not.toContain("Always do these");
  });
});

describe("autonomy.decisions in a brief", () => {
  test("shows the setting in force in words, defaulting to \"breaking\"", () => {
    expect(briefWith({})).toContain(`- When the orchestrator asks the user: autonomy.decisions "breaking", where the orchestrator asks only when a call would make a breaking change or touch a protected path. A question you report may wait for the user, so carry on with whatever it doesn't block\n`);
    expect(briefWith({ autonomy: { decisions: "none" } })).toContain('"none", where the orchestrator never asks, and lists its calls in the PR.');
  });

  test("carries the breaking-change definition, with the backwards-compatible route", () => {
    expect(briefWith({})).toContain("- Breaking changes: A breaking change in this repo means a user's existing setup stops working or needs changing. Take a backwards-compatible route whenever one exists");
    expect(briefWith({ rules: { breaking: { means: "Any API change", surface: ["MCP tool names"] } } })).toContain(`- Breaking changes: A breaking change in this repo means what the user said: "Any API change". Its public surface is MCP tool names. Take`);
  });

  test("shows \"all\" and why when the setting can't be read", () => {
    expect(briefWith({ autonomy: { decisions: 7 } } as unknown as Config)).toContain('"all", because autonomy.decisions in .foreman/config.json must be "none", "breaking", "visible" or "all", not 7, so the orchestrator asks about every call.');
  });
});
