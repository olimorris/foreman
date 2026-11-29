import { expect, test } from "bun:test";
import { readEvent, writeReply } from "./events.ts";

const read = (name: string, input: object) => readEvent(name, JSON.stringify({ cwd: "/w/T1", ...input }));

test("an edit tool's file is the call's path, and read tools are other calls", () => {
  expect(read("pre-tool-use", { tool_name: "Edit", tool_input: { file_path: "src/x.ts" } })).toEqual({ kind: "before-call", cwd: "/w/T1", call: { kind: "edit", paths: ["src/x.ts"] } });
  expect(read("pre-tool-use", { tool_name: "NotebookEdit", tool_input: { notebook_path: "nb.ipynb" } })).toMatchObject({ call: { kind: "edit", paths: ["nb.ipynb"] } });
  expect(read("pre-tool-use", { tool_name: "MultiEdit", tool_input: { file_path: "src/x.ts" } })).toMatchObject({ call: { kind: "edit", paths: ["src/x.ts"] } });
  expect(read("pre-tool-use", { tool_name: "Bash", tool_input: { command: "git push" } })).toMatchObject({ call: { kind: "shell", command: "git push" } });
  expect(read("pre-tool-use", { tool_name: "Read", tool_input: { file_path: "/etc/hosts" } })).toMatchObject({ call: { kind: "other" } });
});

test("permission hooks carry the call as the user would see it, with the rule that allows it", () => {
  // As Claude Code 2.1.332 sent it to a PermissionRequest hook.
  const request = {
    session_id: "d2e7", transcript_path: "/t/d2e7.jsonl", hook_event_name: "PermissionRequest", tool_name: "Bash",
    tool_input: { command: "curl -sI https://example.com", description: "Fetch HTTP headers" },
    permission_suggestions: [{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "curl -sI https://example.com" }], behavior: "allow", destination: "localSettings" }],
  };
  expect(read("permission-request", request)).toEqual({
    kind: "permission-asked", cwd: "/w/T1", session: "d2e7",
    call: { tool: "Bash", target: "curl -sI https://example.com", action: "run", rule: "Bash(curl *)", transcript: "/t/d2e7.jsonl" },
  });
  const denied = { tool_name: "Bash", tool_input: { command: "gh pr merge 41" }, tool_use_id: "toolu_1", reason: "Destructive" };
  expect(read("permission-denied", denied)).toMatchObject({ kind: "permission-refused", call: { id: "toolu_1", reason: "Destructive", rule: "Bash(gh pr merge *)" } });
  expect(read("permission-denied", {})).toBeUndefined();
  expect(read("subagent-stop", {})).toBeUndefined();
});

test("replies are the hook JSON Claude Code reads", () => {
  const start = { kind: "session-start" as const, cwd: "/r" };
  expect(JSON.parse(writeReply(start, { context: "hello" })!)).toEqual({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: "hello" } });
  const before = { kind: "before-call" as const, cwd: "/r", call: { kind: "other" as const } };
  expect(JSON.parse(writeReply(before, { refuse: "no" })!)).toEqual({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "no" } });
  expect(writeReply(before, {})).toBeUndefined();
  const end = { kind: "turn-end" as const, cwd: "/r" };
  expect(JSON.parse(writeReply(end, { keepGoing: "call watch" })!)).toEqual({ decision: "block", reason: "call watch" });
  expect(JSON.parse(writeReply(end, { warn: "careful" })!)).toEqual({ systemMessage: "careful" });
  expect(writeReply(end, {})).toBe("{}");
});
