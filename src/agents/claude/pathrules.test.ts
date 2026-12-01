import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathFindings } from "./pathrules.ts";

let root: string;
let home: string;
let saved: string | undefined;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "foreman-rules-root-"));
  home = mkdtempSync(join(tmpdir(), "foreman-rules-home-"));
  saved = process.env.CLAUDE_CONFIG_DIR;
  delete process.env.CLAUDE_CONFIG_DIR;
});
afterEach(() => {
  if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = saved;
});

const settings = (where: "user" | "project" | "local", permissions: object) => {
  const dir = where === "user" ? join(home, ".claude") : join(root, ".claude");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, where === "local" ? "settings.local.json" : "settings.json"), JSON.stringify({ permissions }));
};
const check = (...owned: [string, string[]?][]) => pathFindings({ root, worktree: join(root, ".foreman/worktrees/T1"), home, owned: owned.map(([path, files = []]) => ({ path, files })) });

describe("which rules count, from each settings file", () => {
  test("an ask rule in the repo's local settings", () => {
    settings("local", { ask: ["Edit(project.yml)"] });
    expect(check(["project.yml"])).toEqual([{ owned: "project.yml", outcome: "ask", rule: "Edit(project.yml)", settings: ".claude/settings.local.json" }]);
  });
  test("an ask rule in the repo's shared settings", () => {
    settings("project", { ask: ["Edit(Package.swift)"] });
    expect(check(["Package.swift"])[0]).toMatchObject({ outcome: "ask", settings: ".claude/settings.json" });
  });
  test("a deny rule in the user's settings", () => {
    settings("user", { deny: ["Edit(.env)"] });
    expect(check([".env"])).toEqual([{ owned: ".env", outcome: "deny", rule: "Edit(.env)", settings: "~/.claude/settings.json" }]);
  });
  test("CLAUDE_CONFIG_DIR moves the user's settings", () => {
    const dir = mkdtempSync(join(tmpdir(), "foreman-rules-cfg-"));
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ permissions: { ask: ["Edit(a.txt)"] } }));
    process.env.CLAUDE_CONFIG_DIR = dir;
    expect(check(["a.txt"])).toHaveLength(1);
  });
  test("a deny rule wins over an ask rule on the same path", () => {
    settings("local", { ask: ["Edit(project.yml)"], deny: ["Edit(project.yml)"] });
    expect(check(["project.yml"]).map((f) => f.outcome)).toEqual(["deny"]);
  });
});

describe("matching", () => {
  test("no rule matches, or no settings exist", () => {
    expect(check(["project.yml"])).toEqual([]);
    settings("local", { ask: ["Edit(project.yml)"], allow: ["Edit(src/**)"] });
    expect(check(["src/app.ts"], ["README.md"])).toEqual([]);
  });
  test("a bare file name matches at any depth", () => {
    settings("local", { ask: ["Edit(project.yml)"] });
    expect(check(["apps/ios/project.yml"])).toHaveLength(1);
  });
  test("a glob rule matches a file by its name", () => {
    settings("local", { ask: ["Edit(*.yml)"] });
    expect(check(["config/ci.yml"])).toHaveLength(1);
    expect(check(["config/ci.json"])).toEqual([]);
  });
  test("a rule with a folder in it anchors at the worker's folder", () => {
    settings("local", { ask: ["Edit(src/gen/**)"] });
    expect(check(["src/gen/a.ts"])).toHaveLength(1);
    expect(check(["lib/src/gen/a.ts"])).toEqual([]);
  });
  test("a leading slash anchors project rules at the worker's folder, and user rules at ~/.claude", () => {
    settings("local", { ask: ["Edit(/docs/**)"] });
    settings("user", { deny: ["Edit(/notes/**)"] });
    expect(check(["docs/a.md"])).toHaveLength(1);
    expect(check(["src/docs/a.md"])).toEqual([]);
    expect(check(["notes/a.md"])).toEqual([]);
  });
  test("// is an absolute path and ~/ is the home folder", () => {
    const worktree = join(root, ".foreman/worktrees/T1");
    settings("local", { ask: [`Edit(/${worktree}/secret.txt)`] });
    expect(check(["secret.txt"]).map((f) => f.outcome)).toEqual(["ask"]);
    expect(check(["other.txt"])).toEqual([]);
    settings("local", { deny: ["Edit(~/.foreman/worktrees/T1/x.txt)"] });
    expect(pathFindings({ root, worktree, home: root, owned: [{ path: "x.txt", files: [] }] }).map((f) => f.outcome)).toEqual(["deny"]);
  });
  test("a folder, or a glob, counts when a file in it matches", () => {
    settings("local", { ask: ["Edit(*.yml)"] });
    expect(check(["config/", ["config/ci.yml", "config/a.ts"]])).toEqual([{ owned: "config/", file: "config/ci.yml", outcome: "ask", rule: "Edit(*.yml)", settings: ".claude/settings.local.json" }]);
    expect(check(["config/**", ["config/a.ts"]])).toEqual([]);
  });
  test("a rule over a whole folder counts for an owned folder that has no files yet", () => {
    settings("local", { ask: ["Edit(src/gen/**)"] });
    expect(check(["src/gen/", []])).toHaveLength(1);
  });
  test("a bare Edit rule asks about everything, and a Write rule with a path matches nothing", () => {
    settings("local", { ask: ["Write(project.yml)"] });
    expect(check(["project.yml"])).toEqual([]);
    settings("local", { ask: ["Edit"] });
    expect(check(["anything.txt"])).toHaveLength(1);
  });
  test("a Read deny rule also refuses edits", () => {
    settings("local", { deny: ["Read(./secrets/**)"] });
    expect(check(["secrets/key.pem"])[0]).toMatchObject({ outcome: "deny" });
  });
  test("a ! rule carves a path out of the rules before it", () => {
    settings("local", { ask: ["Edit(*.yml)", "Edit(!sample.yml)"] });
    expect(check(["sample.yml"])).toEqual([]);
    expect(check(["real.yml"])).toHaveLength(1);
  });
  test("a settings file that isn't JSON is skipped", () => {
    mkdirSync(join(root, ".claude"), { recursive: true });
    writeFileSync(join(root, ".claude", "settings.local.json"), "{ not json");
    expect(check(["project.yml"])).toEqual([]);
  });
});
