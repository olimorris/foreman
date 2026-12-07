import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { overlaps, owned, shared } from "../src/ownership/globs.ts";
import { respond, type Server } from "../src/mcp.ts";
import { ensureForeman, type Repo } from "../src/paths.ts";
import { parsePlan } from "../src/plan.ts";
import { findTask } from "../src/state.ts";
import { statusText } from "../src/status.ts";
import { PLAIN } from "../src/style.ts";
import { ORCHESTRATOR_TOOLS } from "../src/tools/orchestrator.ts";
import { fakeTerminal, tempRepo } from "./helpers.ts";

// Paths and tasks from the Strata run on 2026-12-07, where each of these went wrong.

let savedConfigDir: string | undefined;
beforeEach(() => {
  savedConfigDir = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = mkdtempSync(join(tmpdir(), "foreman-claude-"));
});
afterEach(() => {
  if (savedConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = savedConfigDir;
});

type Spec = { status: string; owns: string[]; stackedOn?: string };
const task = (id: string, { status, owns, stackedOn }: Spec) => ({
  id, status, owns, title: `feat: build ${id}`, branch: `foreman/${id}`, base: stackedOn ? `foreman/${stackedOn}` : "main", worktree: `/w/${id}`, socket: "", createdAt: "",
  tab: { session: "session:1", window: `window:${id}`, pane: "block:1" }, ...(stackedOn ? { stackedOn } : {}),
});

function crew(tasks: Record<string, Spec>): Repo {
  const repo = tempRepo();
  ensureForeman(repo);
  writeFileSync(join(repo.foreman, "tasks.json"), JSON.stringify({ tasks: Object.entries(tasks).map(([id, s]) => task(id, s)) }));
  return repo;
}

function server(repo: Repo) {
  const term = fakeTerminal();
  const s: Server = { name: "foreman", version: "0", tools: ORCHESTRATOR_TOOLS, session: { role: "orchestrator", repo, term: () => term } };
  const call = async (name: string, args: object = {}) => {
    const r = (await respond({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, s)) as { result?: { content: { text: string }[]; isError?: boolean }; error?: { message: string } };
    if (r.error) throw new Error(r.error.message);
    return { text: r.result!.content[0]!.text, isError: !!r.result!.isError };
  };
  const received = () => term.sent.map((line) => readFileSync(line.match(/read (\S+) and act/)![1]!, "utf8"));
  return { call, received };
}

describe("a grant adds to what a task owns", () => {
  test("a plan's Owns line separated by spaces gives one path each", () => {
    const plan = parsePlan("# P\n\n## T155: feat: remove pauses\n- Owns: Sources/Freezes.swift Sources/Voices.swift, Tests/StrataAgentTests/*Pause*\n\n### Intent\ni\n\n### Spec\ns\n");
    expect(plan.tasks[0]!.owns).toEqual(["Sources/Freezes.swift", "Sources/Voices.swift", "Tests/StrataAgentTests/*Pause*"]);
  });

  test("after own, the edit hook still lets the worker edit every path it had", async () => {
    // How T155 was stored: its plan's paths as one entry.
    const repo = crew({ T155: { status: "running", owns: ["Sources/Freezes.swift Sources/Voices.swift Skills/strata-narration/**"] } });
    expect((await server(repo).call("own", { task: "T155", paths: "Sources/StrataCore/EditHeldPause.swift" })).isError).toBe(false);
    const owns = findTask(repo, "T155").owns;
    for (const p of ["Sources/Freezes.swift", "Sources/Voices.swift", "Skills/strata-narration/SKILL.md", "Sources/StrataCore/EditHeldPause.swift"]) expect(owned(p, owns)).toBe(true);
  });
});

describe("a glob matches within a file name", () => {
  test("the edit hook lets a worker edit a file a mid-name glob covers", () => {
    const repo = crew({ T154: { status: "running", owns: ["Sources/StrataCore/BRoll.swift Tests/StrataCoreTests/*Dissolve* Tests/StrataAgentTests/*Dissolve*"] } });
    const owns = findTask(repo, "T154").owns;
    expect(owned("Tests/StrataCoreTests/BRollDissolveTests.swift", owns)).toBe(true);
    expect(owned("Tests/StrataAgentTests/BRollDissolveOperationTests.swift", owns)).toBe(true);
    expect(owned("Tests/StrataCoreTests/BRollTests.swift", owns)).toBe(false);
  });
});

describe("two paths clash only when a file could match both", () => {
  test("a glob doesn't claim the rest of its folder", () => {
    expect(shared(["Tests/StrataAgentTests/RemovePauseTests.swift"], ["Tests/StrataAgentTests/*InHold*"])).toEqual([]);
    expect(overlaps(["Tests/StrataCoreTests/*Graph*"], ["Tests/StrataCoreTests/BRollDissolveTests.swift"])).toBe(false);
    expect(overlaps(["Tests/StrataCoreTests/*Graph*"], ["Tests/StrataCoreTests/*Wrap*"])).toBe(true);
    expect(overlaps(["Sources/**/*.swift"], ["Sources/Core/Edit.swift"])).toBe(true);
    expect(overlaps(["Skills/strata/**"], ["Skills/strata-polish/**"])).toBe(false);
  });

  test("own grants a file next to another task's glob", async () => {
    const repo = crew({ T153: { status: "running", owns: ["Tests/StrataAgentTests/*InHold*"] }, T155: { status: "running", owns: ["Sources/Freezes.swift"] } });
    expect(await server(repo).call("own", { task: "T155", paths: "Tests/StrataAgentTests/RemovePauseTests.swift" })).toMatchObject({ isError: false });
    expect(await server(repo).call("own", { task: "T155", paths: "Tests/StrataAgentTests/ZoomInHoldTests.swift" })).toMatchObject({ isError: true });
  });

  // own decides clashes and the hook decides edits, so a file is another task's for one exactly when it's that task's for the other.
  test("own and the edit hook agree on what a glob matches", () => {
    const files = ["Tests/A/BRollDissolveTests.swift", "Tests/A/Graph/GraphWrapTests.swift", "Tests/A/x.md", "Skills/strata/SKILL.md", "Skills/strata-polish/SKILL.md", "src/.env", "src/a/b/c.ts", "src"];
    const globs = ["Tests/A/*Dissolve*", "Tests/A/*Graph*", "Tests/A/**", "Tests/*/x.md", "Skills/strata/**", "Skills/strata*/*.md", "src/", "src/**/*.ts", "src/*", "**/c.ts", "Tests/A/[BG]*", "Tests/A/?.md", "{src,Tests}/**/*.{ts,md}"];
    for (const f of files) for (const g of globs) {
      const hook = owned(f, [g]);
      expect([f, g, overlaps([f], [g])]).toEqual([f, g, hook]);
      expect([f, g, hook]).toEqual([f, g, new Bun.Glob(g.endsWith("/") ? `${g}**` : g).match(f)]);
    }
  });
});

describe("a running task can hand a path to another", () => {
  test("own with from moves the path and tells both workers", async () => {
    const repo = crew({ T153: { status: "running", owns: ["Sources/BRoll.swift", "Sources/Zooms.swift"] }, T154: { status: "running", owns: ["Sources/Broll.swift"] } });
    const { call, received } = server(repo);
    const out = await call("own", { task: "T154", paths: "Sources/BRoll.swift", from: "T153" });
    expect(out).toMatchObject({ isError: false });
    expect(out.text).toContain("from T153");
    expect(findTask(repo, "T154").owns).toEqual(["Sources/Broll.swift", "Sources/BRoll.swift"]);
    expect(findTask(repo, "T153").owns).toEqual(["Sources/Zooms.swift"]);
    expect(owned("Sources/BRoll.swift", findTask(repo, "T153").owns)).toBe(false);
    const told = received().join("\n");
    expect(told).toContain("You now own `Sources/BRoll.swift`");
    expect(told).toContain("T154 now owns `Sources/BRoll.swift`");
  });

  test("own with from refuses a path the other task holds only through a wider glob", async () => {
    const repo = crew({ T153: { status: "running", owns: ["Skills/**"] }, T154: { status: "running", owns: ["Sources/Broll.swift"] } });
    const out = await server(repo).call("own", { task: "T154", paths: "Skills/strata/SKILL.md", from: "T153" });
    expect(out.isError).toBe(true);
    expect(out.text).toContain("Skills/**");
    expect(findTask(repo, "T153").owns).toEqual(["Skills/**"]);
  });

  test("two refusals that wait on each other name the cycle, in own and in status", async () => {
    const repo = crew({ T153: { status: "blocked", owns: ["Sources/Broll.swift"] }, T154: { status: "blocked", owns: ["Sources/BRoll.swift"] } });
    const { call } = server(repo);
    expect((await call("own", { task: "T153", paths: "Sources/BRoll.swift" })).isError).toBe(true);
    const second = await call("own", { task: "T154", paths: "Sources/Broll.swift" });
    expect(second.isError).toBe(true);
    expect(second.text).toContain("T154 waits for T153, which waits for T154");
    expect(second.text).toContain("from");
    expect(statusText(repo, PLAIN, () => [])).toContain("T153 waits for T154, which waits for T153");
    // Handing one path over breaks the cycle.
    expect((await call("own", { task: "T154", paths: "Sources/Broll.swift", from: "T153" })).isError).toBe(false);
    expect(statusText(repo, PLAIN, () => [])).not.toContain("waits for");
  });
});

describe("a stacked task can take its base's files", () => {
  test("once the base has an open PR or reported done", async () => {
    for (const status of ["pr-open", "done"]) {
      const repo = crew({ T153: { status, owns: ["Sources/BandEntry.swift", "Skills/strata/**"] }, T158: { status: "running", owns: ["Sources/Camera.swift"], stackedOn: "T153" } });
      expect(await server(repo).call("own", { task: "T158", paths: "Sources/BandEntry.swift Skills/strata/**" })).toMatchObject({ isError: false });
      expect(findTask(repo, "T158").owns).toEqual(["Sources/Camera.swift", "Sources/BandEntry.swift", "Skills/strata/**"]);
    }
  });

  test("not while the base is still running, and the refusal says when it can", async () => {
    const repo = crew({ T153: { status: "running", owns: ["Sources/BandEntry.swift"] }, T158: { status: "running", owns: ["Sources/Camera.swift"], stackedOn: "T153" } });
    const out = await server(repo).call("own", { task: "T158", paths: "Sources/BandEntry.swift" });
    expect(out.isError).toBe(true);
    expect(out.text).toContain("reports done or opens its PR");
  });

  test("a task not stacked on it still can't", async () => {
    const repo = crew({ T153: { status: "pr-open", owns: ["Sources/BandEntry.swift"] }, T155: { status: "running", owns: ["Sources/Freezes.swift"] } });
    expect((await server(repo).call("own", { task: "T155", paths: "Sources/BandEntry.swift" })).isError).toBe(true);
  });
});
