import type { AgentEvent, Call, EventReply } from "../../agent.ts";
import { blockedCall, EDIT_TOOLS } from "./permissions.ts";

// What Claude Code sends a hook on stdin. hooks.json names each hook after the event, such as `foreman hook pre-tool-use`.
export type HookInput = {
  hook_event_name?: string;
  cwd: string;
  session_id?: string;
  transcript_path?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  tool_use_id?: string;
  reason?: string;
};

export function callOf(tool: string, input: Record<string, unknown>): Call {
  if (tool === "Bash") return { kind: "shell", command: needed(input.command, "a Bash call with no command") };
  if (!EDIT_TOOLS.includes(tool)) return { kind: "other" };
  return { kind: "edit", paths: [needed(input.file_path ?? input.notebook_path, `${tool === "Edit" ? "an" : "a"} ${tool} call with no path`)] };
}

// Throwing makes the hook exit 1, which onFailure in hooks.json turns into a refusal, so a call Foreman can't read never runs unchecked.
function needed(value: unknown, missing: string): string {
  if (typeof value !== "string" || !value) throw new Error(`Claude Code sent ${missing}, so Foreman can't check it`);
  return value;
}

export function readEvent(name: string, text: string): AgentEvent | undefined {
  const input = JSON.parse(text) as HookInput;
  const { cwd } = input;
  const tool = input.tool_name ?? "";
  const call = () => ({ ...blockedCall({ tool, input: input.tool_input ?? {} }), ...(input.transcript_path ? { transcript: input.transcript_path } : {}) });
  switch (name) {
    case "session-start":
      return { kind: "session-start", cwd, ...(input.session_id ? { session: input.session_id } : {}) };
    case "pre-tool-use":
      return { kind: "before-call", cwd: needed(cwd, "a call with no working directory"), call: callOf(needed(tool, "a call with no tool name"), input.tool_input ?? {}) };
    case "permission-request":
      return tool ? { kind: "permission-asked", cwd, call: call(), ...(input.session_id ? { session: input.session_id } : {}) } : undefined;
    case "permission-denied":
      return tool ? { kind: "permission-refused", cwd, call: { ...call(), ...(input.tool_use_id ? { id: input.tool_use_id } : {}), ...(input.reason ? { reason: input.reason } : {}) } } : undefined;
    case "stop":
      return { kind: "turn-end", cwd };
  }
  return undefined;
}

// A permission hook prints nothing, so the prompt still shows and the refusal stands.
export function writeReply(event: AgentEvent, reply: EventReply): string | undefined {
  switch (event.kind) {
    case "session-start":
      return JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: reply.context ?? "" } });
    case "before-call":
      // hooks.json blocks a call the hook says nothing about, so even an allowed call needs an answer.
      return JSON.stringify(reply.refuse ? { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reply.refuse } } : {});
    case "turn-end":
      if (reply.keepGoing) return JSON.stringify({ decision: "block", reason: reply.keepGoing });
      return JSON.stringify(reply.warn ? { systemMessage: reply.warn } : {});
  }
  return undefined;
}
