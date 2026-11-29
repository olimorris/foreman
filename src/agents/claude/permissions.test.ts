import { describe, expect, test } from "bun:test";
import type { PermissionBlock } from "../../permissions.ts";
import { commandPrefix, permissionWords, reviewerBlocks, ruleFor, settled, transcriptBlocks } from "./permissions.ts";

const AT = "2026-11-25T10:00:00.000Z";
const use = (ts: string, id: string, name: string, input: object) =>
  JSON.stringify({ type: "assistant", timestamp: ts, message: { content: [{ type: "tool_use", id, name, input }] } });
const result = (ts: string, id: string, content: string, is_error = false) =>
  JSON.stringify({ type: "user", timestamp: ts, message: { content: [{ type: "tool_result", tool_use_id: id, content, is_error }] } });
const AUTO = "Permission for this action was denied by the Claude Code auto mode classifier. Reason: [Destructive or Unwanted Actions]. If you have other tasks that don't depend on this action, continue working on those.";

const block = (extra: Partial<PermissionBlock> = {}): PermissionBlock => ({
  role: "worker", task: "T5", worker: "W2", id: "toolu_1", at: AT, kind: "judged", tool: "Bash", target: "gh pr merge 41", action: "run", rule: "Bash(gh pr merge *)", ...extra,
});

test("a Bash rule keeps the command's leading words and allows any arguments after them", () => {
  expect(commandPrefix("gh pr merge 41 --squash")).toBe("gh pr merge");
  expect(commandPrefix("cd /w/T5 && git push --force origin main")).toBe("git push");
  expect(commandPrefix("FOO=1 curl -sI https://example.com")).toBe("curl");
  expect(ruleFor({ tool: "Bash", input: { command: "./scripts/run.sh" } })).toBe("Bash");
  expect(ruleFor({ tool: "Write", input: { file_path: "/Users/me/notes/a.md" } })).toBe("Edit(//Users/me/notes/**)");
  expect(ruleFor({ tool: "WebFetch", input: { url: "https://docs.example.com/a" } })).toBe("WebFetch(domain:docs.example.com)");
  expect(ruleFor({ tool: "mcp__github__merge", input: {} })).toBe("mcp__github__merge");
});

test("a transcript's refusal is the call's tool_result", () => {
  const lines = [
    use(AT, "toolu_1", "Bash", { command: "gh pr merge 41" }),
    result(AT, "toolu_1", AUTO, true),
    use(AT, "toolu_2", "Bash", { command: "ls" }),
    result(AT, "toolu_2", "Permission for this action is fine"),
  ];
  expect(transcriptBlocks(lines, "/t/x.jsonl")).toEqual([
    { id: "toolu_1", at: AT, kind: "judged", tool: "Bash", target: "gh pr merge 41", action: "run", rule: "Bash(gh pr merge *)", reason: "Destructive or Unwanted Actions", transcript: "/t/x.jsonl" },
  ]);
});

test("the reviewer's claude -p output lists the calls it refused", () => {
  const stdout = JSON.stringify({ permission_denials: [{ tool_name: "Bash", tool_use_id: "toolu_9", tool_input: { command: "curl -sI https://example.com" } }] });
  expect(reviewerBlocks(stdout)).toEqual([{ id: "toolu_9", kind: "denied", tool: "Bash", target: "curl -sI https://example.com", action: "run", rule: "Bash(curl *)" }]);
  expect(reviewerBlocks("not json")).toEqual([]);
});

describe("a block settles", () => {
  const later = "2026-11-25T10:05:00.000Z";
  const waiting = [use("2026-11-25T09:59:59.000Z", "toolu_1", "Bash", { command: "gh pr merge 41" })];

  test("a prompt when the waiting call gets its result, whatever the user answered", () => {
    expect(settled(block({ kind: "prompt" }), waiting)).toBe(false);
    expect(settled(block({ kind: "prompt" }), [...waiting, result(later, "toolu_1", "The user doesn't want to proceed with this tool use.", true)])).toBe(true);
  });

  test("a refusal when the same call later runs", () => {
    const denied = [...waiting, result(AT, "toolu_1", AUTO, true)];
    expect(settled(block(), denied)).toBe(false);
    expect(settled(block(), [...denied, use(later, "toolu_3", "Bash", { command: "gh pr merge 41" }), result(later, "toolu_3", "merged")])).toBe(true);
  });
});

test("the words for a block name auto mode and where the rule goes for each session", () => {
  expect(permissionWords(block())).toEqual({ by: "auto mode", allow: "add `Bash(gh pr merge *)` in /permissions in that worker's tab" });
  expect(permissionWords(block({ role: "orchestrator", kind: "prompt" })).allow).toBe("add `Bash(gh pr merge *)` in /permissions there so it stops asking");
  expect(permissionWords(block({ role: "reviewer", kind: "denied" }))).toEqual({ allow: "add `Bash(gh pr merge *)` to permissions.allow in ~/.claude/settings.json and run the review again" });
});
