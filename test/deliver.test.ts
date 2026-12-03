import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { breakingText, deliver, renderPacket, section, type Delivery } from "../src/deliver.ts";
import type { Repo } from "../src/paths.ts";
import { appendEvent, readEvents, readRunLog } from "../src/events.ts";
import { transition } from "../src/lifecycle.ts";
import { saveConfig } from "../src/config.ts";
import { accept, reject } from "../src/decisions.ts";
import { propose } from "../src/ledger.ts";
import { recordCall } from "../src/questions.ts";
import { must } from "../src/exec.ts";
import { savePlan } from "../src/plan.ts";
import type { Verdict } from "../src/rounds.ts";
import { spawn } from "../src/spawn.ts";
import { findTask } from "../src/state.ts";
import { sync } from "../src/sync.ts";
import { teardown } from "../src/teardown.ts";
import { fakeTerminal, tempRepo, writeRound, updateTask } from "./helpers.ts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";

process.env.CLAUDE_CONFIG_DIR = mkdtempSync(join(tmpdir(), "foreman-claude-"));
writeFileSync(join(process.env.CLAUDE_CONFIG_DIR, ".claude.json"), "{}");

const approve: Verdict = { verdict: "approve", summary: "Matches the intent.", issues: [], risk: "low", risk_note: "Copy change only.", decisions_touched: [] };
const noProbes = { fetch: () => {}, prState: () => undefined, prBase: () => undefined, setPrBase: () => false };

function setup(ids: string[]) {
  const repo = tempRepo();
  const term = fakeTerminal();
  for (const id of ids) {
    const brief = join(repo.root, "..", `brief-${id}-${Date.now()}.md`);
    writeFileSync(brief, `## Intent\n\nGreet in ${id}.\n\n## Spec\n\nWrite ${id}.txt.\n`);
    spawn(repo, { id, brief, owns: [`${id}.txt`], base: "main", session: "s" }, term);
  }
  const commit = (id: string) => {
    const wt = findTask(repo, id).worktree;
    writeFileSync(join(wt, `${id}.txt`), "hi\n");
    must(["git", "-C", wt, "add", "."]);
    must(["git", "-C", wt, "commit", "-qm", `add ${id}`]);
  };
  return { repo, term, commit };
}

test("section reads one Markdown section", () => {
  expect(section("# T\n\n## Intent\n\nDo it.\n\n## Spec\n\nHow.\n", "Intent")).toBe("Do it.");
  expect(section("## Spec\nx\n", "Intent")).toBe("");
});

test("the packet carries intent, change, screenshots, verdict and risk", () => {
  const { repo } = setup(["T1"]);
  const md = renderPacket({
    task: findTask(repo, "T1"), intent: "Greet.", doneNote: "Added a greeting", test: ["Open the app. It says hi."], assumptions: ["Hi, not hello."], stat: "1 file changed", verdict: approve, round: 2,
    decisions: ["D1 Notes carry tags (accepted)"], shots: [{ name: "home", before: "https://x/b.png", after: "https://x/a.png" }],
    models: { worker: ["claude-opus-5-5", "claude-sonnet-5-5"], reviewer: ["claude-opus-5-5"] },
  });
  expect(md).toContain("Worker: Opus 5.5 and Sonnet 5.5. Reviewer: Opus 5.5.");
  expect(md).toContain("checked the diff and before and after screenshots against the intent above. It approved in round 2: Matches the intent.");
  expect(md).toContain("## Description\n\nGreet.");
  expect(md).toContain("## How to test\n\n1. Open the app. It says hi.");
  expect(md).toContain("## Assumptions\n\n- Hi, not hello.");
  expect(md).toContain("- D1 Notes carry tags (accepted)");
  expect(md).toContain('| home | <img src="https://x/b.png" width="400"> | <img src="https://x/a.png" width="400"> |');
  expect(md).toContain("**low**: Copy change only.");
  expect(md).toContain("AI made this PR.");
});

