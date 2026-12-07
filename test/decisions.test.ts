import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { prTitle, writeAdrs } from "../src/adrwrite.ts";
import { saveConfig } from "../src/config.ts";
import { accept, recipients, reject, writeIndex } from "../src/decisions.ts";
import { overlaps } from "../src/ownership/globs.ts";
import { must, run } from "../src/exec.ts";
import { decisionsDir, findDecision, propose, recordPath, type Decision } from "../src/ledger.ts";
import type { Repo } from "../src/paths.ts";
import { ask } from "../src/questions.ts";
import { withTasks, type Task } from "../src/state.ts";
import { fakeTerminal, tempRepo } from "./helpers.ts";

const task = (id: string, owns: string[], status: Task["status"] = "running"): Task => ({
  id, status, owns, branch: `foreman/${id}`, base: "main", worktree: `/w/${id}`, socket: "/nonexistent.sock",
  tab: { session: "s", window: `w-${id}`, pane: `b-${id}` }, createdAt: "",
});

function withAdrs(repo: Repo): void {
  mkdirSync(join(repo.root, "docs/decisions"), { recursive: true });
  writeFileSync(join(repo.root, "docs/decisions/0001-native.md"), "# 1. Native app\n\nBody.\n");
  writeFileSync(join(repo.root, "docs/decisions/0002-files.md"), "# 2. One file per layer\n\nBody.\n");
  mkdirSync(join(repo.root, "docs/decisions/superseded"));
  writeFileSync(join(repo.root, "docs/decisions/superseded/.gitkeep"), "");
  must(["git", "-C", repo.root, "add", "."]);
  must(["git", "-C", repo.root, "commit", "-qm", "adrs"]);
}

test("overlaps compares the fixed part of each glob", () => {
  expect(overlaps(["src/export/**"], ["src/export/Writer.swift"])).toBe(true);
  expect(overlaps(["src/export/"], ["src/"])).toBe(true);
  expect(overlaps(["src/export/**"], ["src/capture/**"])).toBe(false);
  expect(overlaps([], ["anything"])).toBe(true);
});

test("recipients are the proposer plus in-flight tasks whose paths overlap", () => {
  const tasks = [task("T1", ["src/a/"]), task("T2", ["src/b/"]), task("T3", ["src/b/x.ts"], "torn-down"), task("T4", ["docs/"])];
  const d = { paths: ["src/b/**"], by: "T1" } as never;
  expect(recipients(tasks, d).map((t) => t.id)).toEqual(["T1", "T2"]);
});

describe("propose, accept and reject", () => {
  test("ids count up and each decision gets a readable record", () => {
    const repo = tempRepo();
    const a = propose(repo, { title: "Exports are H.264", body: "Why.", paths: ["src/export/"], supersedes: [], by: "T1" });
    const b = propose(repo, { title: "Second", body: "Why.", paths: [], supersedes: [2], by: "orchestrator" });
    expect([a.id, b.id]).toEqual(["D1", "D2"]);
    expect(readFileSync(recordPath(repo, "D2"), "utf8")).toContain("- Supersedes: ADR 2");
    expect(() => propose(repo, { title: "x", body: " ", paths: [], supersedes: [], by: "T1" })).toThrow("needs a title and a body");
  });

  test("accept lets the orchestrator rewrite the text, tells the right workers and updates the index", () => {
    const repo = tempRepo();
    withAdrs(repo);
    withTasks(repo, (ts) => ts.push(task("T1", ["src/export/"]), task("T2", ["src/export/Codec.swift"]), task("T3", ["src/ui/"])));
    propose(repo, { title: "Exports are H.264", body: "Draft.", paths: ["src/export/**"], supersedes: [], by: "T1" });
    const term = fakeTerminal();
    const r = accept(repo, "D1", { title: "Exports are H.264 so every player opens them", body: "Final." }, term);
    expect(r.sent).toEqual(["T1", "T2"]);
    expect(term.sent).toHaveLength(2);
    expect(findDecision(repo, "D1")).toMatchObject({ status: "accepted", title: "Exports are H.264 so every player opens them", body: "Final.", paths: ["src/export/**"] });
    const index = readFileSync(writeIndex(repo), "utf8");
    expect(index).toContain("- ADR 2: One file per layer - docs/decisions/0002-files.md");
    expect(index).toContain("- D1: Exports are H.264 so every player opens them");
    expect(() => accept(repo, "D1", {}, term)).toThrow("already accepted");
  });

  test("a rejection without the user's answer is marked as Foreman's call, and the user's own or an overruled one isn't", () => {
    const repo = tempRepo();
    const term = fakeTerminal();
    for (const by of ["T1", "T1", "T1", "orchestrator"]) propose(repo, { title: "Use tabs", body: "Why.", paths: [], supersedes: [], by });
    reject(repo, "D1", "the repo uses spaces", term);
    expect(findDecision(repo, "D1").decidedBy).toBe("foreman");
    expect(readFileSync(recordPath(repo, "D1"), "utf8")).toContain("Decided by: Foreman during the run. The user can ask for it again from the task's PR.");
    ask(repo, { question: "Use tabs?", decision: "D2" });
    reject(repo, "D2", "the user said no", term);
    accept(repo, "D3", {}, term);
    reject(repo, "D3", "the user overruled it", term);
    reject(repo, "D4", "not wanted", term);
    for (const id of ["D2", "D3", "D4"]) expect(findDecision(repo, id).decidedBy).toBeUndefined();
  });

  test("reject needs a reason and tells only the proposer", () => {
    const repo = tempRepo();
    withTasks(repo, (ts) => ts.push(task("T1", ["src/"]), task("T2", ["src/"])));
    propose(repo, { title: "Use tabs", body: "Why.", paths: ["src/"], supersedes: [], by: "T1" });
    const term = fakeTerminal();
    expect(() => reject(repo, "D1", " ", term)).toThrow("needs a reason");
    expect(reject(repo, "D1", "the repo uses spaces", term).sent).toEqual(["T1"]);
    const inbox = term.sent[0]!.match(/read (\S+) and act/)![1]!;
    expect(readFileSync(inbox, "utf8")).toContain("the repo uses spaces");
  });
});

