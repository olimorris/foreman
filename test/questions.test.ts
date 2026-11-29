import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { accept, reject } from "../src/decisions.ts";
import { appendEvent } from "../src/events.ts";
import { findDecision, propose } from "../src/ledger.ts";
import { answer, ask, callsFor, loadQuestions, openQuestions, recordCall, waitingLines, type Question } from "../src/questions.ts";
import { withTasks, type Task } from "../src/state.ts";
import { gather } from "../src/summary.ts";
import { respond, type Server } from "../src/mcp.ts";
import { TOOLS } from "../src/tools/index.ts";
import type { Role } from "../src/tools/tool.ts";
import { fakeTerminal, tempRepo } from "./helpers.ts";

const task = (id: string, owns: string[]): Task => ({
  id, status: "running", owns, branch: `foreman/${id}`, base: "main", worktree: `/w/${id}`, socket: "/nonexistent.sock",
  tab: { session: "s", window: `w-${id}`, pane: `b-${id}` }, createdAt: "",
});

test("ids count up, and an answer closes the open question", () => {
  const repo = tempRepo();
  expect(ask(repo, { question: "Raise the plan's budget to $60?" }).id).toBe("Q1");
  expect(ask(repo, { question: "Discard T2's unmerged work?", call: "keep it", task: "T2" }).id).toBe("Q2");
  answer(repo, "Q1", "yes, $60");
  expect(loadQuestions(repo)).toHaveLength(2);
  expect(openQuestions(repo).map((q) => q.id)).toEqual(["Q2"]);
  expect(loadQuestions(repo)[0]).toMatchObject({ answer: "yes, $60", by: "user" });
  expect(() => answer(repo, "Q1", "no")).toThrow("already answered");
  expect(() => answer(repo, "Q2", " ")).toThrow("needs the user's answer");
  expect(() => answer(repo, "Q9", "x")).toThrow("no question Q9");
});

test("a call Foreman makes for a worker records the question the worker last reported", () => {
  const repo = tempRepo();
  appendEvent(repo, "T1", "needs-decision", "Should tags be case sensitive?");
  recordCall(repo, "T1", "Lowercase them, because search ignores case");
  recordCall(repo, "T2", "Skip the flaky export test");
  expect(callsFor(repo, "T1")).toMatchObject([{ id: "Q1", task: "T1", question: "Should tags be case sensitive?", call: "Lowercase them, because search ignores case", by: "foreman" }]);
  expect(callsFor(repo, "T2")[0]!.question).toBe("");
  expect(openQuestions(repo)).toEqual([]);
  expect(() => recordCall(repo, "T1", " ")).toThrow("needs the decision you made");
});

test("Foreman accepting a worker's proposal marks it as Foreman's call, and the user can overrule it", () => {
  const repo = tempRepo();
  withTasks(repo, (ts) => ts.push(task("T1", ["src/export/"]), task("T2", ["src/export/Codec.swift"]), task("T3", ["src/ui/"])));
  propose(repo, { title: "Exports are H.264", body: "Why.", paths: ["src/export/**"], supersedes: [], by: "T1" });
  const term = fakeTerminal();
  accept(repo, "D1", {}, term);
  expect(findDecision(repo, "D1").decidedBy).toBe("foreman");
  expect(gather(repo, undefined).away).toMatchObject([{ decision: { id: "D1" } }]);

  const r = reject(repo, "D1", "the user wants HEVC", term);
  expect(r.sent).toEqual(["T1", "T2"]);
  expect(findDecision(repo, "D1").status).toBe("rejected");
  expect(gather(repo, undefined).away).toEqual([]);
});