test("the AI Usage line says AI made the PR and never who merges it", () => {
  const { repo } = setup(["T1"]);
  const packet = (verdict: Verdict) => renderPacket({ task: findTask(repo, "T1"), intent: "Greet.", stat: "", verdict, round: 1, decisions: [], shots: [], models: { worker: [], reviewer: [] } });
  for (const risk of ["low", "medium", "high"] as const) expect(packet({ ...approve, risk })).toContain("## AI Usage\n\nAI made this PR.\n\n**Tools and models used:**");
  expect(packet(approve)).not.toMatch(/merges it/);
});

test("deliver writes the same line at every autonomy.merging.maxRisk and with a protected path", () => {
  const { repo, commit } = setup(["T1"]);
  commit("T1");
  writeRound(repo, "T1", 1, { verdict: approve });
  updateTask(repo, "T1", { reviews: 1 });
  const usage = () => readFileSync(deliver(repo, "T1", { dryRun: true, title: "feat: greet" }).packet, "utf8");
  expect(usage()).toContain("AI made this PR.");
  saveConfig(repo, { autonomy: { merging: { maxRisk: "high" } } });
  expect(usage()).toContain("AI made this PR.");
  saveConfig(repo, { rules: { protect: ["*.txt"] } });
  expect(usage()).toContain("AI made this PR.");
  expect(usage()).not.toMatch(/merges it/);
});

test("deliver refuses until the latest review approves, then writes the packet", () => {
  const { repo, commit } = setup(["T1"]);
  commit("T1");
  expect(() => deliver(repo, "T1", { dryRun: true })).toThrow("no finished review");
  writeRound(repo, "T1", 1, { verdict: { ...approve, verdict: "changes" } });
  updateTask(repo, "T1", { reviews: 1 });
  expect(() => deliver(repo, "T1", { dryRun: true })).toThrow("asked for changes");
  writeRound(repo, "T1", 1, { verdict: approve });
  appendEvent(repo, "T1", "done", "Greets in T1");
  expect(() => deliver(repo, "T1")).toThrow("conventional commits");
  const r = deliver(repo, "T1", { title: "feat: greet in T1" });
  expect(r.note).toContain("no origin remote");
  const md = readFileSync(r.packet, "utf8");
  expect(md).toContain("Greet in T1.");
  expect(md).toContain("Greets in T1");
  expect(md).toContain("T1.txt");
});

test("the PR's Decisions section lists the calls Foreman made on the task, and only that task", () => {
  const { repo, term, commit } = setup(["T1", "T2"]);
  commit("T1");
  propose(repo, { title: "Greetings are lowercase", body: "Why.", paths: [], supersedes: [], by: "T1" });
  propose(repo, { title: "Greetings end with a full stop", body: "Why.", paths: [], supersedes: [], by: "orchestrator" });
  accept(repo, "D1", {}, term);
  accept(repo, "D2", {}, term);
  appendEvent(repo, "T1", "needs-decision", "Should the greeting rhyme?");
  recordCall(repo, "T1", "No rhyme, because the brief asks for plain text");
  recordCall(repo, "T2", "Greet in French");
  writeRound(repo, "T1", 1, { verdict: { ...approve, decisions_touched: ["D2"] } });
  updateTask(repo, "T1", { reviews: 1 });
  const md = readFileSync(deliver(repo, "T1", { title: "feat: greet in T1" }).packet, "utf8");
  expect(section(md, "Decisions")).toBe([
    "- D2 Greetings end with a full stop (accepted)",
    "- D1 Greetings are lowercase (accepted by Foreman)",
    '- Foreman\'s call on "Should the greeting rhyme?": No rhyme, because the brief asks for plain text',
    "",
    "Foreman made the calls marked as its own while it built this, without stopping to ask. Approving this PR agrees with them. To change one, comment on this PR.",
  ].join("\n"));
});

