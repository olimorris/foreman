import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Repo } from "./paths.ts";
import { writeJson } from "./store.ts";

// The whole account shares one usage limit, so one wait covers every worker and reviewer.
export type UsageLimit = {
  since: number;
  resetsAt: number;
  // The coding agent's message had no reset time Foreman could read, so resetsAt is only when Foreman tries again.
  guessed?: boolean;
  by: string;
  announced?: boolean;
  paused: string[];
};

export type LimitHit = { at: number; resetsAt: number; guessed: boolean };

const MIN = 60_000;
// A worker resumed too early hits the limit again at no cost and is paused with the new reset time.
export const RETRY_MS = 60 * MIN;
// Resuming on the reset minute can land a request a few seconds before the account's window opens.
const RESET_SLACK_MS = MIN;

const limitFile = (repo: Repo) => join(repo.foreman, "limit.json");

export function loadLimit(repo: Repo): UsageLimit | undefined {
  try {
    return JSON.parse(readFileSync(limitFile(repo), "utf8"));
  } catch {
    return undefined;
  }
}

// A wait whose reset has passed is over even when no watcher was running to clear it.
export function activeLimit(repo: Repo, now = Date.now()): UsageLimit | undefined {
  const limit = loadLimit(repo);
  return limit && !resumeDue(limit, now) ? limit : undefined;
}

export function saveLimit(repo: Repo, limit: UsageLimit | undefined): void {
  if (!limit) return rmSync(limitFile(repo), { force: true });
  mkdirSync(repo.foreman, { recursive: true });
  writeJson(limitFile(repo), limit);
}

export const resumeDue = (limit: UsageLimit, now: number) => now >= limit.resetsAt + (limit.guessed ? 0 : RESET_SLACK_MS);

const pad = (n: number) => String(n).padStart(2, "0");

export function clockAt(at: number, now: number): string {
  const d = new Date(at);
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.toDateString() === new Date(now).toDateString()) return hm;
  return `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getDay()]} ${hm}`;
}

export function resetPhrase(limit: Pick<UsageLimit, "resetsAt" | "guessed">, now: number): string {
  const at = clockAt(limit.resetsAt, now);
  return limit.guessed ? `an unknown time, so Foreman tries again at ${at}` : at;
}

export function limitLine(limit: UsageLimit, now = Date.now()): string {
  return `the account is waiting for its usage limit to reset at ${resetPhrase(limit, now)}`;
}

export type Sleep = (ms: number) => Promise<unknown>;

const POLL_MS = 30_000;

// The watcher clears the wait once it resumes the workers, but a review shouldn't depend on the watcher running.
// until is a hit the caller saw itself, which it must wait out even if the saved wait has already ended.
export async function waitForReset(repo: Repo, opts: { until?: LimitHit; onWait?: (limit: UsageLimit) => void; sleep?: Sleep; now?: () => number } = {}): Promise<void> {
  const { sleep = Bun.sleep, now = () => Date.now() } = opts;
  const own: UsageLimit | undefined = opts.until && { since: opts.until.at, resetsAt: opts.until.resetsAt, guessed: opts.until.guessed, by: "", paused: [] };
  let told = false;
  for (;;) {
    const saved = loadLimit(repo);
    const limit = [saved, own].filter((l): l is UsageLimit => !!l && !resumeDue(l, now())).sort((a, b) => b.resetsAt - a.resetsAt)[0];
    if (!limit) return;
    if (!told) opts.onWait?.(limit), (told = true);
    await sleep(Math.min(POLL_MS, Math.max(1_000, limit.resetsAt + (limit.guessed ? 0 : RESET_SLACK_MS) - now())));
  }
}
