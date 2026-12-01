import { join } from "node:path";
import type { AgentEvent, BlockedCall } from "./agent.ts";
import { agent } from "./agents/index.ts";
import type { Repo } from "./paths.ts";
import { latest } from "./rounds.ts";
import { history } from "./sessions.ts";
import { jsonStore } from "./store.ts";
import type { Task } from "./state.ts";
import { clip } from "./text.ts";

export type Role = "worker" | "reviewer" | "orchestrator";
export type Who = { role: Role; task?: string; worker?: string };

// prompt: the session waits at a permission prompt. judged: the agent's own safety check refused the call. denied: refused because the session can't ask, as in a review.
// will-ask and will-refuse: a path the task owns that the user's permissions make the worker ask about, or never let it edit, found before the worker got there.
export type BlockKind = "prompt" | "judged" | "denied" | "will-ask" | "will-refuse";

// What the call does, so a block reads "running" or "editing" whatever the agent calls its tools.
export type Action = "run" | "edit" | "read" | "search" | "fetch" | "use";

export type PermissionBlock = Who & {
  id: string;
  at: string;
  kind: BlockKind;
  tool: string;
  target: string;
  action?: Action;
  rule: string;
  reason?: string;
  transcript?: string;
  round?: number;
  closedAt?: string;
};

const blocksStore = (repo: Repo) => jsonStore<{ blocks: PermissionBlock[] }>(join(repo.foreman, "blocks.json"), () => ({ blocks: [] }));

// Blocks recorded before the kinds were renamed call a judged refusal "auto-mode".
export function loadBlocks(repo: Repo): PermissionBlock[] {
  try {
    return (blocksStore(repo).read().blocks ?? []).map((b) => ((b.kind as string) === "auto-mode" ? { ...b, kind: "judged" } : b));
  } catch {
    return [];
  }
}

export const openBlocks = (repo: Repo) => loadBlocks(repo).filter((b) => !b.closedAt);

function withBlocks<T>(repo: Repo, fn: (blocks: PermissionBlock[]) => T): T {
  return blocksStore(repo).update((saved) => fn((saved.blocks ??= [])));
}

// The hook and the transcript both see an auto mode refusal, so a block already known by its id isn't added twice.
export function recordBlocks(repo: Repo, found: PermissionBlock[]): PermissionBlock[] {
  if (!found.length) return [];
  return withBlocks(repo, (blocks) => {
    const added = found.filter((b) => !blocks.some((k) => k.id === b.id));
    blocks.push(...added);
    return added;
  });
}

export function closeBlocks(repo: Repo, which: (b: PermissionBlock) => boolean, at = new Date().toISOString()): PermissionBlock[] {
  if (!openBlocks(repo).some(which)) return [];
  return withBlocks(repo, (blocks) => {
    const closed = blocks.filter((b) => !b.closedAt && which(b));
    for (const b of closed) b.closedAt = at;
    return closed;
  });
}

export const unblock = (repo: Repo, task: string) => closeBlocks(repo, (b) => b.task === task);

const VERBS: Record<Action, [string, string]> = {
  run: ["running", "run"],
  edit: ["editing", "edit"],
  read: ["reading", "read"],
  search: ["searching", "search"],
  fetch: ["fetching", "fetch"],
  use: ["using", "use"],
};

export function doing(b: Pick<PermissionBlock, "tool" | "target" | "action">, verb = true): string {
  const t = b.target ? `\`${clip(b.target, 80)}\`` : "";
  const [using, use] = VERBS.use;
  if (!t) return `${verb ? using : use} ${b.tool}`;
  if (!b.action || b.action === "use") return `${verb ? using : use} ${b.tool} on ${t}`;
  return `${VERBS[b.action][verb ? 0 : 1]} ${t}`;
}

export function whoOf(b: Who): string {
  if (b.role === "orchestrator") return "The orchestrator";
  if (b.role === "reviewer") return `${b.task}'s reviewer`;
  return b.worker ? `${b.worker} on ${b.task}` : `${b.task}'s worker`;
}

