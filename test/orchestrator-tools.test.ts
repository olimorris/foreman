import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findDecision, propose } from "../src/ledger.ts";
import { respond, type Server } from "../src/mcp.ts";
import type { Repo } from "../src/paths.ts";
import { loadPlan, planPath } from "../src/plan.ts";
import { callsFor, loadQuestions } from "../src/questions.ts";
import { appendEvent } from "../src/events.ts";
import { transition } from "../src/lifecycle.ts";
import { ensureForeman } from "../src/paths.ts";
import { findTask } from "../src/state.ts";
import { statusText } from "../src/status.ts";
import { PLAIN } from "../src/style.ts";
import { ORCHESTRATOR_TOOLS } from "../src/tools/orchestrator.ts";
import type { Role } from "../src/tools/tool.ts";
import { toolServer } from "../src/mcp.ts";
import { fakeTerminal, tempRepo } from "./helpers.ts";

const task = (id: string, status: string) => ({ id, status, title: `feat: build ${id}`, worker: "W1", branch: `foreman/${id}`, base: "main", worktree: `/w/${id}`, owns: ["src/"], socket: "", createdAt: "", tab: { session: "session:1", window: `window:${id}`, pane: "block:1" } });

// spawn marks each new worktree trusted in the coding agent's config, which must not be the user's own.
let savedConfigDir: string | undefined;
beforeEach(() => {
  savedConfigDir = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = mkdtempSync(join(tmpdir(), "foreman-claude-"));
});
afterEach(() => {
  if (savedConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = savedConfigDir;
});

function crew(statuses: Record<string, string> = { T1: "running" }) {
  const repo = tempRepo();
  ensureForeman(repo);
  writeFileSync(join(repo.foreman, "tasks.json"), JSON.stringify({ tasks: Object.entries(statuses).map(([id, s]) => task(id, s)) }));
  return repo;
}

function server(repo: Repo, role: Role = "orchestrator") {
  const term = fakeTerminal();
  const s: Server = { name: "foreman", version: "0", tools: ORCHESTRATOR_TOOLS, session: { role, repo, term: () => term } };
  const call = async (name: string, args: object = {}) => {
    const r = (await respond({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, s)) as { result?: { content: { text: string }[]; isError?: boolean }; error?: { message: string } };
    if (r.error) throw new Error(r.error.message);
    return { text: r.result!.content[0]!.text, isError: !!r.result!.isError };
  };
  const ok = async (name: string, args: object = {}) => {
    const r = await call(name, args);
    if (r.isError) throw new Error(r.text);
    return r.text;
  };
  // A worker without a socket gets each message as a file its tab is told to read.
  const received = () => term.sent.map((line) => readFileSync(line.match(/read (\S+) and act/)![1]!, "utf8"));
  const list = async () => ((await respond({ jsonrpc: "2.0", id: 1, method: "tools/list" }, s)) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name);
  return { term, call, ok, list, received };
}

// Quotes, backticks, a dollar sign and blank lines are what broke --body on the shell.
const LONG = [
  "## Context",
  "",
  'The worker said "don\'t block the main thread", and `swift test -j 3` hangs on $CI.',
  "",
  ...Array.from({ length: 40 }, (_, i) => `- Point ${i + 1}: keep \`Store.save()\` off the main actor, since 'it' writes $HOME/.cache > 1MB.`),
].join("\n");

test("the orchestrator gets every command it runs as a tool, and a worker gets none of them", async () => {
  const repo = crew();
  expect(await server(repo).list()).toEqual([
    "plan", "next", "spawn", "send", "own", "review", "feedback", "deliver", "sync", "teardown", "pause", "resume", "restart", "tidy", "unblock",
    "workers", "decisions", "accept", "reject", "propose", "adr", "ask", "answer", "note", "notes", "shots",
  ]);
  expect(await server(repo, "worker").list()).toEqual([]);
});

test("a long body survives the trip through foreman mcp over stdio", async () => {
  const repo = crew();
  const cli = join(import.meta.dir, "..", "src", "cli.ts");
  const env = { ...process.env, FOREMAN_ROLE: "orchestrator", FOREMAN_TASK: "" };
  const proc = Bun.spawn(["bun", cli, "mcp"], { cwd: repo.root, env, stdin: "pipe", stdout: "pipe" });
  proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } }) + "\n");
  proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "propose", arguments: { title: "Saves stay off the main thread", body: LONG } } }) + "\n");
  proc.stdin.end();
  const replies = (await new Response(proc.stdout).text()).trim().split("\n").map((l) => JSON.parse(l));
  expect(replies.find((r) => r.id === 2).result.content[0].text).toBe("proposed D1");
  expect(findDecision(repo, "D1").body).toBe(LONG);
});