test("the PR lists the files outside the task's owned paths, and a proposal Foreman rejected", () => {
  const { repo, term, commit } = setup(["T1"]);
  commit("T1");
  writeRound(repo, "T1", 1, { verdict: approve });
  updateTask(repo, "T1", { reviews: 1 });
  propose(repo, { title: "Greetings rhyme", body: "Why.", paths: [], supersedes: [], by: "T1" });
  reject(repo, "D1", "not asked for", term);
  const packet = () => readFileSync(deliver(repo, "T1", { title: "feat: greet in T1" }).packet, "utf8");
  expect(packet()).not.toContain("## Outside the brief");
  expect(section(packet(), "Decisions")).toContain("- D1 Greetings rhyme (rejected by Foreman)");
  updateTask(repo, "T1", { owns: ["docs/"] });
  expect(section(packet(), "Outside the brief")).toBe("These files are outside the task's owned paths, so Foreman won't merge this PR:\n\n- `T1.txt`");
  updateTask(repo, "T1", { owns: ["docs/", "T1.txt"] });
  expect(packet()).not.toContain("## Outside the brief");
});

test("a PR whose changed files can't be listed says so", () => {
  const { repo } = setup(["T1"]);
  const md = renderPacket({ task: findTask(repo, "T1"), intent: "Greet.", stat: "", verdict: approve, round: 1, decisions: [], outside: "unreadable", shots: [], models: { worker: [], reviewer: [] } });
  expect(section(md, "Outside the brief")).toContain("couldn't list the changed files");
});

test("a PR with no decisions says so", () => {
  const { repo } = setup(["T1"]);
  const md = renderPacket({ task: findTask(repo, "T1"), intent: "Greet.", stat: "", verdict: approve, round: 1, decisions: [], shots: [], models: { worker: [], reviewer: [] } });
  expect(section(md, "Decisions")).toBe("None.");
});

test("sync marks a merged task, asks the others to rebase once, and teardown accepts the merge", () => {
  const { repo, term, commit } = setup(["T1", "T2", "T3"]);
  commit("T1");
  commit("T2");
  expect(sync(repo, "main", term, noProbes)).toMatchObject({ merged: [], asked: [] });

  must(["git", "-C", repo.root, "merge", "-q", "--no-ff", "-m", "merge T1", "foreman/T1"]);
  const r = sync(repo, "main", term, noProbes);
  expect(r.merged).toEqual(["T1"]);
  expect(r.asked.sort()).toEqual(["T2", "T3"]);
  expect(findTask(repo, "T1")).toMatchObject({ status: "merged" });
  const inbox = term.sent.join("\n");
  expect(inbox).toContain("Foreman message waiting");
  expect(sync(repo, "main", term, noProbes).asked).toEqual([]);

  expect(teardown(repo, "T1", false, term).removed).toBe(true);
});

test("a task that rebased before its first commit isn't taken as merged", () => {
  const { repo, term } = setup(["T1"]);
  writeFileSync(join(repo.root, "main.txt"), "moved\n");
  must(["git", "-C", repo.root, "add", "."]);
  must(["git", "-C", repo.root, "commit", "-qm", "main moves"]);
  must(["git", "-C", findTask(repo, "T1").worktree, "rebase", "-q", "main"]);
  expect(sync(repo, "main", term, noProbes).merged).toEqual([]);
  expect(findTask(repo, "T1").mergedAt).toBeUndefined();
});

test("a task that rebased onto another task's merge commit before its first commit isn't taken as merged", () => {
  const { repo, term, commit } = setup(["T1", "T2"]);
  commit("T1");
  must(["git", "-C", repo.root, "merge", "-q", "--no-ff", "-m", "merge T1", "foreman/T1"]);
  must(["git", "-C", findTask(repo, "T2").worktree, "rebase", "-q", "main"]);
  expect(sync(repo, "main", term, noProbes).merged).toEqual(["T1"]);
});

