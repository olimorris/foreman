import { describe, expect, test } from "bun:test";
import {
  blockLine, eventBlock, loadBlocks, openBlocks, recordBlocks, syncBlocks, unblock,
  type BlockSources, type PermissionBlock,
} from "../src/permissions.ts";
import type { Task } from "../src/state.ts";
import { tempRepo } from "./helpers.ts";

const W2 = { role: "worker" as const, task: "T5", worker: "W2" };
const AT = "2026-11-25T10:00:00.000Z";

const block = (extra: Partial<PermissionBlock> = {}): PermissionBlock => ({
  ...W2, id: "toolu_1", at: AT, kind: "judged", tool: "Bash", action: "run", target: "gh pr merge 41", rule: "Bash(gh pr merge *)", ...extra,
});

test("the line for an auto mode refusal names the session, the command and the rule to add", () => {
  expect(blockLine(block())).toBe("W2 on T5 was blocked from running `gh pr merge 41` by auto mode. To allow it, add `Bash(gh pr merge *)` in /permissions in that worker's tab, or tell me to skip it.");
  expect(blockLine(block({ kind: "prompt" }))).toBe("W2 on T5 is waiting at a permission prompt to run `gh pr merge 41`. Answer it in that worker's tab, or add `Bash(gh pr merge *)` in /permissions there so it stops asking.");
  expect(blockLine(block({ role: "reviewer", worker: undefined, kind: "denied", tool: "Read", action: "read", target: "/etc/hosts", rule: "Read(//etc/**)" })))
    .toBe("T5's reviewer was blocked from reading `/etc/hosts`, since a review can't ask for permission. To allow it, add `Read(//etc/**)` to permissions.allow in ~/.claude/settings.json and run the review again, or tell me to skip it.");
});

describe("recording a block", () => {
  test("once, however many times it's seen, until foreman unblock closes it", () => {
    const repo = tempRepo();
    expect(recordBlocks(repo, [block()])).toHaveLength(1);
    expect(recordBlocks(repo, [block()])).toEqual([]);
    expect(unblock(repo, "T5")).toHaveLength(1);
    expect(openBlocks(repo)).toEqual([]);
    expect(loadBlocks(repo)[0]!.closedAt).toBeDefined();
  });
});

test("syncBlocks records what the sessions' records and the latest review show, and closes blocks that settled", () => {
  const repo = tempRepo();
  const task = (id: string, extra: Partial<Task> = {}): Task => ({ id, status: "running", branch: "", base: "main", worktree: `/w/${id}`, owns: [], socket: "", createdAt: "", ...extra });
  const settledIds = new Set<string>();
  const src: BlockSources = {
    worker: (t) => (t.id === "T5" ? [{ id: "toolu_1", at: AT, kind: "judged", tool: "Bash", target: "gh pr merge 41", action: "run", rule: "Bash(gh pr merge *)", transcript: "/t/T5.jsonl" }] : []),
    reviewer: (t) => (t.id === "T7" ? [{ id: "toolu_7", tool: "Read", target: "/etc/hosts", action: "read", rule: "Read(//etc/**)" }] : []),
    settled: (b) => settledIds.has(b.id),
  };
  recordBlocks(repo, [block({ id: "prompt:T6", task: "T6", worker: "W3", kind: "prompt", target: "gh pr merge 42", transcript: "/t/T6.jsonl" })]);
  const tasks = [task("T5", { worker: "W2" }), task("T6", { worker: "W3" }), task("T7", { status: "done", reviews: 1 })];
  expect(syncBlocks(repo, tasks, src, AT).map((b) => b.id)).toEqual(["prompt:T6", "toolu_1", "toolu_7"]);
  expect(openBlocks(repo).find((b) => b.id === "toolu_7")).toMatchObject({ role: "reviewer", kind: "denied", round: 1 });

  settledIds.add("prompt:T6");
  const next = tasks.map((t) => (t.id === "T7" ? { ...t, status: "pr-open" as const } : t));
  expect(syncBlocks(repo, next, src, AT).map((b) => b.id)).toEqual(["toolu_1"]);
});

test("an event's block is a prompt or a refusal, never the reviewer's prompt or the orchestrator's refusal", () => {
  const call = { tool: "Bash", target: "curl -sI https://example.com", action: "run" as const, rule: "Bash(curl *)", transcript: "/t/d2e7.jsonl" };
  expect(eventBlock({ kind: "permission-asked", cwd: "/w", session: "d2e7", call }, W2, AT)).toMatchObject({ kind: "prompt", id: `prompt:d2e7:${AT}`, transcript: "/t/d2e7.jsonl", task: "T5", worker: "W2" });
  expect(eventBlock({ kind: "permission-asked", cwd: "/w", call }, { role: "reviewer", task: "T5" }, AT)).toBeUndefined();
  expect(eventBlock({ kind: "permission-refused", cwd: "/w", call: { ...call, id: "toolu_1" } }, W2, AT)).toMatchObject({ id: "toolu_1", kind: "judged" });
  expect(eventBlock({ kind: "permission-refused", cwd: "/w", call: { ...call, id: "toolu_1" } }, { role: "orchestrator" }, AT)).toBeUndefined();
  expect(eventBlock({ kind: "permission-asked", cwd: "/w", call }, { role: "orchestrator" }, AT)).toMatchObject({ kind: "prompt", role: "orchestrator" });
});

test("blocks recorded before the kinds were renamed still read as refusals", () => {
  const repo = tempRepo();
  recordBlocks(repo, [{ ...block(), kind: "auto-mode" as never }]);
  expect(loadBlocks(repo)[0]!.kind).toBe("judged");
});
