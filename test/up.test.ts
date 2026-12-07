import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { saveConfig } from "../src/config.ts";
import { handoffCommand, lastOrchestratorSession, opensStatusPane, orchestratorLaunch, orchestratorModel, orchestratorRunning, orchestratorSessionName, socketAnswers, startLines, whereToStart } from "../src/up.ts";
import { recordSession, sessionsFile } from "../src/sessions.ts";
import { transcriptDir } from "../src/agents/claude/history.ts";
import { socketPath, stableRoot } from "../src/paths.ts";
import { fakeTerminal, tempRepo } from "./helpers.ts";

test("orchestratorModel comes from the config, and --model wins", () => {
  const repo = tempRepo();
  expect(orchestratorModel(repo)).toBeUndefined();
  saveConfig(repo, { models: { orchestrator: "opus" } });
  expect(orchestratorModel(repo)).toBe("opus");
  expect(orchestratorModel(repo, "haiku")).toBe("haiku");
});

test("the status pane opens unless the config or --no-status-pane turns it off", () => {
  const repo = tempRepo();
  expect(opensStatusPane(repo)).toBe(true);
  expect(opensStatusPane(repo, true)).toBe(false);
  saveConfig(repo, { statusPane: false });
  expect(opensStatusPane(repo)).toBe(false);
  saveConfig(repo, { statusPane: true });
  expect(opensStatusPane(repo)).toBe(true);
  expect(opensStatusPane(repo, true)).toBe(false);
});

test("a bad model name fails and says where it came from", () => {
  const repo = tempRepo();
  saveConfig(repo, { models: { orchestrator: "opuss" } });
  expect(() => orchestratorModel(repo)).toThrow("models.orchestrator in .foreman/config.json");
  expect(() => orchestratorModel(repo, "sonet")).toThrow("--model");
});

describe("the orchestrator's last conversation", () => {
  const always = () => true;

  test("foreman up carries on the most recent conversation the orchestrator recorded", () => {
    const repo = tempRepo();
    recordSession(sessionsFile(repo), "first");
    recordSession(sessionsFile(repo), "second");
    const last = lastOrchestratorSession(repo, always);
    expect(last).toBe("second");
    expect(orchestratorLaunch(repo, "/s.sock", undefined, last).resume).toBe("second");
  });

  test("a repo with no recorded conversation starts a new one", () => {
    const repo = tempRepo();
    expect(lastOrchestratorSession(repo, always)).toBeUndefined();
    expect(orchestratorLaunch(repo, "/s.sock").resume).toBeUndefined();
  });

  test("a recorded conversation Claude Code has no transcript for is skipped, since claude --resume would exit at once", () => {
    const repo = tempRepo();
    recordSession(sessionsFile(repo), "kept");
    recordSession(sessionsFile(repo), "closed-before-a-message");
    expect(lastOrchestratorSession(repo, (id) => id === "kept")).toBe("kept");
    expect(lastOrchestratorSession(repo, () => false)).toBeUndefined();
  });

  test("by default it looks for the transcript in Claude Code's folder for the repo", () => {
    const repo = tempRepo();
    const saved = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = mkdtempSync(join(tmpdir(), "foreman-claude-"));
    try {
      recordSession(sessionsFile(repo), "with-transcript");
      recordSession(sessionsFile(repo), "without-transcript");
      mkdirSync(transcriptDir(repo.root), { recursive: true });
      writeFileSync(join(transcriptDir(repo.root), "with-transcript.jsonl"), "");
      expect(lastOrchestratorSession(repo)).toBe("with-transcript");
    } finally {
      if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = saved;
    }
  });
});

test("the orchestrator's session gets pings only when the repo turns Telegram on, even with an empty setting", () => {
  const repo = tempRepo();
  expect(orchestratorLaunch(repo, "/s.sock").pings).toBe(false);
  saveConfig(repo, { telegram: {} });
  expect(orchestratorLaunch(repo, "/s.sock").pings).toBe(true);
});

test("the orchestrator can't run the foreman CLI", () => {
  expect(orchestratorLaunch(tempRepo(), "/s.sock").grants.denyShell).toEqual(["foreman"]);
});

describe("Homebrew", () => {
  const cellar = "/opt/homebrew/Cellar/foreman/0.2.0/libexec";
  const opt = "/opt/homebrew/opt/foreman/libexec";

  test("an install from Homebrew loads the plugin through the opt link, which survives brew upgrade and brew cleanup", () => {
    expect(stableRoot(cellar, (p) => p === opt)).toBe(opt);
  });

  test("without the opt link, the plugin loads from where the script runs", () => {
    expect(stableRoot(cellar, () => false)).toBe(cellar);
  });

  test("a clone loads from where it is, even when a parent folder is called Cellar", () => {
    expect(stableRoot("/Users/me/Code/Foreman", () => true)).toBe("/Users/me/Code/Foreman");
    expect(stableRoot("/Users/me/Cellar/foreman/main", () => true)).toBe("/Users/me/Cellar/foreman/main");
  });
});