test("a task fast-forwarded into the base is taken as merged", () => {
  const { repo, term, commit } = setup(["T1"]);
  commit("T1");
  must(["git", "-C", repo.root, "merge", "-q", "--ff-only", "foreman/T1"]);
  expect(sync(repo, "main", term, noProbes).merged).toEqual(["T1"]);
});

test("sync trusts a merged PR even when the branch was squashed", () => {
  const { repo, term, commit } = setup(["T1"]);
  commit("T1");
  updateTask(repo, "T1", { pr: 7 });
  const r = sync(repo, "main", term, { ...noProbes, prState: (n) => (n === 7 ? "MERGED" : undefined) });
  expect(r.merged).toEqual(["T1"]);
  expect(readEvents(repo, "T1")).toEqual([]);
});


describe("a pull-request skill's draft", () => {
  const draft = { title: "feat: greet people in T1", description: "## Summary\n\nT1 says hi.\n\n## Why\n\nIt was rude." };

  function approved(verdict: Verdict) {
    const { repo, commit } = setup(["T1"]);
    commit("T1");
    writeRound(repo, "T1", 1, { verdict });
    updateTask(repo, "T1", { reviews: 1 });
    appendEvent(repo, "T1", "done", "Greets in T1", { test: ["Open T1.txt. It says hi."], assumptions: ["Hi, not hello."] });
    return repo;
  }

  test("writes the PR's title and opening, and Foreman's own sections follow it", () => {
    const r = deliver(approved({ ...approve, decisions_touched: [], pr: draft }), "T1", { dryRun: true });
    expect(r.title).toBe("feat: greet people in T1");
    const md = readFileSync(r.packet, "utf8");
    expect(md).toStartWith("## Summary\n\nT1 says hi.\n\n## Why\n\nIt was rude.\n\n## Intent\n\nGreet in T1.\n");
    expect(md).not.toContain("## Description");
    expect(md).not.toContain("## How to test");
    for (const part of ["## Assumptions\n\n- Hi, not hello.", "## Decisions", "## AI Usage", "It approved in round 1: Matches the intent.", "## Screenshots", "## Risk\n\n**low**: Copy change only."]) expect(md).toContain(part);
  });

  test("says on its own line whether the change is breaking, and why when it is", () => {
    expect(breakingText({ breaking: false })).toBe("**Breaking change:** no.");
    expect(breakingText({ breaking: true, breaking_note: "Renames the --plan flag with no alias." })).toBe("**Breaking change:** yes. Renames the --plan flag with no alias. Foreman won't merge it, so it waits for you.");
    expect(breakingText({})).toBe("**Breaking change:** not judged, as the reviewer's verdict predates the question.");
    const md = readFileSync(deliver(approved({ ...approve, breaking: true, breaking_note: "drops a config key", pr: draft }), "T1", { dryRun: true }).packet, "utf8");
    expect(md).toContain("## Risk\n\n**low**: Copy change only.\n\n**Breaking change:** yes. Drops a config key. Foreman won't merge it, so it waits for you.\n");
  });

  test("gives way to --title, and to the task's title when it isn't a conventional commit", () => {
    expect(deliver(approved({ ...approve, pr: draft }), "T1", { dryRun: true, title: "fix: mine" }).title).toBe("fix: mine");
    const repo = approved({ ...approve, pr: { ...draft, title: "Greet people" } });
    updateTask(repo, "T1", { title: "feat: greet in T1" });
    const r = deliver(repo, "T1", { dryRun: true });
    expect(r.title).toBe("feat: greet in T1");
    expect(r.note).toContain(`The pull-request skill's title "Greet people" isn't a conventional commit`);
  });

  test("without one, the packet is Foreman's own", () => {
    const r = deliver(approved(approve), "T1", { dryRun: true, title: "feat: greet in T1" });
    const md = readFileSync(r.packet, "utf8");
    expect(md).toStartWith("## Description\n\nGreet in T1.");
    expect(md).toContain("## How to test\n\n1. Open T1.txt. It says hi.");
  });
});