test("propose keeps a long body exactly as written", async () => {
  const repo = crew();
  const { ok } = server(repo);
  expect(await ok("propose", { title: "Saves stay off the main thread", body: LONG, paths: "src/store/** docs/store.md" })).toBe("proposed D1");
  const d = findDecision(repo, "D1");
  expect(d.body).toBe(LONG);
  expect(d.paths).toEqual(["src/store/**", "docs/store.md"]);
  expect(d.by).toBe("orchestrator");
});

test("accept takes the rewritten body as text and tells the proposer", async () => {
  const repo = crew();
  propose(repo, { title: "draft", body: "draft body", paths: ["src/"], supersedes: [], by: "T1" });
  const { ok, received } = server(repo);
  expect(await ok("accept", { decision: "D1", title: "Saves stay off the main thread", body: LONG, supersedes: "3 7" })).toBe("accepted D1. Told: T1");
  const d = findDecision(repo, "D1");
  expect(d).toMatchObject({ status: "accepted", title: "Saves stay off the main thread", body: LONG, supersedes: [3, 7] });
  expect(received().join("\n")).toContain("D1");
});

test("a bad argument comes back as the tool's error, not a crash", async () => {
  const repo = crew();
  const { call } = server(repo);
  expect(await call("accept", { decision: "D1", supersedes: "ADR-3" })).toEqual({ text: 'supersedes takes ADR numbers, like "3 7", not "ADR-3"', isError: true });
  expect(await call("adr", { action: "rewrite" })).toEqual({ text: "action must be detect, init, write or index, not rewrite", isError: true });
  await expect(call("send", { task: "T1" })).rejects.toThrow("missing argument: message");
});

test("send reaches the worker and puts a blocked task back to running", async () => {
  const repo = crew({ T1: "blocked" });
  const { ok, received } = server(repo);
  expect(await ok("send", { task: "T1", message: LONG })).toBe("sent to T1 via typed");
  expect(received()).toEqual([`[foreman] ${LONG}\n`]);
  expect(findTask(repo, "T1").status).toBe("running");
});

test("send with a call records it against the task, for its PR", async () => {
  const repo = crew({ T1: "needs-decision" });
  appendEvent(repo, "T1", "needs-decision", "Should tags be case sensitive?");
  const { ok } = server(repo);
  expect(await ok("send", { task: "T1", message: "Lowercase them.", call: "Tags are lowercase, because search ignores case" })).toBe("sent to T1 via typed. The call shows in T1's PR");
  expect(callsFor(repo, "T1")).toMatchObject([{ question: "Should tags be case sensitive?", call: "Tags are lowercase, because search ignores case" }]);
});

test("send refuses a task whose worker has closed", async () => {
  const repo = crew({ T1: "blocked" });
  transition(repo, "T1", { type: "worker-closed" });
  const { call, term } = server(repo);
  expect(await call("send", { task: "T1", message: "Carry on.", call: "Skip it" })).toEqual({ text: "T1's worker has closed, so it can't read messages. Resume it first", isError: true });
  expect(term.sent).toEqual([]);
  expect(callsFor(repo, "T1")).toEqual([]);
});

test("own adds paths to a running task and tells its worker", async () => {
  const repo = crew({ T1: "blocked" });
  const { ok, received } = server(repo);
  expect(await ok("own", { task: "T1", paths: "docs/tags.md README.md" })).toBe("T1 now owns docs/tags.md README.md, and its worker has been told");
  expect(findTask(repo, "T1")).toMatchObject({ owns: ["src/", "docs/tags.md", "README.md"], status: "running" });
  expect(received().join("\n")).toContain("You now own `docs/tags.md`, `README.md` as well");
});

test("own refuses a path another unfinished task owns, naming that task", async () => {
  const repo = crew({ T1: "running", T2: "pr-open" });
  const { call, term } = server(repo);
  expect(await call("own", { task: "T1", paths: "docs/ src/tags.ts" })).toEqual({ text: "T2 owns src/tags.ts, so T1 can't have it until T2 finishes, or until you hand it over with own and from T2", isError: true });
  expect(findTask(repo, "T1").owns).toEqual(["src/"]);
  expect(term.sent).toEqual([]);
});

test("own ignores a finished task's paths, and refuses to give a finished task more", async () => {
  const repo = crew({ T1: "running", T2: "merged", T3: "torn-down" });
  const { ok, call } = server(repo);
  expect(await ok("own", { task: "T1", paths: "src/tags.ts" })).toContain("T1 now owns src/tags.ts");
  expect(await call("own", { task: "T2", paths: "docs/" })).toEqual({ text: "T2 is merged, so it can't take more paths", isError: true });
  expect((await call("own", { task: "T3", paths: "docs/" })).isError).toBe(true);
});

