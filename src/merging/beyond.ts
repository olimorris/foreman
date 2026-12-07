import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { prChanges, type Change } from "../automerge.ts";
import { diffBase } from "../base.ts";
import { owned } from "../ownership/globs.ts";
import { loadDecisions, type Decision } from "../ledger.ts";
import type { Repo } from "../paths.ts";
import { callsFor } from "../questions.ts";
import type { Task } from "../state.ts";
import { andList } from "../text.ts";

/** What was decided on a task without its brief: the calls Foreman recorded on it and what its worker proposed. */
export type Raised = { calls: string[]; proposals: string[] };

/** How far a PR went beyond its brief. Anything missing couldn't be read, and holds it. */
// holdCalls is autonomy.merging.holdCalls: without it, Foreman's calls and its worker's proposals are listed in the PR but don't hold it.
export type BeyondInput = { raised?: Raised; owns: string[]; changes(): Change[] | undefined; holdCalls?: boolean };

export type BeyondReason =
  | { why: "calls-unreadable" }
  | { why: "self-made-calls"; calls: string[] }
  | { why: "proposed-decisions"; proposals: string[] }
  | { why: "scope-unreadable" }
  | { why: "out-of-scope"; files: string[] };

export const decisionStanding = (d: Decision): string => `${d.status}${d.decidedBy ? " by Foreman" : ""}`;

// callsFor skips a line it can't parse, which would let a PR merge when the damaged line held its call.
function checkCallsReadable(repo: Repo): void {
  const path = join(repo.foreman, "questions.jsonl");
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split("\n").filter(Boolean)) {
    if (!JSON.parse(line)?.id) throw new Error(`a line in ${path} has no id`);
  }
}

export function raisedOn(repo: Repo, id: string): Raised | undefined {
  try {
    checkCallsReadable(repo);
    return {
      calls: callsFor(repo, id).map((q) => `${q.id}, ${q.call!.replace(/\.$/, "")}`),
      proposals: loadDecisions(repo).filter((d) => d.by === id).map((d) => `${d.id}, ${d.title.replace(/\.$/, "")} (${decisionStanding(d)})`),
    };
  } catch {
    return undefined;
  }
}

/** The changed files outside the task's owned paths, matched as the worker's edit hook matches them. */
export const outsideOwned = (owns: string[], changed: Change[]): string[] => changed.map((c) => c.file).filter((f) => !owned(f, owns));

/** The same for a task's own branch, whether or not it has a PR. Undefined when its changes can't be listed. */
export function outsideBrief(repo: Repo, task: Task): string[] | undefined {
  const changed = prChanges(repo, diffBase(repo, task), task.branch);
  return changed && outsideOwned(task.owns, changed);
}

export function beyondReasons({ raised, owns, changes, holdCalls }: BeyondInput): BeyondReason[] {
  const changed = changes();
  const files = changed ? outsideOwned(owns, changed) : [];
  return [
    ...(holdCalls ? callReasons(raised) : []),
    ...(changed ? [] : [{ why: "scope-unreadable" as const }]),
    ...(files.length ? [{ why: "out-of-scope" as const, files }] : []),
  ];
}

function callReasons(raised: Raised | undefined): BeyondReason[] {
  if (!raised) return [{ why: "calls-unreadable" }];
  return [
    ...(raised.calls.length ? [{ why: "self-made-calls" as const, calls: raised.calls }] : []),
    ...(raised.proposals.length ? [{ why: "proposed-decisions" as const, proposals: raised.proposals }] : []),
  ];
}

export function beyondText(r: BeyondReason): string {
  switch (r.why) {
    case "calls-unreadable": return "Foreman's calls and the worker's proposals on it couldn't be read";
    case "self-made-calls": return `Foreman made ${r.calls.length > 1 ? "calls" : "a call"} on it without you: ${r.calls.join("; ")}`;
    case "proposed-decisions": return `its worker proposed ${r.proposals.length > 1 ? "decisions" : "a decision"}: ${r.proposals.join("; ")}`;
    case "scope-unreadable": return "its changed files couldn't be listed to check them against its owned paths";
    case "out-of-scope": return `it changes ${andList(r.files)} outside its owned paths`;
  }
}