// Bun finds commands on the PATH it started with, so a fake gh only takes effect in a child bun.
function deliverWithFakeGh(repo: Repo, bin: string): Delivery {
  const script = `import { deliver } from "${join(import.meta.dir, "../src/deliver.ts")}"; import { findRepo } from "${join(import.meta.dir, "../src/paths.ts")}"; console.log(JSON.stringify(deliver(findRepo(process.argv[1]), "T1", { title: "feat: greet in T1" })));`;
  return JSON.parse(must(["bun", "-e", script, repo.root], { env: { PATH: `${bin}:${process.env.PATH}` } }));
}

// pr view answers with view.json, and pr create --draft and pr ready refuse while a nodraft file exists, as GitHub does on plans without drafts.
function withOrigin(pr?: number) {
  const { repo, commit } = setup(["T1"]);
  commit("T1");
  const origin = mkdtempSync(join(tmpdir(), "foreman-origin-"));
  must(["git", "init", "-q", "--bare", origin]);
  must(["git", "-C", repo.root, "remote", "add", "origin", origin]);
  const bin = mkdtempSync(join(tmpdir(), "foreman-gh-"));
  const calls = join(bin, "calls");
  writeFileSync(join(bin, "view.json"), JSON.stringify({ isDraft: true, headRefOid: "old" }));
  writeFileSync(join(bin, "gh"), [
    "#!/bin/sh",
    `echo "$*" >> ${calls}`,
    `[ "$1" = repo ] && echo o/r`,
    `[ "$1 $2" = "pr view" ] && cat ${join(bin, "view.json")}`,
    `[ "$1 $2" = "pr ready" ] && [ -f ${join(bin, "nodraft")} ] && { echo "Draft pull requests are not supported in this repository." >&2; exit 1; }`,
    `if [ "$1 $2" = "pr create" ]; then case "$*" in *--draft*) [ -f ${join(bin, "nodraft")} ] && { echo "Draft pull requests are not supported in this repository." >&2; exit 1; } ;; esac; echo https://github.com/o/r/pull/150; fi`,
    "exit 0",
    "",
  ].join("\n"), { mode: 0o755 });
  if (pr) updateTask(repo, "T1", { status: "pr-open", pr });
  return { repo, bin, calls };
}

const ghCalls = (calls: string) => readFileSync(calls, "utf8").split("\n").filter(Boolean);

describe("opening a task's PR", () => {
  test("opens it as a draft, which only the watcher marks ready", () => {
    const { repo, bin, calls } = withOrigin();
    writeRound(repo, "T1", 1, { verdict: approve });
    updateTask(repo, "T1", { reviews: 1 });
    const r = deliverWithFakeGh(repo, bin);
    expect(r).toMatchObject({ pr: 150 });
    expect(r.note).not.toContain("draft");
    expect(ghCalls(calls).filter((c) => c.startsWith("pr create"))).toEqual([expect.stringMatching(/^pr create --draft /)]);
  });

  test("where GitHub allows no drafts, opens it ready and says Foreman can't hold it in draft", () => {
    const { repo, bin, calls } = withOrigin();
    writeFileSync(join(bin, "nodraft"), "");
    writeRound(repo, "T1", 1, { verdict: approve });
    updateTask(repo, "T1", { reviews: 1 });
    const r = deliverWithFakeGh(repo, bin);
    expect(r).toMatchObject({ pr: 150 });
    expect(r.note).toContain("GitHub doesn't allow draft PRs in this repo, so it opened ready for review");
    expect(ghCalls(calls).filter((c) => c.startsWith("pr create")).map((c) => c.includes("--draft"))).toEqual([true, false]);
  });
});

