import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempRepo } from "../../test/helpers.ts";
import { baselineFailures, testFiles } from "../baseline.ts";
import { saveConfig } from "../config.ts";
import { must } from "../exec.ts";
import { mergingWarnings, requiredChecks } from "./required.ts";

const rule = (...contexts: string[]) => ({ type: "required_status_checks", parameters: { required_status_checks: contexts.map((context) => ({ context })) } });
const branch = (...contexts: string[]) => ({ protected: true, protection: { enabled: true, required_status_checks: { checks: contexts.map((context) => ({ context })) } } });
const unprotected = { protected: false, protection: { enabled: false, required_status_checks: { checks: [] } } };
const read = (rules: unknown, b: unknown, asked: string[] = []) => requiredChecks("/repo", "release/1", (path) => (asked.push(path), path.includes("/rules/") ? rules : b));

test("required checks come from rulesets and branch protection together", () => {
  const asked: string[] = [];
  expect(read([{ type: "deletion" }, rule("test", "lint")], branch("lint", "e2e"), asked)).toEqual(["test", "lint", "e2e"]);
  expect(asked).toEqual(["repos/{owner}/{repo}/rules/branches/release%2F1?per_page=100", "repos/{owner}/{repo}/branches/release%2F1"]);
  expect(read([], branch("test"))).toEqual(["test"]);
  expect(read([rule("test")], unprotected)).toEqual(["test"]);
  expect(read([{ type: "deletion" }], unprotected)).toEqual([]);
});

test("an answer that can't be read is never taken for no required checks, or for all of them", () => {
  expect(read(undefined, branch("test"))).toBeUndefined();
  expect(read([rule("test")], undefined)).toBeUndefined();
  expect(read({ message: "Upgrade to GitHub Pro" }, branch("test"))).toBeUndefined();
  expect(read([{ type: "required_status_checks" }], branch("test"))).toBeUndefined();
  expect(read([rule("test")], { protected: true, protection: { enabled: true } })).toBeUndefined();
  expect(read([rule("test")], {})).toBeUndefined();
  expect(read(Array(100).fill({ type: "deletion" }), unprotected)).toBeUndefined();
});

test("the warning names the branch and what to do, and only when Foreman may merge", () => {
  const repo = tempRepo();
  expect(mergingWarnings(repo, () => [])).toEqual([]);
  saveConfig(repo, { autonomy: { merging: { maxRisk: "low" } } });
  expect(mergingWarnings(repo, () => ["test"])).toEqual([]);
  expect(mergingWarnings(repo, () => [])[0]).toStartWith('main has no required checks on GitHub, so Foreman merges nothing, though autonomy.merging.maxRisk is "low". Every PR waits for you.');
  expect(mergingWarnings(repo, () => undefined)[0]).toStartWith("Foreman couldn't read the required checks on main from GitHub, so it merges nothing until it can");
});

test("a failing test's file comes from its name, or from the code that defines it", () => {
  const repo = tempRepo();
  const files = { "test/tags.test.ts": 'test("adds a tag", () => {});', "tests/test_a.py": "def test_x(): pass", "pkg/a_test.go": "func TestAdd(t *testing.T) {}", "NotesTests.swift": "func testSaves() {}" };
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(join(repo.root, file, ".."), { recursive: true });
    writeFileSync(join(repo.root, file), text);
  }
  must(["git", "-C", repo.root, "add", "."]);
  const at = (name: string) => testFiles(repo.root, [name]);
  expect(at("tags > adds a tag")).toEqual(["test/tags.test.ts"]);
  expect(at("test/tags.test.ts > tags > made up at runtime")).toBeUndefined();
  expect(at("tests/test_a.py::test_x[1-a]")).toEqual(["tests/test_a.py"]);
  expect(at("TestAdd/two_tags")).toEqual(["pkg/a_test.go"]);
  expect(at("NotesTests.testSaves")).toEqual(["NotesTests.swift"]);
  expect(testFiles(repo.root, ["tags > adds a tag", "made up at runtime"])).toBeUndefined();
});

test("a describe named after a file or a folder never hides the failing test's own file", () => {
  const repo = tempRepo();
  mkdirSync(join(repo.root, "bin"));
  mkdirSync(join(repo.root, "test"));
  writeFileSync(join(repo.root, "bin", "foreman"), "#!/bin/sh\n");
  writeFileSync(join(repo.root, "test", "cli.test.ts"), 'describe("bin/foreman", () => test("hands off", () => {}));');
  writeFileSync(join(repo.root, "test", "docs.test.ts"), 'describe("bin", () => test("links resolve", () => {}));');
  must(["git", "-C", repo.root, "add", "."]);
  expect(testFiles(repo.root, ["bin/foreman > hands off"])!.sort()).toEqual(["test/cli.test.ts"]);
  expect(testFiles(repo.root, ["bin > links resolve"])).toEqual(["test/docs.test.ts"]);
  // A longer name, or a mention in prose, doesn't say which file the test is in.
  writeFileSync(join(repo.root, "NOTES.md"), "`made up at runtime` fails");
  writeFileSync(join(repo.root, "test", "other.test.ts"), 'test("not made up at runtime", () => {});');
  must(["git", "-C", repo.root, "add", "."]);
  expect(testFiles(repo.root, ["bin/foreman > made up at runtime"])).toBeUndefined();
  expect(testFiles(repo.root, ["bin > made up at runtime"])).toBeUndefined();
});

test("a baseline says where it fails, and anything it can't say holds", () => {
  const repo = tempRepo();
  const file = join(repo.foreman, "baseline", "result.json");
  mkdirSync(join(file, ".."), { recursive: true });
  const runs = (...list: object[]) => (writeFileSync(file, JSON.stringify({ base: "main", runs: list })), baselineFailures(repo, "main"));
  expect(baselineFailures(repo, "main")).toBeUndefined();
  expect(runs({ code: 0 }, { code: 0 })).toEqual({ files: [], unlocated: false });
  expect(runs({ code: 0 }, { code: 1, failures: ["a"], files: ["a.ts"] })).toEqual({ files: ["a.ts"], unlocated: false });
  expect(runs({ code: 1, failures: ["a"] })).toEqual({ files: [], unlocated: true });
  expect(runs({ code: null, timedOut: true })).toEqual({ files: [], unlocated: true });
  expect(runs({ code: null, signal: "SIGSEGV" })).toEqual({ files: [], unlocated: true });
  expect(runs()).toBeUndefined();
  expect(baselineFailures(repo, "dev")).toBeUndefined();
  writeFileSync(file, "{");
  expect(baselineFailures(repo, "main")).toBeUndefined();
});
