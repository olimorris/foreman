import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Repo } from "../paths.ts";

// resumedAt is set by foreman up, which lets workers and reviews start again while merging stays off.
export type Halt = { at: string; resumedAt?: string };

export const haltFile = (repo: Repo) => join(repo.foreman, "halt.json");

export function loadHalt(repo: Repo): Halt | undefined {
  try {
    return JSON.parse(readFileSync(haltFile(repo), "utf8")) as Halt;
  } catch {
    // A halt file Foreman can't read still means the user asked it to stop.
    return existsSync(haltFile(repo)) ? { at: "an unknown time" } : undefined;
  }
}

const when = (at: string) => {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? at : d.toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
};

/** Why nothing may start, while foreman halt holds and foreman up hasn't carried the run on. */
export function startRefusal(repo: Repo, what: string): string | undefined {
  const halt = loadHalt(repo);
  if (!halt || halt.resumedAt) return undefined;
  return `Foreman is halted since ${when(halt.at)}, so it can't ${what}. The user runs foreman up to carry the run on`;
}

/** Why nothing may merge, from foreman halt until the user runs foreman halt --off. */
export function mergeRefusal(repo: Repo): string | undefined {
  const halt = loadHalt(repo);
  if (!halt) return undefined;
  return `foreman halt turned merging off at ${when(halt.at)}, and only the user's foreman halt --off turns it back on`;
}

// foreman up carries the run on, but the user turns merging back on separately.
export function resumeAfterHalt(repo: Repo, now = new Date()): string[] {
  const h = loadHalt(repo);
  if (!h) return [];
  if (!h.resumedAt) writeFileSync(haltFile(repo), JSON.stringify({ ...h, resumedAt: now.toISOString() } satisfies Halt) + "\n");
  return [`Carrying on after foreman halt. Merging stays off until you run foreman halt --off, and you merge every PR until then.`];
}

export function haltOff(repo: Repo): string {
  if (!loadHalt(repo)) return `Foreman isn't halted in ${repo.root}, so there was nothing to turn back on.`;
  rmSync(haltFile(repo), { force: true });
  return `Merging is back on in ${repo.root}: Foreman merges by autonomy.merging.maxRisk in .foreman/config.json again. Nothing else changed, so run foreman up if the run is still stopped.`;
}

// What foreman status and the status pane say while a halt holds.
export function haltStatus(repo: Repo): string[] {
  const h = loadHalt(repo);
  if (!h) return [];
  if (!h.resumedAt) return [`Halted since ${when(h.at)}: nothing starts or merges. Run foreman up to carry on, and foreman halt --off to let Foreman merge again`];
  return [`Merging is off since foreman halt at ${when(h.at)}, so you merge every PR. Run foreman halt --off to let Foreman merge again`];
}