describe("where foreman up starts the orchestrator", () => {
  const outside = (findSession: () => string | undefined = () => undefined) => ({ ...fakeTerminal(), currentSession: () => undefined, findSession });

  test("in the user's own pane when run inside the terminal", () => {
    const term = { ...fakeTerminal(), currentPane: () => "block:7", findSession: () => "session:9" };
    expect(whereToStart(tempRepo(), term, false)).toEqual({ here: "session:1", pane: "block:7" });
  });

  test("in a new session named after the repo outside the terminal", () => {
    const repo = tempRepo();
    expect(whereToStart(repo, outside(), false)).toEqual({ newSession: orchestratorSessionName(repo) });
  });

  test("refuses while an orchestrator runs for the repo, wherever it was started", () => {
    const repo = tempRepo();
    for (const term of [fakeTerminal(), outside()]) {
      const start = whereToStart(repo, term, true);
      expect("refused" in start && start.refused).toContain("already running for this repo");
    }
  });

  test("refuses outside the terminal when the repo's session is already open", () => {
    const start = whereToStart(tempRepo(), outside(() => "session:9"), false);
    expect("refused" in start && start.refused).toContain("already exists (session:9)");
  });
});

describe("whether the orchestrator is running", () => {
  const socket = () => join(mkdtempSync(join(tmpdir(), "foreman-sock-")), "o.sock");

  test("a socket that accepts a connection counts", async () => {
    const path = socket();
    const server = Bun.listen({ unix: path, socket: { data() {} } });
    try {
      expect(socketAnswers(path)).toBe(true);
    } finally {
      server.stop(true);
    }
  });

  test("a missing socket or a file nothing listens on doesn't", () => {
    const path = socket();
    expect(socketAnswers(path)).toBe(false);
    writeFileSync(path, "");
    expect(socketAnswers(path)).toBe(false);
  });

  test("it asks the repo's orchestrator socket", () => {
    const repo = tempRepo();
    const asked: string[] = [];
    expect(orchestratorRunning(repo, (p) => (asked.push(p), true))).toBe(true);
    expect(asked).toEqual([socketPath(repo, "orchestrator")]);
  });
});

describe("handing the pane to claude", () => {
  test("the shell runs the exact command in the repo root, quotes and JSON included", () => {
    const root = mkdtempSync(join(tmpdir(), "it's here "));
    const cmd = ["sh", "-c", `pwd -P; printf '%s\\n' "$@"`, "sh", "a'b", `{"k": "v w"}`, "$HOME", ""];
    const out = Bun.spawnSync(["sh", "-c", 'eval "$0"', handoffCommand(cmd, root)]).stdout.toString();
    expect(out).toBe(`${realpathSync(root)}\na'b\n{"k": "v w"}\n$HOME\n\n`);
  });

  test("claude replaces the shell rather than running as its child", () => {
    const out = Bun.spawnSync(["sh", "-c", 'echo $$; eval "$0"', handoffCommand(["sh", "-c", "echo $$"], tmpdir())]).stdout.toString().trim().split("\n");
    expect(out[0]).toBe(out[1]);
  });
});

test("foreman up says when nothing will merge, unless withoutChecks is on, and where old settings moved", () => {
  const repo = tempRepo();
  expect(startLines(repo, () => [])).toEqual([]);
  saveConfig(repo, { autonomy: { merging: { maxRisk: "low" } }, maxWorkers: 2 } as never);
  const lines = startLines(repo, () => []);
  expect(lines).toHaveLength(2);
  expect(lines[0]).toContain('"maxWorkers"');
  expect(lines[1]).toStartWith("main has no required checks on GitHub, so Foreman merges nothing");
  expect(lines[1]).toEndWith("or set autonomy.merging.withoutChecks to true in .foreman/config.json");
  expect(startLines(repo, () => undefined)[1]).toStartWith("Foreman couldn't read the required checks on main");
  saveConfig(repo, { autonomy: { merging: { maxRisk: "low", withoutChecks: true } } });
  expect(startLines(repo, () => [])).toHaveLength(1);
  expect(startLines(repo, () => undefined)[1]).toStartWith("Foreman couldn't read the required checks on main");
});