describe("delivering a task that already has a PR", () => {
  const withPR = () => withOrigin(146);

  function reviewedAgain(repo: Repo, round: number) {
    transition(repo, "T1", { type: "reported", report: "done", note: "fixed the review's issue" });
    transition(repo, "T1", { type: "review-started" });
    writeRound(repo, "T1", round, { verdict: approve });
  }

  test("a second review round puts the task back to pr-open, so the watcher can merge it", () => {
    const { repo, bin, calls } = withPR();
    reviewedAgain(repo, 1);
    expect(findTask(repo, "T1").status).toBe("done");
    expect(deliverWithFakeGh(repo, bin).note).toContain("refreshed PR #146");
    expect(findTask(repo, "T1")).toMatchObject({ status: "pr-open", pr: 146 });
    expect(readFileSync(calls, "utf8")).toContain("pr edit 146");
    expect(readRunLog(repo).filter((l) => l.task === "T1" && l.what === "pr-updated").map((l) => l.note)).toEqual(["#146"]);
  });

  test("a rebased branch delivered again ends pr-open", () => {
    const { repo, bin } = withPR();
    reviewedAgain(repo, 1);
    deliverWithFakeGh(repo, bin);
    must(["git", "-C", repo.root, "commit", "-q", "--allow-empty", "-m", "move main"]);
    must(["git", "-C", findTask(repo, "T1").worktree, "rebase", "-q", "main"]);
    transition(repo, "T1", { type: "reported", report: "rebased", note: "onto main" });
    reviewedAgain(repo, 2);
    expect(deliverWithFakeGh(repo, bin).note).toContain("refreshed PR #146");
    expect(findTask(repo, "T1")).toMatchObject({ status: "pr-open", pr: 146 });
  });

  test("a ready PR goes back to draft before a new commit is pushed to it", () => {
    const { repo, bin, calls } = withPR();
    writeFileSync(join(bin, "view.json"), JSON.stringify({ isDraft: false, headRefOid: "old" }));
    reviewedAgain(repo, 1);
    deliverWithFakeGh(repo, bin);
    expect(ghCalls(calls)).toContain("pr ready 146 --undo");
  });

  test("where GitHub won't put a ready PR back to draft, deliver still pushes and refreshes it, and says so", () => {
    const { repo, bin, calls } = withPR();
    writeFileSync(join(bin, "nodraft"), "");
    writeFileSync(join(bin, "view.json"), JSON.stringify({ isDraft: false, headRefOid: "old" }));
    reviewedAgain(repo, 1);
    const r = deliverWithFakeGh(repo, bin);
    expect(r.note).toContain("refreshed PR #146. Foreman couldn't put PR #146 back to draft before pushing (Draft pull requests are not supported in this repository.)");
    expect(ghCalls(calls)).toEqual(expect.arrayContaining(["pr ready 146 --undo", expect.stringMatching(/^pr edit 146 /)]));
    const origin = must(["git", "-C", repo.root, "remote", "get-url", "origin"]).trim();
    expect(must(["git", "-C", origin, "rev-parse", "foreman/T1"]).trim()).toBe(must(["git", "-C", repo.root, "rev-parse", "foreman/T1"]).trim());
  });

  test("a draft PR, or a ready one whose head is already the branch, isn't flipped", () => {
    for (const view of [{ isDraft: true, headRefOid: "old" }, { isDraft: false, headRefOid: "" }]) {
      const { repo, bin, calls } = withPR();
      writeFileSync(join(bin, "view.json"), JSON.stringify({ ...view, headRefOid: view.headRefOid || must(["git", "-C", repo.root, "rev-parse", "foreman/T1"]).trim() }));
      reviewedAgain(repo, 1);
      deliverWithFakeGh(repo, bin);
      expect(ghCalls(calls).some((c) => c.startsWith("pr ready"))).toBe(false);
    }
  });
});
