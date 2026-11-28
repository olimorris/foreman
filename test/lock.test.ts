import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { busy, holder, lockFile, take, type Job, type Lock } from "../src/lock.ts";
import { fakeTerminal, tempRepo } from "./helpers.ts";
import { watchFor } from "../src/watch.ts";

const JOBS: Job[] = ["watcher", "baseline", "together"];
const sleepers: ReturnType<typeof Bun.spawn>[] = [];
afterEach(() => sleepers.splice(0).forEach((p) => p.kill()));

const liveOther = () => {
  const p = Bun.spawn(["sleep", "30"]);
  sleepers.push(p);
  return p.pid;
};

const plant = (file: string, pid: number) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, String(pid));
};

test.each(JOBS)("only one of two %s calls at once gets the lock", (job) => {
  const repo = tempRepo();
  const first = take(repo, job);
  const second = take(repo, job);
  expect(typeof first).toBe("object");
  expect(second).toStartWith(`${job}: already running (pid ${process.pid})`);
  expect(holder(repo, job)).toBe(process.pid);
  (first as Lock).release();
  expect(existsSync(lockFile(repo, job))).toBe(false);
  expect(typeof take(repo, job)).toBe("object");
});

test.each(JOBS)("a %s lock left by a process that died is taken over", (job) => {
  const repo = tempRepo();
  plant(lockFile(repo, job), 999999);
  expect(busy(repo, job)).toBeUndefined();
  const lock = take(repo, job);
  expect(typeof lock).toBe("object");
  expect(holder(repo, job)).toBe(process.pid);
});

test.each(JOBS)("a %s lock held by a live process isn't taken over", (job) => {
  const repo = tempRepo();
  const other = liveOther();
  plant(lockFile(repo, job), other);
  expect(take(repo, job)).toStartWith(`${job}: already running (pid ${other})`);
  expect(busy(repo, job)).toStartWith(`${job}: already running (pid ${other})`);
  expect(holder(repo, job)).toBe(other);
});

test("a process whose lock was taken over can't release the new owner's", () => {
  const repo = tempRepo();
  const lock = take(repo, "baseline") as Lock;
  const other = liveOther();
  plant(lockFile(repo, "baseline"), other);
  lock.release();
  expect(holder(repo, "baseline")).toBe(other);
});

test("releasing twice can't clear a later caller's lock", () => {
  const repo = tempRepo();
  const first = take(repo, "watcher") as Lock;
  first.release();
  const second = take(repo, "watcher") as Lock;
  first.release();
  expect(holder(repo, "watcher")).toBe(process.pid);
  second.release();
});

test("only the together check asks the running one to go again", () => {
  const repo = tempRepo();
  const together = take(repo, "together") as Lock;
  const watcher = take(repo, "watcher") as Lock;
  expect(together.takeRerun()).toBe(false);
  expect(busy(repo, "together")).toBe(`together: already running (pid ${process.pid}), so it checks again with the latest PRs when it finishes`);
  expect(busy(repo, "watcher")).toBe(`watcher: already running (pid ${process.pid})`);
  expect(together.takeRerun()).toBe(true);
  expect(together.takeRerun()).toBe(false);
  expect(watcher.takeRerun()).toBe(false);
  together.release();
  watcher.release();
});

test("a second watcher started while one runs is turned away and leaves the first armed", async () => {
  const repo = tempRepo();
  const stop = new AbortController();
  const wait = () => new Promise<void>((r) => setTimeout(r, 20));
  const first = watchFor(repo, "main", fakeTerminal(), { signal: stop.signal, wait });
  expect(await watchFor(repo, "main", fakeTerminal(), { wait })).toBe(`watcher: already running (pid ${process.pid})`);
  expect(holder(repo, "watcher")).toBe(process.pid);
  stop.abort();
  expect(await first).toBe("watcher: stopped");
  expect(holder(repo, "watcher")).toBeUndefined();
});
