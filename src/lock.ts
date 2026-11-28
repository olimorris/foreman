import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Repo } from "./paths.ts";
import { pidAlive } from "./procs.ts";

export type Job = "watcher" | "baseline" | "together";

// Only the together check reruns: a PR delivered while it runs would otherwise never be checked.
const JOBS: Record<Job, { file: string[]; rerun?: string[] }> = {
  watcher: { file: ["watch.pid"] },
  baseline: { file: ["baseline", "pid"] },
  together: { file: ["together", "pid"], rerun: ["together", "rerun"] },
};

const SIGNALS = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 } as const;
type Signal = keyof typeof SIGNALS;

export type Lock = {
  release: () => void;
  takeRerun: () => boolean;
};

export const lockFile = (repo: Repo, job: Job) => join(repo.foreman, ...JOBS[job].file);
const rerunFile = (repo: Repo, job: Job) => (JOBS[job].rerun ? join(repo.foreman, ...JOBS[job].rerun!) : undefined);

export function readPid(file: string): number | undefined {
  if (!existsSync(file)) return undefined;
  const pid = Number(readFileSync(file, "utf8").trim());
  return Number.isInteger(pid) && pid > 0 ? pid : undefined;
}

export const lockPid = (repo: Repo, job: Job) => readPid(lockFile(repo, job));

export function holder(repo: Repo, job: Job): number | undefined {
  const pid = lockPid(repo, job);
  return pid !== undefined && pidAlive(pid) ? pid : undefined;
}

function busyLine(repo: Repo, job: Job, pid: number): string {
  const rerun = rerunFile(repo, job);
  if (!rerun) return `${job}: already running (pid ${pid})`;
  writeFileSync(rerun, "");
  return `${job}: already running (pid ${pid}), so it checks again with the latest PRs when it finishes`;
}

// The reply a second call gets while the job runs, and for the together check a request that the running one goes again.
export function busy(repo: Repo, job: Job): string | undefined {
  const pid = holder(repo, job);
  return pid === undefined ? undefined : busyLine(repo, job, pid);
}

// Reading then writing lets two calls landing at once both start, and a file created empty reads as a stale lock, so the filled file goes in with one hard link.
function claim(file: string): number | undefined {
  mkdirSync(dirname(file), { recursive: true });
  const mine = `${file}.${process.pid}.new`;
  writeFileSync(mine, String(process.pid));
  try {
    for (let tries = 0; tries < 3; tries++) {
      try {
        linkSync(mine, file);
        return undefined;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      }
      const other = readPid(file);
      if (other && pidAlive(other)) return other;
      // Another process can find the same stale pid, so only the one whose rename moves it aside clears it, and a live lock moved by mistake goes back.
      const aside = `${file}.${process.pid}.stale`;
      try {
        renameSync(file, aside);
      } catch {
        continue;
      }
      const moved = readPid(aside);
      if (moved && moved !== other && pidAlive(moved)) {
        try {
          linkSync(aside, file);
        } catch {}
        rmSync(aside, { force: true });
        return moved;
      }
      rmSync(aside, { force: true });
    }
    return readPid(file) ?? -1;
  } finally {
    rmSync(mine, { force: true });
  }
}

const held = new Map<string, () => void>();
const quit = (signal: Signal) => {
  for (const stop of [...held.values()]) stop();
  process.exit(SIGNALS[signal]);
};

function listen(on: boolean): void {
  for (const s of Object.keys(SIGNALS) as Signal[]) on ? process.on(s, quit) : process.off(s, quit);
}

// Returns the lock, or the line a busy call replies with. onSignal runs before the lock goes when the process is closed or stopped, so a job's hung test doesn't run on for hours.
export function take(repo: Repo, job: Job, onSignal?: () => void): Lock | string {
  const file = lockFile(repo, job);
  const other = claim(file);
  if (other !== undefined) return busyLine(repo, job, other);
  const rerun = rerunFile(repo, job);
  if (rerun) rmSync(rerun, { force: true });
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    held.delete(file);
    if (!held.size) listen(false);
    // Only the owner removes the file, so a process whose lock was taken over can't clear the new owner's.
    if (readPid(file) === process.pid) rmSync(file, { force: true });
  };
  if (!held.size) listen(true);
  held.set(file, () => {
    onSignal?.();
    release();
  });
  return {
    release,
    takeRerun: () => {
      if (!rerun || !existsSync(rerun)) return false;
      rmSync(rerun, { force: true });
      return true;
    },
  };
}