test("ask and answer record the question and the user's answer", async () => {
  const repo = crew();
  const { ok, call } = server(repo);
  expect(await ok("ask", { question: "Raise T1's budget to $8?", task: "T1" })).toBe("recorded Q1. Ask the user in your own words. It waits for their answer");
  await expect(call("answer", { question: "Q1" })).rejects.toThrow("missing argument: answer");
  expect(await ok("answer", { question: "Q1", answer: "tabs" })).toBe("recorded the user's answer to Q1");
  expect(loadQuestions(repo)[0]).toMatchObject({ id: "Q1", task: "T1", answer: "tabs" });
});

test("note sends the fact to running workers, and notes lists it", async () => {
  const repo = crew({ T1: "running", T2: "done" });
  const { ok, received } = server(repo);
  expect(await ok("note", { text: "swift test -j 3 deadlocks on main, use -j 1" })).toBe("added note 1. Told: T1, T2");
  expect(received()[0]).toContain("swift test -j 3 deadlocks on main");
  expect(await ok("notes")).toContain("swift test -j 3 deadlocks on main, use -j 1");
  expect(await ok("note", { remove: 1 })).toStartWith("removed note 1:");
  expect(await ok("notes")).toBe("no notes yet. Add one with the note tool");
});

test("the orchestrator can't change an autonomy setting, a budget or automerge", async () => {
  const repo = crew();
  const names = await server(repo).list();
  expect(names.filter((n) => /set_budget|automerge|autonomy|check_ins/.test(n))).toEqual([]);
  expect(names).toContain("workers");
});

test("spawn takes the brief as text and starts the worker with it", async () => {
  const repo = crew({});
  const { ok, term } = server(repo);
  const brief = `## Intent\n"Add tags", the user said.\n\n## Spec\n${LONG}\n`;
  expect(await ok("spawn", { task: "T5", title: "feat: add tags", brief, owns: "src/tags/ docs/tags.md" })).toStartWith("spawned T5:");
  const t = findTask(repo, "T5");
  expect(t.owns).toEqual(["src/tags/", "docs/tags.md"]);
  expect(readFileSync(join(repo.foreman, "tasks", "T5", "brief.md"), "utf8")).toEndWith(brief);
  expect(term.labels).toEqual(["W1 · T5: add tags"]);
});

const askRules = (repo: Repo, permissions: object) => {
  mkdirSync(join(repo.root, ".claude"), { recursive: true });
  writeFileSync(join(repo.root, ".claude", "settings.local.json"), JSON.stringify({ permissions }));
};

describe("owned paths the user's permissions ask about or refuse", () => {
  test("spawning a task that owns project.yml warns, and status lists it under Needs you until unblock", async () => {
    const repo = crew({});
    askRules(repo, { ask: ["Edit(project.yml)"] });
    const { ok } = server(repo);
    const out = await ok("spawn", { task: "T5", title: "feat: add tags", brief: "## Intent\nx\n\n## Spec\ny\n", owns: "project.yml src/tags/" });
    expect(out).toContain("T5 owns `project.yml`, and `Edit(project.yml)` in .claude/settings.local.json makes its worker ask before every edit to it");
    expect(out).toContain("Ask the user now, as a question");
    expect(out).not.toContain("src/tags/`");
    const status = statusText(repo, PLAIN);
    expect(status).toMatch(/Needs you[\s\S]*T5[\s\S]*will ask for a permission/);
    expect(status).toContain("will be asked before editing `project.yml`");
    expect(await ok("unblock", { task: "T5" })).toContain("closed:");
    expect(statusText(repo, PLAIN)).not.toContain("Needs you");
  });

  test("a deny rule says the worker can never edit the path", async () => {
    const repo = crew({});
    askRules(repo, { deny: ["Edit(project.yml)"] });
    const { ok } = server(repo);
    const out = await ok("spawn", { task: "T5", title: "feat: add tags", brief: "## Intent\nx\n\n## Spec\ny\n", owns: "project.yml" });
    expect(out).toContain("so its worker can never edit it. Give that change to the user or drop it from the task.");
    expect(statusText(repo, PLAIN)).toContain("can never edit `project.yml`");
  });

  test("next warns about the paths each planned task starts with", async () => {
    const repo = crew({});
    askRules(repo, { ask: ["Edit(src/T1/**)"] });
    const { ok } = server(repo);
    await ok("plan", { text: PLAN_TEXT });
    await ok("plan", { approve: true });
    const out = await ok("next");
    expect(out).toContain("spawned T1:");
    expect(out).toContain("T1 owns `src/T1/`, and `Edit(src/T1/**)` in .claude/settings.local.json");
  });

  test("own warns about the added path only", async () => {
    const repo = crew();
    askRules(repo, { ask: ["Edit(Package.swift)"] });
    const { ok } = server(repo);
    const out = await ok("own", { task: "T1", paths: "Package.swift docs/a.md" });
    expect(out).toStartWith("T1 now owns Package.swift docs/a.md, and its worker has been told\n");
    expect(out).toContain("T1 owns `Package.swift`");
    expect(out).not.toContain("docs/a.md`");
  });

  test("a path no rule matches adds nothing to the result", async () => {
    const repo = crew();
    askRules(repo, { ask: ["Edit(project.yml)"] });
    const { ok } = server(repo);
    expect(await ok("own", { task: "T1", paths: "docs/a.md" })).toBe("T1 now owns docs/a.md, and its worker has been told");
  });
});

