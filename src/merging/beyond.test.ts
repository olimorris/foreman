import { describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeTerminal, tempRepo, writeRound } from "../../test/helpers.ts";
import { saveConfig } from "../config.ts";
import { accept, reject } from "../decisions.ts";
import { must } from "../exec.ts";
import { decisionsDir, propose } from "../ledger.ts";
import type { Repo } from "../paths.ts";
import { ask, recordCall } from "../questions.ts";
import { withTasks, type Task } from "../state.ts";
import { gather, renderSummary } from "../summary.ts";
import { outsideBrief, raisedOn, type BeyondInput } from "./beyond.ts";
import { mergeGate, reasonText } from "./gate.ts";

const change = (file: string) => ({ file, lines: 1, deleted: false });
const why = (extra: Partial<BeyondInput> = {}) => {
  const beyond = { raised: { calls: [], proposals: [] }, owns: ["src/", "docs/a.md"], changes: () => [change("src/deep/a.ts"), change("docs/a.md")], holdCalls: true, ...extra };
  const gate = mergeGate({ required: ["test"], checks: [{ name: "test", state: "pass" }], baseline: { files: [], unlocated: false }, changed: () => [], beyond });
  return gate.verdict === "allow" ? "allow" : gate.reasons.map(reasonText);
};

describe("the merge gate on a PR that went beyond its brief", () => {
  test("a PR with no calls or proposals that stays in its owned paths is allowed", () => {
    expect(why()).toBe("allow");
  });

  test("without holdCalls, calls and proposals don't hold, and unreadable ones don't either", () => {
    expect(why({ holdCalls: false, raised: { calls: ["Q1, Lowercase"], proposals: ["D4, Tags (accepted by Foreman)"] } })).toBe("allow");
    expect(why({ holdCalls: undefined, raised: undefined })).toBe("allow");
    expect(why({ holdCalls: false, changes: () => [change("README.md")] })).toEqual(["it changes README.md outside its owned paths"]);
  });

  test("a call Foreman made holds", () => {
    expect(why({ raised: { calls: ["Q1, Tags are lowercase"], proposals: [] } })).toEqual(["Foreman made a call on it without you: Q1, Tags are lowercase"]);
    expect(why({ raised: { calls: ["Q1, Lowercase", "Q2, Blue"], proposals: [] } })).toEqual(["Foreman made calls on it without you: Q1, Lowercase; Q2, Blue"]);
  });

  test("a decision the worker proposed holds", () => {
    expect(why({ raised: { calls: [], proposals: ["D1, Tags (proposed)", "D2, Blue (rejected by Foreman)"] } })).toEqual(["its worker proposed decisions: D1, Tags (proposed); D2, Blue (rejected by Foreman)"]);
  });

  test("a changed file outside the owned paths holds, and a task that owns nothing holds on any file", () => {
    expect(why({ changes: () => [change("src/a.ts"), change("docs/b.md"), change("srcs/a.ts")] })).toEqual(["it changes docs/b.md and srcs/a.ts outside its owned paths"]);
    expect(why({ owns: [], changes: () => [change("src/a.ts")] })).toEqual(["it changes src/a.ts outside its owned paths"]);
  });

  test("calls or changed files that can't be read hold", () => {
    expect(why({ raised: undefined })).toEqual(["Foreman's calls and the worker's proposals on it couldn't be read"]);
    expect(why({ changes: () => undefined })).toEqual(["its changed files couldn't be listed to check them against its owned paths"]);
  });

  test("every reason is named", () => {
    expect(why({ raised: { calls: ["Q1, a"], proposals: ["D1, b (proposed)"] }, changes: () => [change("x")] })).toHaveLength(3);
  });
});

const task = (id: string, owns: string[]): Task => ({ id, owns, status: "pr-open", pr: 41, branch: `foreman/${id}`, base: "main", worktree: "/w", socket: "/nonexistent.sock", tab: { session: "s", window: "w", pane: "p" }, createdAt: "" });
const raise = (repo: Repo, title: string, by: string) => propose(repo, { title, body: "Why.", paths: [], supersedes: [], by });

test("a task's calls and proposals come from the records Foreman already keeps, and say who settled each", () => {
  const repo = tempRepo();
  const term = fakeTerminal();
  recordCall(repo, "T1", "Lowercase them.");
  recordCall(repo, "T2", "Skip the flaky test");
  for (const title of ["Open", "Accepted", "Rejected", "Asked"]) raise(repo, title, "T1");
  raise(repo, "From planning", "orchestrator");
  raise(repo, "Other task", "T2");
  accept(repo, "D2", {}, term);
  reject(repo, "D3", "not needed", term);
  ask(repo, { question: "Allow it?", decision: "D4" });
  reject(repo, "D4", "the user said no", term);
  expect(raisedOn(repo, "T1")).toEqual({ calls: ["Q1, Lowercase them"], proposals: ["D1, Open (proposed)", "D2, Accepted (accepted by Foreman)", "D3, Rejected (rejected by Foreman)", "D4, Asked (rejected)"] });
  expect(raisedOn(repo, "T3")).toEqual({ calls: [], proposals: [] });
});