test("a decision the user settled isn't Foreman's call", () => {
  const repo = tempRepo();
  propose(repo, { title: "Tags are lowercase", body: "Why.", paths: [], supersedes: [], by: "orchestrator" });
  propose(repo, { title: "Push to main directly", body: "Breaks a never rule.", paths: [], supersedes: [], by: "T1" });
  ask(repo, { question: "T1 wants to push to main, which your never list forbids. Allow it?", decision: "D2" });
  accept(repo, "D1", {}, fakeTerminal());
  accept(repo, "D2", {}, fakeTerminal());
  expect(findDecision(repo, "D1").decidedBy).toBeUndefined();
  expect(findDecision(repo, "D2").decidedBy).toBeUndefined();
  expect(loadQuestions(repo)[0]).toMatchObject({ by: "user", answer: "accepted D2" });
  expect(() => reject(repo, "D2", "changed my mind", fakeTerminal())).toThrow("already accepted");
  expect(() => ask(repo, { question: "Tabs?", decision: "D2" })).toThrow("isn't waiting for a decision");
});

test("status lists each question waiting on the user, with no countdown", () => {
  const q = (id: string, extra: Partial<Question> = {}): Question => ({ id, question: "Raise the budget to $60?", askedAt: "2026-01-01T01:00:00Z", ...extra });
  expect(waitingLines([q("Q1", { task: "T1", decision: "D4", call: "yes." }), q("Q2"), q("Q3", { answeredAt: "x" })])).toEqual([
    "Q1 (T1, D4): Raise the budget to $60? Foreman suggests: yes.",
    "Q2: Raise the budget to $60?",
  ]);
});

test("only the orchestrator records questions, and foreman status lists them", async () => {
  const repo = tempRepo();
  const call = async (role: Role, name: string, args: object) => {
    const server: Server = { name: "foreman", version: "0", tools: TOOLS, session: { role, repo, term: () => fakeTerminal() } };
    const r = (await respond({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, server)) as { result?: { content: { text: string }[] }; error?: { message: string } };
    return r.result?.content[0]!.text ?? r.error!.message;
  };
  expect(await call("worker", "ask", { question: "Raise the budget?" })).toBe("unknown tool: ask");
  expect(loadQuestions(repo)).toEqual([]);
  expect(await call("orchestrator", "ask", { question: "Raise the budget?" })).toBe("recorded Q1. Ask the user in your own words. It waits for their answer");
  const status = Bun.spawnSync(["bun", join(import.meta.dir, "..", "src", "cli.ts"), "status"], { cwd: repo.root, env: { ...process.env, FOREMAN_TASK: "", NO_COLOR: "1" } });
  expect(status.stdout.toString()).toContain("Questions waiting on you\n  Q1: Raise the budget?");
  expect(await call("orchestrator", "answer", { question: "Q1", answer: "yes" })).toBe("recorded the user's answer to Q1");
});

test("questions recorded before ids lost their dash still count, and answer finds them in either form", () => {
  const repo = tempRepo();
  mkdirSync(repo.foreman, { recursive: true });
  const old = (n: number) => JSON.stringify({ id: `Q-${n}`, question: `Old ${n}?`, askedAt: "" });
  writeFileSync(join(repo.foreman, "questions.jsonl"), `${old(2)}\n${old(3)}\n`);
  expect(ask(repo, { question: "New?" }).id).toBe("Q4");
  expect(answer(repo, "Q3", "yes").id).toBe("Q-3");
  expect(answer(repo, "Q-2", "no").id).toBe("Q-2");
  expect(answer(repo, "Q-4", "maybe").id).toBe("Q4");
  expect(() => answer(repo, "Q3", "again")).toThrow("Q-3 is already answered");
  expect(openQuestions(repo)).toEqual([]);
});

test("a question about an old decision given without its dash is settled when the decision is accepted", () => {
  const repo = tempRepo();
  mkdirSync(join(repo.foreman, "decisions"), { recursive: true });
  writeFileSync(join(repo.foreman, "decisions", "ledger.json"), JSON.stringify({ decisions: [{ id: "D-51", title: "Old", body: "Why.", paths: [], supersedes: [], status: "proposed", by: "orchestrator", createdAt: "" }] }));
  expect(ask(repo, { question: "Accept D51?", decision: "D51" }).decision).toBe("D-51");
  accept(repo, "D51", {}, fakeTerminal());
  expect(loadQuestions(repo)[0]).toMatchObject({ by: "user", answer: "accepted D-51" });
});