test("spawn refuses an id that would write outside the task folders", async () => {
  const repo = crew({});
  const { call } = server(repo);
  expect(await call("spawn", { task: "../x", title: "feat: x", brief: "## Intent\n\n## Spec\n", owns: "src/" })).toEqual({ text: "task id must be letters, digits and dashes: ../x", isError: true });
});

const planTask = (id: string, title: string, deps = "none") => `## ${id}: ${title}\n- Owns: src/${id}/\n- Depends on: ${deps}\n\n### Intent\n"${title}", the user said.\n\n### Spec\nBuild it.\n`;
const PLAN_TEXT = `# Plan: Tags\nDeadline: Friday\n\n${planTask("T1", "feat: add tags")}\n${planTask("T2", "feat: filter by tag", "T1")}`;

test("plan takes the whole plan as text, saves plan.md and stores it as a draft", async () => {
  const repo = crew({});
  const { ok } = server(repo);
  expect(await ok("plan", { text: PLAN_TEXT })).toContain("Saved as a draft in .foreman/plan.md");
  expect(readFileSync(join(repo.foreman, "plan.md"), "utf8")).toBe(PLAN_TEXT);
  expect(loadPlan(repo)!.tasks.map((t) => t.id)).toEqual(["T1", "T2"]);
  expect(await ok("plan", { approve: true })).toStartWith("approved: Tags.");
  expect(await ok("plan")).toContain("approved ");
});

test("plan with tasks replaces one task and adds another, keeping the rest of plan.md", async () => {
  const repo = crew({});
  const { ok, call } = server(repo);
  await ok("plan", { text: PLAN_TEXT });
  await ok("plan", { approve: true });
  const startedAt = loadPlan(repo)!.startedAt;
  expect(startedAt).toBe(loadPlan(repo)!.approvedAt);
  await ok("workers", { count: 2 });
  writeFileSync(planPath(repo), JSON.stringify({ ...loadPlan(repo), budgetResetAt: "2026-11-25T12:00:00.000Z" }));
  await ok("plan", { tasks: `${planTask("T2", "feat: filter notes by tag", "T1")}\n${planTask("T3", "docs: explain tags", "T1")}` });
  const md = readFileSync(join(repo.foreman, "plan.md"), "utf8");
  expect(md).toStartWith("# Plan: Tags\nDeadline: Friday\n\n## T1: feat: add tags");
  expect(md).not.toContain("## T2: feat: filter by tag\n");
  const p = loadPlan(repo)!;
  expect(p.tasks.map((t) => `${t.id}: ${t.title}`)).toEqual(["T1: feat: add tags", "T2: feat: filter notes by tag", "T3: docs: explain tags"]);
  expect(p.approvedAt).toBeUndefined();
  expect(p.maxWorkers).toBe(2);
  expect(p.startedAt).toBe(startedAt);
  expect(p.budgetResetAt).toBe("2026-11-25T12:00:00.000Z");
  await ok("plan", { approve: true });
  expect(loadPlan(repo)!.startedAt).toBe(startedAt);
  expect(readFileSync(join(repo.foreman, "plan", "T2.md"), "utf8")).toContain('"feat: filter notes by tag", the user said.');
  expect((await call("plan", { tasks: "Make T2 smaller" })).text).toStartWith("tasks takes only task sections");
  expect((await call("plan", { tasks: planTask("T4", "feat: x", "T9") })).text).toBe("problem: T4 depends on T9, which isn't in the plan");
});

test("plan with tasks needs a plan to change", async () => {
  const repo = crew({});
  expect((await server(repo).call("plan", { tasks: planTask("T1", "feat: add tags") })).text).toBe("no plan to change. Give the whole plan as text first");
});

test("workers refuses a count below 1", async () => {
  const repo = crew();
  const { call } = server(repo);
  expect((await call("workers", { count: 0 })).text).toBe("count must be 1 or more");
});

test("the orchestrator is allowed its tools by name, and no foreman command", () => {
  const allowed = toolServer("orchestrator").tools;
  expect(allowed).toContain("accept");
  expect(allowed).toContain("spawn");
  expect(allowed).toContain("status");
  expect(allowed).not.toContain("report");
  expect(allowed).toContain("watch");
});
