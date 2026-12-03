import { expect, test } from "bun:test";
import { forTerminal, renderSummary, reviewOrder, type Ready } from "../src/summary.ts";
import { parsePlan } from "../src/plan.ts";
import type { Task } from "../src/state.ts";
import type { Verdict } from "../src/review.ts";

const task = (id: string, pr: number): Task => ({ id, status: "pr-open", branch: `foreman/${id}`, base: "main", worktree: "/w", owns: [], socket: "/s", createdAt: "", pr });
const verdict = (risk: Verdict["risk"], risk_note = ""): Verdict => ({ verdict: "approve", summary: "ok", issues: [], risk, risk_note, decisions_touched: [] });
const ready = (id: string, pr: number, risk: Verdict["risk"], blocks: string[] = [], extra: Partial<Ready> = {}): Ready =>
  ({ task: task(id, pr), title: `feat: ${id}`, verdict: verdict(risk), blocks, ...extra });

test("PRs others wait on come first, then riskier ones", () => {
  const order = reviewOrder([ready("T4", 4, "low"), ready("T3", 3, "high"), ready("T1", 1, "low", ["T2"]), ready("T5", 5, "medium")]);
  expect(order.map((r) => r.task.id)).toEqual(["T1", "T3", "T5", "T4"]);
});

test("the summary says why each PR is where it is, how to test it and what to check", () => {
  const md = renderSummary({
    title: "Notes", merged: ["T0"], calls: ["Search runs on Enter."],
    away: [
      { decision: { id: "D3", title: "Exports keep the original audio", body: "", paths: [], supersedes: [], status: "accepted", by: "T1", createdAt: "", decidedBy: "foreman" } },
      { question: { id: "Q1", question: "Should tags be case sensitive?", call: "Lowercase them.", task: "T3", askedAt: "", by: "foreman" } },
    ],
    asking: [{ id: "Q4", question: "Which icon goes on the tag chip?", call: "a hash", task: "T6", askedAt: "" }],
    cut: ["JSON download, to make the deadline."], spent: 14.2, limit: 40,
    open: [{ id: "D2", title: "Tag names are lowercase", body: "", paths: [], supersedes: [], status: "proposed", by: "T3", createdAt: "" }],
    unfinished: [{ id: "T6", title: "feat: dark mode", reason: "blocked" }],
    ready: [
      ready("T3", 4, "medium", [], { done: { at: "", type: "done", test: ["Select work on the list. Only work notes show."] } }),
      ready("T1", 2, "low", ["T2", "T3"], { done: { at: "", type: "done", test: ["Open a note. Its tags show under the body."], assumptions: ["Tags can't be edited in the app."] } }),
    ],
  });
  expect(md).toContain("2 PR(s) ready, $14.20 spent of $40.00. 1 task(s) not finished.");
  expect(md).toContain("1. **#2 feat: T1** (T1) - T2 and T3 wait for this, so it goes first\n   - Test:\n     - Open a note. Its tags show under the body.\n   - Check: Tags can't be edited in the app.\n   - Risk: low");
  expect(md).toContain("2. **#4 feat: T3** (T3) - risk medium, so review it early");
  expect(md).toContain("- **feat: dark mode** (T6): blocked");
  expect(md).toContain("## Calls Foreman made for you\n\n- Search runs on Enter.");
  expect(md).toContain("## Calls Foreman made during the run\n\n- T1: Foreman accepted D3, Exports keep the original audio. To undo it, comment on T1's PR or tell Foreman to overrule D3.\n- T3: Should tags be case sensitive? Foreman's call: Lowercase them.");
  expect(md).toContain("- Q4 (T6): Which icon goes on the tag chip? Waiting for your answer.\n- D2: Tag names are lowercase. Proposed by T3 and not decided yet.\n- Out of scope: JSON download, to make the deadline.");
});

test("the plan's head carries the calls and what's out of scope", () => {
  const p = parsePlan("# Plan: Notes\nDeadline: Friday\nCalls:\n- Search runs on Enter.\n- Footer counts all notes.\nOut of scope:\n- JSON download\n\n## T1: feat: a\n- Owns: x\n\n### Intent\ni\n\n### Spec\ns\n");
  expect(p.calls).toEqual(["Search runs on Enter.", "Footer counts all notes."]);
  expect(p.cut).toEqual(["JSON download"]);
  expect(p.deadline).toBe("Friday");
});

test("a plan written before the rename still reads its Cut list", () => {
  expect(parsePlan("# Plan: Notes\nCut:\n- JSON download\n\n## T1: feat: a\n- Owns: x\n").cut).toEqual(["JSON download"]);
});

test("the terminal copy shows headings, bold and code as colour instead of Markdown marks", () => {
  expect(forTerminal("# Run summary: Notes\n1. **#2 add tags** (T1)\n- Run `foreman budget`")).toBe(
    "\x1b[1;33mRun summary: Notes\x1b[0m\n1. \x1b[1m#2 add tags\x1b[0m (T1)\n- Run \x1b[36mforeman budget\x1b[0m",
  );
});

test("the summary lists why the merge gate holds a PR, and counts the held ones", () => {
  const md = renderSummary({
    title: "Notes", merged: [], calls: [], away: [], asking: [], cut: [], spent: 1, open: [], unfinished: [],
    ready: [ready("T1", 2, "low", [], { gate: ["held: check test is pending", "held: required check lint hasn't run on it"] }), ready("T2", 3, "low")],
  });
  expect(md).toContain("2 PR(s) ready, $1.00 spent. 1 held, so Foreman won't merge it.");
  expect(md).toContain("   - Held: check test is pending\n   - Held: required check lint hasn't run on it\n   - Risk: low");
});

test("the summary lists the PRs the merge quota held, and says why", () => {
  const md = renderSummary({
    title: "Notes", merged: [], calls: [], away: [], asking: [], cut: [], open: [], unfinished: [], spent: 1,
    ready: [ready("T1", 7, "low", [], { gate: ["held: quota reached: Foreman already merged 3 in this run (perRun is 3)"], quota: true }), ready("T2", 8, "low")],
  });
  expect(md).toContain("## Held by the merge quota");
  expect(md).toContain("#7 feat: T1 (T1) wait");
  expect(md).not.toContain("feat: T2 (T2) wait");
  expect(md).toContain("   - Held: quota reached: Foreman already merged 3 in this run (perRun is 3)");
  expect(renderSummary({ title: "x", merged: [], calls: [], away: [], asking: [], cut: [], open: [], unfinished: [], spent: 0, ready: [ready("T2", 8, "low")] })).not.toContain("merge quota");
});
