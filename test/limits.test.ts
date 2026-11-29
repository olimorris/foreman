import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { limitLine, loadLimit, saveLimit, waitForReset, type UsageLimit } from "../src/limits.ts";
import { respond, type Server } from "../src/mcp.ts";
import { resume } from "../src/stop.ts";
import { ORCHESTRATOR_TOOLS } from "../src/tools/orchestrator.ts";
import { withTasks } from "../src/state.ts";
import { fakeTerminal, tempRepo } from "./helpers.ts";

process.env.TZ = "UTC";

const at = (hhmm: string, day = 25) => Date.parse(`2026-11-${day}T${hhmm}:00Z`);
const HIT = at("14:00");

const wait = (extra: Partial<UsageLimit> = {}): UsageLimit => ({ since: HIT, resetsAt: at("15:45"), by: "T1", paused: ["T1"], announced: true, ...extra });

test("waitForReset holds until the reset, or until the watcher ends the wait", async () => {
  const repo = tempRepo();
  let now = HIT;
  const slept: number[] = [];
  const sleep = async (ms: number) => void (slept.push(ms), (now += ms));
  const told: string[] = [];
  saveLimit(repo, wait());
  await waitForReset(repo, { sleep, now: () => now, onWait: (l) => told.push(limitLine(l, now)) });
  expect(now).toBeGreaterThanOrEqual(at("15:46"));
  expect(told).toEqual(["the account is waiting for its usage limit to reset at 15:45"]);

  now = HIT;
  slept.length = 0;
  const ended = async (ms: number) => void ((now += ms), saveLimit(repo, undefined));
  await waitForReset(repo, { sleep: ended, now: () => now });
  expect(now).toBe(HIT + 30_000);
  expect(loadLimit(repo)).toBeUndefined();
});

test("a hit the caller saw itself is waited out even when no wait is saved", async () => {
  const repo = tempRepo();
  let now = HIT;
  await waitForReset(repo, { until: { at: HIT, resetsAt: at("14:30"), guessed: false }, sleep: async (ms) => void (now += ms), now: () => now });
  expect(now).toBeGreaterThanOrEqual(at("14:31"));
});

const waitingNow = () => wait({ since: Date.now(), resetsAt: Date.now() + 60 * 60_000 });

test("foreman resume refuses while the account waits, since the watcher resumes the task at the reset", () => {
  const repo = tempRepo();
  withTasks(repo, (ts) => ts.push({ id: "T1", status: "limited", branch: "foreman/T1", base: "main", worktree: repo.root, owns: [], socket: "", createdAt: "" }));
  saveLimit(repo, waitingNow());
  expect(() => resume(repo, "T1", fakeTerminal(false), "session:1")).toThrow(/waiting for its usage limit to reset at .*, and the watcher resumes T1 then/);
});

test("resume on a task whose worktree is gone points at the teardown tool, not a CLI command", () => {
  const repo = tempRepo();
  withTasks(repo, (ts) => ts.push({ id: "T1", status: "running", workerClosed: true, branch: "foreman/T1", base: "main", worktree: join(repo.root, "gone"), owns: [], socket: "", createdAt: "" }));
  expect(() => resume(repo, "T1", fakeTerminal(false), "session:1")).toThrow("T1's worktree is gone, so it can't resume. The orchestrator can tear it down with the teardown tool");
});

test("spawn and next start nothing while the account waits", async () => {
  const repo = tempRepo();
  saveLimit(repo, waitingNow());
  writeFileSync(join(repo.foreman, "plan.json"), JSON.stringify({ title: "p", approvedAt: "2026-11-25T00:00:00Z", tasks: [] }));
  const server: Server = { name: "foreman", version: "0", tools: ORCHESTRATOR_TOOLS, session: { role: "orchestrator", repo, term: () => fakeTerminal() } };
  for (const [name, args] of [["spawn", { task: "T9", title: "feat: x", brief: "## Intent\n\nx\n", owns: "src/" }], ["next", {}]] as const) {
    const r = (await respond({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, server)) as { result: { content: { text: string }[]; isError?: boolean } };
    expect(r.result.content[0]!.text).toContain("no new tasks start: the account is waiting for its usage limit to reset at");
    expect(r.result.isError).toBe(true);
  }
});