// The one line the orchestrator passes on to the user, naming the rule that would let the call through.
export function blockLine(b: PermissionBlock): string {
  const who = whoOf(b);
  if (b.kind === "will-ask") return `${who} will be asked before ${doing(b)}, by \`${b.rule}\` in ${b.reason}. Ask the user now, before the worker reaches that edit.`;
  if (b.kind === "will-refuse") return `${who} can never edit \`${b.target}\`, since \`${b.rule}\` in ${b.reason} refuses it. Give that change to the user or drop it.`;
  const tab = b.role === "orchestrator" ? "this tab" : "that worker's tab";
  const words = agent().permissionWords(b);
  if (b.kind === "prompt") return `${who} is waiting at a permission prompt to ${doing(b, false)}. Answer it in ${tab}, or ${words.allow}.`;
  const by = words.by ? ` by ${words.by}` : b.role === "reviewer" ? ", since a review can't ask for permission" : "";
  return `${who} was blocked from ${doing(b)}${by}. To allow it, ${words.allow}, or tell me to skip it.`;
}

// A shorter form for status and the pane, which already name the task. The pane is narrow, so it shows each part on its own line.
export function blockParts(b: PermissionBlock): string[] {
  if (b.kind === "will-ask") return [`will be asked before ${doing(b)}`, `\`${b.rule}\` in ${b.reason}`];
  if (b.kind === "will-refuse") return [`can never edit \`${b.target}\``, `\`${b.rule}\` in ${b.reason} refuses it`];
  if (b.kind === "prompt") return [`waiting at a permission prompt to ${doing(b, false)}`];
  const by = agent().permissionWords(b).by;
  return [`blocked from ${doing(b)}${by ? ` by ${by}` : ""}`, `allow it with ${b.rule}`];
}

export const blockSummary = (b: PermissionBlock) => blockParts(b).join(", ");

const asBlock = (c: BlockedCall, who: Who, at: string) => ({
  ...who, at: c.at ?? at, tool: c.tool, target: c.target, action: c.action, rule: c.rule,
  ...(c.reason ? { reason: c.reason } : {}), ...(c.transcript ? { transcript: c.transcript } : {}),
});

// A session that can't ask still reports the call, then refuses it without asking, so a reviewer's request is never a prompt it waits at.
// The orchestrator tells the user about its own refusals, and no foreman unblock could close one, so only its prompts are kept.
export function eventBlock(event: AgentEvent, who: Who, at: string): PermissionBlock | undefined {
  if (event.kind === "permission-asked" && who.role !== "reviewer") {
    const { reason: _, ...block } = asBlock(event.call, who, at);
    return { ...block, at, id: `prompt:${event.session ?? ""}:${at}`, kind: "prompt" };
  }
  if (event.kind === "permission-refused" && event.call.id && who.role !== "orchestrator") return { ...asBlock(event.call, who, at), at, id: event.call.id, kind: "judged" };
  return undefined;
}

const LIVE: Task["status"][] = ["running", "blocked", "needs-decision", "done", "limited"];

export type BlockSources = { worker(task: Task): BlockedCall[]; reviewer(task: Task): BlockedCall[]; settled(b: PermissionBlock): boolean };

export const agentSources = (repo: Repo): BlockSources => ({
  worker: (task) => history(repo, task).blocks(),
  reviewer: (task) => {
    const out = latest(repo, task)?.output;
    return out ? agent().readReview(out, "", Date.now()).blocks : [];
  },
  settled: (b) => agent().settled(b),
});

// Brings blocks.json up to date with what the sessions' own records and the latest review show, and returns the blocks still open.
export function syncBlocks(repo: Repo, tasks: Task[], src: BlockSources = agentSources(repo), now = new Date().toISOString()): PermissionBlock[] {
  const found: PermissionBlock[] = [];
  for (const task of tasks.filter((t) => t.status === "running")) {
    const who: Who = { role: "worker", task: task.id, ...(task.worker ? { worker: task.worker } : {}) };
    found.push(...src.worker(task).flatMap((c) => (c.id ? [{ ...asBlock(c, who, now), id: c.id, kind: c.kind ?? "judged" }] : [])));
  }
  for (const task of tasks.filter((t) => t.reviews)) {
    const who: Who = { role: "reviewer", task: task.id };
    found.push(...src.reviewer(task).flatMap((c) => (c.id ? [{ ...asBlock(c, who, now), at: now, id: c.id, kind: "denied" as const, round: task.reviews! }] : [])));
  }
  recordBlocks(repo, found);
  closeBlocks(repo, (b) => {
    const task = tasks.find((t) => t.id === b.task);
    if (b.role !== "orchestrator" && (!task || !LIVE.includes(task.status))) return true;
    if (b.role === "reviewer") return b.round !== undefined && b.round < (task?.reviews ?? 0);
    return src.settled(b);
  }, now);
  return openBlocks(repo);
}