test("writeAdrs commits records on their own branch without touching the main checkout", () => {
  const repo = tempRepo();
  withAdrs(repo);
  saveConfig(repo, {});
  propose(repo, { title: "Workers own their folders", body: "Body.", paths: [], supersedes: [2], by: "T1" });
  accept(repo, "D1", {}, fakeTerminal());
  const dry = writeAdrs(repo, { dryRun: true, push: false, base: "main", reserved: [] });
  expect(dry.files.map((f) => f.file)).toEqual(["docs/decisions/0003-workers-own-their-folders.md", "docs/decisions/superseded/0002-files.md"]);
  expect(findDecision(repo, "D1").adr).toBeUndefined();

  const batch = writeAdrs(repo, { dryRun: false, push: false, base: "main" });
  const show = (path: string) => run(["git", "-C", repo.root, "show", `${batch.branch}:${path}`]);
  expect(show("docs/decisions/0003-workers-own-their-folders.md").stdout).toBe("# 3. Workers own their folders\n\nBody.\n");
  expect(show("docs/decisions/superseded/0002-files.md").stdout).toContain("Superseded by ADR 3.");
  expect(show("docs/decisions/0002-files.md").code).not.toBe(0);
  expect(existsSync(join(repo.root, "docs/decisions/0003-workers-own-their-folders.md"))).toBe(false);
  expect(run(["git", "-C", repo.root, "worktree", "list"]).stdout.trim().split("\n")).toHaveLength(1);
  expect(findDecision(repo, "D1").adr).toEqual({ number: 3, file: "docs/decisions/0003-workers-own-their-folders.md", pr: undefined });
  expect(() => writeAdrs(repo, { dryRun: false, push: false, base: "main" })).toThrow("no accepted decisions");
});

describe("a ledger from before ids lost their dash", () => {
  const oldLedger = (repo: Repo) => {
    mkdirSync(decisionsDir(repo), { recursive: true });
    const old = (n: number) => ({ id: `D-${n}`, title: `Old ${n}`, body: "Why.", paths: [], supersedes: [], status: "proposed", by: "T1", createdAt: "" });
    writeFileSync(join(decisionsDir(repo), "ledger.json"), JSON.stringify({ decisions: [old(50), old(51)] }));
  };

  test("numbers the next decision on from D-51 and keeps the old record's file name", () => {
    const repo = tempRepo();
    oldLedger(repo);
    expect(propose(repo, { title: "New", body: "Why.", paths: [], supersedes: [], by: "T2" }).id).toBe("D52");
    expect(existsSync(recordPath(repo, "D-51"))).toBe(true);
    expect(existsSync(recordPath(repo, "D52"))).toBe(true);
    expect(propose(repo, { title: "Newer", body: "Why.", paths: [], supersedes: [], by: "T2" }).id).toBe("D53");
  });

  test("finds, accepts and rejects an old decision given in either form", () => {
    const repo = tempRepo();
    oldLedger(repo);
    expect(findDecision(repo, "D51").id).toBe("D-51");
    expect(findDecision(repo, "D-51").id).toBe("D-51");
    expect(accept(repo, "D51", {}, fakeTerminal()).decision).toMatchObject({ id: "D-51", status: "accepted" });
    expect(() => accept(repo, "D-51", {}, fakeTerminal())).toThrow("D-51 is already accepted");
    expect(reject(repo, "d50", "not needed", fakeTerminal()).decision).toMatchObject({ id: "D-50", status: "rejected" });
    expect(() => findDecision(repo, "D5")).toThrow("no decision D5");
  });
});

describe("the decisions PR title", () => {
  const d = (id: string, title: string) => ({ id, title }) as Decision;
  const rec = (...ids: string[]) => Object.fromEntries(ids.map((id, i) => [id, { number: 206 + i, file: "" }]));

  test("one decision names its ADR and a topic cut from its title", () => {
    const title = prTitle([d("D1", "Frame updates follow the scrub")], rec("D1"));
    expect(title).toBe("docs: record ADR 206 on frame updates follow the scrub");
  });

  test("a long title is cut at a word, within 60 characters, with no dangling word", () => {
    const long = "While the user scrubs the ruler, the frame shown follows every pointer move but the thumbnails wait";
    const title = prTitle([d("D1", long)], rec("D1"));
    expect(title).toBe("docs: record ADR 206 on the user scrubs the ruler");
    expect(title.length).toBeLessThanOrEqual(60);
    const cut = prTitle([d("D1", "Workers share one enormous configuration directory across every single task")], rec("D1"));
    expect(cut.length).toBeLessThanOrEqual(60);
    expect(cut).toBe("docs: record ADR 206 on workers share one enormous");
  });

  test("several decisions give the range of their numbers", () => {
    expect(prTitle([d("D1", "A"), d("D2", "B"), d("D3", "C"), d("D4", "D")], rec("D1", "D2", "D3", "D4"))).toBe("docs: record ADRs 206 to 209");
  });
});