test("a ledger that can't be read counts as unreadable", () => {
  const repo = tempRepo();
  mkdirSync(decisionsDir(repo), { recursive: true });
  writeFileSync(join(decisionsDir(repo), "ledger.json"), "{");
  expect(raisedOn(repo, "T1")).toBeUndefined();
});

test("a damaged line in the calls file counts as unreadable and holds, even when the line was the task's call", () => {
  const repo = tempRepo();
  const path = join(repo.foreman, "questions.jsonl");
  recordCall(repo, "T1", "Lowercase them");
  const whole = readFileSync(path, "utf8");
  for (const damaged of [whole.slice(0, 40), `${whole.slice(0, 40)}\n${whole}`, `${whole}null\n`, `${whole}{}\n`]) {
    writeFileSync(path, damaged);
    expect(raisedOn(repo, "T1")).toBeUndefined();
    expect(why({ raised: raisedOn(repo, "T1") })).toEqual(["Foreman's calls and the worker's proposals on it couldn't be read"]);
  }
  writeFileSync(path, whole);
  expect(raisedOn(repo, "T1")?.calls).toEqual(["Q1, Lowercase them"]);
});

function branch(repo: Repo, id: string, edit: () => void) {
  const git = (...args: string[]) => must(["git", "-C", repo.root, ...args]);
  git("checkout", "-qb", `foreman/${id}`), edit(), git("add", "README.md", "src"), git("commit", "-qm", "change"), git("checkout", "-q", "main");
}

const add = (repo: Repo, file: string) => {
  mkdirSync(join(repo.root, "src"), { recursive: true });
  writeFileSync(join(repo.root, file), "a\n");
};

test("the files outside the brief include one moved out of someone else's path, count paths added later, and are unknown without a branch", () => {
  const repo = tempRepo();
  branch(repo, "T1", () => {
    add(repo, "src/é.ts");
    renameSync(join(repo.root, "README.md"), join(repo.root, "src/README.md"));
  });
  expect(outsideBrief(repo, task("T1", ["src/"]))).toEqual(["README.md"]);
  expect(outsideBrief(repo, task("T1", ["src/", "README.md"]))).toEqual([]);
  expect(outsideBrief(repo, task("T9", ["src/"]))).toBeUndefined();
});

test("each reason a PR went beyond its brief shows in the summary", () => {
  const repo = tempRepo();
  branch(repo, "T1", () => {
    add(repo, "src/a.ts");
    appendFileSync(join(repo.root, "README.md"), "more\n");
  });
  const held = () => renderSummary(gather(repo, undefined));
  withTasks(repo, (ts) => ts.push({ ...task("T1", ["src/"]), reviews: 1 }));
  writeRound(repo, "T1", 1, { verdict: { verdict: "approve", summary: "", issues: [], risk: "low", risk_note: "", decisions_touched: [] } });
  expect(held()).toContain("   - Outside its owned paths: README.md");

  mkdirSync(join(repo.foreman, "baseline"), { recursive: true });
  writeFileSync(join(repo.foreman, "baseline", "result.json"), JSON.stringify({ base: "main", runs: [{ code: 0 }] }));
  const sha = must(["git", "-C", repo.root, "rev-parse", "foreman/T1"]).trim();
  writeFileSync(join(repo.foreman, "watch.cursor"), JSON.stringify({ events: {}, prs: { "41": { state: "OPEN", comments: 0, base: "main", head: "foreman/T1", sha, checks: [{ name: "test", state: "pass" }], required: ["test"] } } }));
  saveConfig(repo, { autonomy: { merging: { maxRisk: "high", holdCalls: true } } });
  recordCall(repo, "T1", "Lowercase them");
  raise(repo, "Tags are lowercase", "T1");
  reject(repo, "D1", "search keeps case.", fakeTerminal());
  const md = held();
  expect(md).toContain("1 held, so Foreman won't merge it.");
  expect(md).toContain("   - Held: Foreman made a call on it without you: Q1, Lowercase them\n   - Held: its worker proposed a decision: D1, Tags are lowercase (rejected by Foreman)\n   - Held: it changes README.md outside its owned paths\n");
  expect(md).not.toContain("- Outside its owned paths");
  expect(md).toContain("- T1: Foreman rejected D1, Tags are lowercase: search keeps case. To change it, comment on T1's PR.");
});
