import { expect, test } from "bun:test";
import type { Check } from "../automerge.ts";
import { mergeGate, reasonText, type GateInput } from "./gate.ts";

const check = (name: string, state: Check["state"] = "pass"): Check => ({ name, state });
const input = (extra: Partial<GateInput> = {}): GateInput => ({ required: ["test"], checks: [check("test")], baseline: { files: [], unlocated: false }, changed: () => [], ...extra });
const why = (extra: Partial<GateInput>) => {
  const gate = mergeGate(input(extra));
  return gate.verdict === "allow" ? "allow" : gate.reasons.map(reasonText);
};

test("a PR whose required checks all passed on a clean baseline is allowed", () => {
  expect(why({})).toBe("allow");
  expect(why({ checks: [check("test"), check("extra")] })).toBe("allow");
});

test("a base with no required checks holds every PR, even one whose own checks passed", () => {
  expect(why({ required: [], checks: [] })).toEqual(["the base branch has no required checks on GitHub"]);
  expect(why({ required: [] })).toEqual(["the base branch has no required checks on GitHub"]);
});

test("required checks that can't be read hold", () => {
  expect(why({ required: undefined })).toEqual(["couldn't read the base branch's required checks from GitHub"]);
});

test("a required check missing from the PR holds", () => {
  expect(why({ checks: [] })).toEqual(["required check test hasn't run on it"]);
  expect(why({ required: ["test", "lint", "e2e"] })).toEqual(["required checks lint and e2e haven't run on it"]);
});

test("a pending or failed check holds, required or not", () => {
  expect(why({ checks: [check("test", "pending")] })).toEqual(["check test is pending"]);
  expect(why({ checks: [check("test"), check("docs", "pending")] })).toEqual(["check docs is pending"]);
  expect(why({ checks: [check("test", "fail")] })).toEqual(["check test failed"]);
  expect(why({ checks: [check("test"), check("docs", "fail")] })).toEqual(["check docs failed"]);
  expect(why({ checks: [check("test"), check("test", "fail")] })).toEqual(["check test failed"]);
});

test("a baseline that fails in a file the PR changes holds, and one that fails elsewhere doesn't", () => {
  const baseline = { files: ["test/a.test.ts"], unlocated: false };
  expect(why({ baseline, changed: () => ["test/a.test.ts", "src/a.ts"] })).toEqual(["the baseline already fails in test/a.test.ts, which it changes"]);
  expect(why({ baseline, changed: () => ["src/a.ts"] })).toBe("allow");
  expect(why({ baseline, changed: () => undefined })).toEqual(["the baseline fails, and the PR's changed files couldn't be listed"]);
});

test("a baseline that can't be read, or whose failures have no file, holds", () => {
  expect(why({ baseline: undefined })).toEqual(["there's no baseline of its base branch to read, so run baseline"]);
  expect(why({ baseline: { files: [], unlocated: true } })).toEqual(["the baseline fails, and Foreman couldn't tell which files the failing tests are in"]);
});

test("every reason is listed, not only the first", () => {
  expect(why({ checks: [check("a", "pending"), check("b", "fail")], baseline: undefined })).toEqual(["required check test hasn't run on it", "check a is pending", "check b failed", "there's no baseline of its base branch to read, so run baseline"]);
});
