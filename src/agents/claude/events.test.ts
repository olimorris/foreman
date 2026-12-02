import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { create } from "../../lifecycle.ts";
import { tempRepo } from "../../../test/helpers.ts";
import { pluginRoot } from "../../paths.ts";
import { readEvent, writeReply } from "./events.ts";
import hooks from "./hooks.json";

const read = (name: string, input: object) => readEvent(name, JSON.stringify({ cwd: "/w/T1", ...input }));

test("an edit tool's file is the call's path, and read tools are other calls", () => {
  expect(read("pre-tool-use", { tool_name: "Edit", tool_input: { file_path: "src/x.ts" } })).toEqual({ kind: "before-call", cwd: "/w/T1", call: { kind: "edit", paths: ["src/x.ts"] } });
  expect(read("pre-tool-use", { tool_name: "NotebookEdit", tool_input: { notebook_path: "nb.ipynb" } })).toMatchObject({ call: { kind: "edit", paths: ["nb.ipynb"] } });
  expect(read("pre-tool-use", { tool_name: "MultiEdit", tool_input: { file_path: "src/x.ts" } })).toMatchObject({ call: { kind: "edit", paths: ["src/x.ts"] } });
  expect(read("pre-tool-use", { tool_name: "Bash", tool_input: { command: "git push" } })).toMatchObject({ call: { kind: "shell", command: "git push" } });
  expect(read("pre-tool-use", { tool_name: "Read", tool_input: { file_path: "/etc/hosts" } })).toMatchObject({ call: { kind: "other" } });
});

test("a call Foreman can't read throws, so the hook fails and the call is blocked", () => {
  for (const input of [{}, { tool_name: "Bash" }, { tool_name: "Bash", tool_input: { command: ["git", "push"] } }, { tool_name: "Edit", tool_input: {} }, { tool_name: "Write", tool_input: { file_path: 1 } }]) {
    expect(() => read("pre-tool-use", input)).toThrow("Foreman can't check it");
  }
  expect(() => readEvent("pre-tool-use", JSON.stringify({ tool_name: "Read" }))).toThrow("no working directory");
  for (const text of ["", "null", "{", "git push"]) expect(() => readEvent("pre-tool-use", text)).toThrow();
});

test("permission hooks carry the call as the user would see it, with the rule that allows it", () => {
  // As Claude Code 2.1.332 sent it to a PermissionRequest hook.
  const request = {
    session_id: "d2e7", transcript_path: "/t/d2e7.jsonl", hook_event_name: "PermissionRequest", tool_name: "Bash",
    tool_input: { command: "curl -sI https://example.com", description: "Fetch HTTP headers" },
    permission_suggestions: [{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "curl -sI https://example.com" }], behavior: "allow", destination: "localSettings" }],
  };
  expect(read("permission-request", request)).toEqual({
    kind: "permission-asked", cwd: "/w/T1", session: "d2e7",
    call: { tool: "Bash", target: "curl -sI https://example.com", action: "run", rule: "Bash(curl *)", transcript: "/t/d2e7.jsonl" },
  });
  const denied = { tool_name: "Bash", tool_input: { command: "gh pr merge 41" }, tool_use_id: "toolu_1", reason: "Destructive" };
  expect(read("permission-denied", denied)).toMatchObject({ kind: "permission-refused", call: { id: "toolu_1", reason: "Destructive", rule: "Bash(gh pr merge *)" } });
  expect(read("permission-denied", {})).toBeUndefined();
  expect(read("subagent-stop", {})).toBeUndefined();
});

test("replies are the hook JSON Claude Code reads", () => {
  const start = { kind: "session-start" as const, cwd: "/r" };
  expect(JSON.parse(writeReply(start, { context: "hello" })!)).toEqual({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: "hello" } });
  const before = { kind: "before-call" as const, cwd: "/r", call: { kind: "other" as const } };
  expect(JSON.parse(writeReply(before, { refuse: "no" })!)).toEqual({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "no" } });
  expect(writeReply(before, {})).toBe("{}");
  const end = { kind: "turn-end" as const, cwd: "/r" };
  expect(JSON.parse(writeReply(end, { keepGoing: "call watch" })!)).toEqual({ decision: "block", reason: "call watch" });
  expect(JSON.parse(writeReply(end, { warn: "careful" })!)).toEqual({ systemMessage: "careful" });
  expect(writeReply(end, {})).toBe("{}");
});

