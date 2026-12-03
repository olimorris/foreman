import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DEFAULT_PER_RUN, loadConfig, paceOf, type Pace } from "../config.ts";
import type { Repo } from "../paths.ts";
import { loadPlan } from "../plan.ts";

/** Foreman's own merges in a run, as the times they happened. Undefined when the record couldn't be read. */
export type PaceInput = { pace: Pace; merges?: number[]; now: number };

export type PaceReason =
  | { why: "merges-unreadable" }
  | { why: "quota-reached"; merged: number; max: number }
  | { why: "cooldown"; minutes: number; waitMs: number };

const recordFile = (repo: Repo) => join(repo.foreman, "merges.jsonl");

/** Written by the watcher after each merge it makes, so a restart keeps the count and a merge the user makes never counts. */
export function recordMerge(repo: Repo, merge: { id: string; number: number }, now = Date.now()): void {
  mkdirSync(dirname(recordFile(repo)), { recursive: true });
  appendFileSync(recordFile(repo), `${JSON.stringify({ ...merge, at: new Date(now).toISOString() })}\n`);
}

// A plan that has no start time counts every recorded merge, the stricter way.
const runStart = (repo: Repo): number => {
  const plan = loadPlan(repo);
  const start = Date.parse(plan?.startedAt ?? plan?.approvedAt ?? "");
  return plan && !Number.isNaN(start) ? start : 0;
};

/** The times of Foreman's merges in this run: since the plan started, or all of them with no plan. Undefined when a line is damaged. */
export function runMerges(repo: Repo): number[] | undefined {
  try {
    if (!existsSync(recordFile(repo))) return [];
    const start = runStart(repo);
    const times = readFileSync(recordFile(repo), "utf8").split("\n").filter(Boolean).map((line) => Date.parse(JSON.parse(line).at));
    if (times.some(Number.isNaN)) return undefined;
    return times.filter((at) => at >= start);
  } catch {
    return undefined;
  }
}

/** What the gate needs for the pace. A setting that can't be read leaves the merges unread, which holds the PR. */
export function paceInput(repo: Repo, now = Date.now()): PaceInput {
  try {
    return { pace: paceOf(loadConfig(repo)), merges: runMerges(repo), now };
  } catch {
    return { pace: { perRun: DEFAULT_PER_RUN, cooldownMinutes: 0 }, now };
  }
}

/** Why the next merge must wait, read just before each merge so one pass can't merge past the pace. */
export function paceRefusal(repo: Repo, now = Date.now()): string | undefined {
  const reasons = paceReasons(paceInput(repo, now));
  return reasons.length ? reasons.map(paceText).join(" and ") : undefined;
}

export function paceReasons({ pace, merges, now }: PaceInput): PaceReason[] {
  if (!merges) return [{ why: "merges-unreadable" }];
  const last = Math.max(0, ...merges);
  const waitMs = last + pace.cooldownMinutes * 60_000 - now;
  return [
    ...(merges.length >= pace.perRun ? [{ why: "quota-reached" as const, merged: merges.length, max: pace.perRun }] : []),
    ...(pace.cooldownMinutes > 0 && merges.length && waitMs > 0 ? [{ why: "cooldown" as const, minutes: pace.cooldownMinutes, waitMs }] : []),
  ];
}

export function paceText(r: PaceReason): string {
  switch (r.why) {
    case "merges-unreadable": return "Foreman's record of its merges in this run couldn't be read";
    case "quota-reached": return `quota reached: Foreman already merged ${r.merged} in this run (perRun is ${r.max})`;
    case "cooldown": return `cooldown: it waits ${`${Math.ceil(r.waitMs / 60_000)} more minute${Math.ceil(r.waitMs / 60_000) === 1 ? "" : "s"}`} after the last merge (cooldownMinutes is ${r.minutes})`;
  }
}
