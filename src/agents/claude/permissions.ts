import { existsSync } from "node:fs";
import { dirname } from "node:path";
import type { BlockedCall } from "../../agent.ts";
import type { Action, BlockKind, PermissionBlock, Who } from "../../permissions.ts";
import { movedOnSince, tailLines, toolCalls } from "./history.ts";

export type ToolCall = { tool: string; input: Record<string, unknown> };

export const EDIT_TOOLS = ["Edit", "Write", "MultiEdit", "NotebookEdit"];
const READ_TOOLS = ["Read", "Grep", "Glob"];

const str = (v: unknown) => (typeof v === "string" ? v : "");

export function targetOf({ tool, input }: ToolCall): string {
  if (tool === "Bash") return str(input.command).split("\n")[0]!.trim();
  if (tool === "WebFetch") return str(input.url);
  if (tool === "Grep" || tool === "Glob") return str(input.path) || str(input.pattern);
  return str(input.file_path) || str(input.notebook_path) || str(input.path);
}

export function actionOf(tool: string): Action {
  if (tool === "Bash") return "run";
  if (EDIT_TOOLS.includes(tool)) return "edit";
  if (tool === "Read") return "read";
  if (READ_TOOLS.includes(tool)) return "search";
  if (tool === "WebFetch") return "fetch";
  return "use";
}

// A rule for the exact command would only allow that one call again, so Bash gets the command's leading words and a wildcard.
export function ruleFor(call: ToolCall): string {
  const target = targetOf(call);
  if (call.tool === "Bash") {
    const prefix = commandPrefix(str(call.input.command));
    return prefix ? `Bash(${prefix} *)` : "Bash";
  }
  const folder = target.startsWith("/") ? `//${dirname(target).replace(/^\/+/, "")}/**` : "";
  if (EDIT_TOOLS.includes(call.tool)) return folder ? `Edit(${folder})` : "Edit";
  if (READ_TOOLS.includes(call.tool)) return folder ? `Read(${folder})` : "Read";
  if (call.tool === "WebFetch") {
    try {
      return `WebFetch(domain:${new URL(target).hostname})`;
    } catch {
      return "WebFetch";
    }
  }
  return call.tool;
}

const WORD = /^[A-Za-z][\w.:-]*$/;

export function commandPrefix(command: string): string {
  const parts = command.split(/&&|\|\||[;|\n]/).map((p) => p.trim()).filter(Boolean);
  const part = parts.find((p) => !/^cd(\s|$)/.test(p)) ?? "";
  const words = part.split(/\s+/).filter((w) => !/^\w+=/.test(w));
  const prefix: string[] = [];
  for (const w of words) {
    if (!WORD.test(w) || prefix.length === 3) break;
    prefix.push(w);
  }
  return prefix.join(" ");
}

export function blockedCall(call: ToolCall): Omit<BlockedCall, "id"> {
  return { tool: call.tool, target: targetOf(call), action: actionOf(call.tool), rule: ruleFor(call) };
}

const AUTO_MODE = "Permission for this action was denied by the Claude Code auto mode classifier";
const DENIED = "Permission for this action has been denied";

// The refusal comes back as the call's tool_result, so the call it answers gives the tool and command.
export function transcriptBlocks(lines: string[], transcript?: string): BlockedCall[] {
  return toolCalls(lines).flatMap((c): BlockedCall[] => {
    const text = c.result?.error ? c.result.text : "";
    const kind: BlockKind | undefined = text.startsWith(AUTO_MODE) ? "judged" : text.startsWith(DENIED) ? "denied" : undefined;
    if (!kind) return [];
    const reason = text.match(/Reason: \[?([^\].]+)/)?.[1];
    return [{ id: c.id, at: c.result!.at, kind, ...blockedCall(c), ...(reason ? { reason } : {}), ...(transcript ? { transcript } : {}) }];
  });
}

// claude -p lists each call it refused without asking in its result's permission_denials.
export function reviewerBlocks(stdout: string): BlockedCall[] {
  let denials: { tool_name?: string; tool_use_id?: string; tool_input?: Record<string, unknown> }[] = [];
  try {
    denials = JSON.parse(stdout).permission_denials ?? [];
  } catch {}
  return denials.flatMap((d) => (d.tool_name && d.tool_use_id ? [{ id: d.tool_use_id, kind: "denied" as const, ...blockedCall({ tool: d.tool_name, input: d.tool_input ?? {} }) }] : []));
}

// A session at a prompt writes nothing until the user answers, and the answer, yes or no, is the waiting call's tool_result.
export function settled(b: Pick<PermissionBlock, "kind" | "tool" | "target" | "at">, lines: string[]): boolean {
  const same = toolCalls(lines).filter((c) => c.tool === b.tool && targetOf(c) === b.target);
  if (b.kind === "prompt") {
    const waiting = same.filter((c) => c.at <= b.at).at(-1);
    if (waiting) return !!waiting.result;
    return movedOnSince(lines, b.at);
  }
  // A refused call that later runs is one the user allowed.
  return same.some((c) => c.at > b.at && c.result && !c.result.error);
}

export const settledInTranscript = (b: PermissionBlock): boolean => !!b.transcript && existsSync(b.transcript) && settled(b, tailLines(b.transcript));

export function permissionWords(b: Pick<PermissionBlock, "kind" | "rule"> & Who): { by?: string; allow: string } {
  const by = b.kind === "judged" ? "auto mode" : undefined;
  if (b.kind === "prompt") return { allow: `add \`${b.rule}\` in /permissions there so it stops asking` };
  if (b.role === "reviewer") return { by, allow: `add \`${b.rule}\` to permissions.allow in ~/.claude/settings.json and run the review again` };
  return { by, allow: `add \`${b.rule}\` in /permissions in ${b.role === "orchestrator" ? "this tab" : "that worker's tab"}` };
}