describe("the PreToolUse hook fails closed", () => {
  const { matcher, hooks: [entry] } = hooks.hooks.PreToolUse[0]!;
  const WORKER = { FOREMAN_ROLE: "worker", FOREMAN_TASK: "T1" };

  // Runs the hook the way Claude Code does: its command through sh, with the call on stdin.
  async function runHook(input: string | object, { root = pluginRoot, env = WORKER, cwd = tmpdir(), path = process.env.PATH! }: { root?: string; env?: Record<string, string>; cwd?: string; path?: string } = {}) {
    const inherited = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("FOREMAN_"))) as Record<string, string>;
    const proc = Bun.spawn(["/bin/sh", "-c", entry!.command], {
      cwd,
      env: { ...inherited, CLAUDE_PLUGIN_ROOT: root, ...env, PATH: path },
      stdin: new TextEncoder().encode(typeof input === "string" ? input : JSON.stringify(input)),
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    const denied = code === 0 && stdout.trim() !== "" && JSON.parse(stdout).hookSpecificOutput?.permissionDecision === "deny";
    return { code, stdout: stdout.trim(), stderr, blocked: code !== 0 || denied };
  }

  const fakeRoot = (script: string) => {
    const root = mkdtempSync(join(tmpdir(), "foreman-hook-"));
    mkdirSync(join(root, "bin"));
    writeFileSync(join(root, "bin", "foreman"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    return root;
  };
  const bash = (command: string, cwd: string) => ({ cwd, tool_name: "Bash", tool_input: { command } });

  function workerRepo() {
    const repo = tempRepo();
    create(repo, { id: "T1", status: "running", branch: "foreman/T1", base: "main", worktree: repo.root, owns: ["**"], socket: "", createdAt: "" });
    return repo.root;
  }

  test("it runs on every tool that edits or runs a command, and Claude Code blocks the call when it fails", () => {
    expect(matcher.split("|")).toEqual(["Edit", "Write", "MultiEdit", "NotebookEdit", "Bash"]);
    expect(entry).toMatchObject({ type: "command", onFailure: "block" });
  });

  test("an allowed call gets an answer and a refused one a deny, both with exit 0", async () => {
    const cwd = workerRepo();
    expect(await runHook(bash("git status", cwd))).toMatchObject({ code: 0, stdout: "{}" });
    for (const command of ["git push", "gh pr merge 1", "gh pr ready 1", "gh api -X POST repos/o/r/issues", "foreman status", "echo {} > .foreman/config.json"]) {
      const { code, stdout } = await runHook(bash(command, cwd));
      expect([command, code, JSON.parse(stdout).hookSpecificOutput]).toEqual([command, 0, expect.objectContaining({ permissionDecision: "deny" })]);
    }
  });

  test("a reason with quotes and backslashes reaches Claude Code whole", async () => {
    const reply = JSON.stringify({ a: 'say "\\n" and %s' });
    expect((await runHook("{}", { root: fakeRoot(`cat <<'EOF'\n${reply}\nEOF`) })).stdout).toBe(reply);
  });

  test("bad input, a crash, no answer and a missing hook or bun all block", async () => {
    const cwd = workerRepo();
    const call = bash("ls", cwd);
    const noBun = { path: "/usr/bin:/bin" };
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "foreman-no-repo-")));
    for (const [what, run] of Object.entries({
      "bad JSON": runHook("{not json"),
      "empty input": runHook(""),
      "no command": runHook({ cwd, tool_name: "Bash", tool_input: {} }),
      "a working directory that's gone": runHook(bash("ls", "/no/such/dir")),
      "a working directory outside a repo": runHook(bash("ls", outside)),
      "an unknown role": runHook(call, { env: { FOREMAN_ROLE: "workr" } }),
      "an unknown task": runHook(call, { env: { FOREMAN_ROLE: "worker", FOREMAN_TASK: "T9" } }),
      "missing bun": runHook(call, noBun),
      "missing hook": runHook(call, { root: "/no/such/plugin" }),
      "a crash": runHook(call, { root: fakeRoot("echo boom >&2; exit 1") }),
      "a crash after an answer": runHook(call, { root: fakeRoot("echo '{}'; exit 1") }),
      "a kill": runHook(call, { root: fakeRoot("kill -9 $$") }),
      "silence": runHook(call, { root: fakeRoot("exit 0") }),
      "half an answer": runHook(call, { root: fakeRoot("echo '{\"hookSpecificOutput\":'") }),
      "chatter": runHook(call, { root: fakeRoot("echo fine") }),
    })) expect([what, (await run).blocked]).toEqual([what, true]);
    rmSync(outside, { recursive: true });
  }, 30_000);

  test("a session Foreman didn't start is never blocked, whatever is broken or wherever it runs", async () => {
    const outside = mkdtempSync(join(tmpdir(), "foreman-no-repo-"));
    const ordinary = { env: {} };
    for (const run of [
      runHook(bash("git push", outside), ordinary),
      runHook("{not json", ordinary),
      runHook(bash("ls", outside), { ...ordinary, path: "/usr/bin:/bin" }),
      runHook(bash("ls", outside), { ...ordinary, root: "/no/such/plugin" }),
      runHook(bash("ls", outside), { ...ordinary, root: fakeRoot("exit 1") }),
      runHook(bash("ls", outside), { env: { FOREMAN_ROLE: "" }, root: fakeRoot("exit 1") }),
    ]) expect(await run).toMatchObject({ code: 0, stdout: "" });
  });
});
