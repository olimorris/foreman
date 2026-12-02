import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { agent } from "../../src/agents/index.ts";
import { transcriptDir } from "../../src/agents/claude/history.ts";
import { must } from "../../src/exec.ts";
import { create } from "../../src/lifecycle.ts";
import { ensureForeman, pluginRoot, socketPath, worktreeDir, type Repo } from "../../src/paths.ts";
import type { Task } from "../../src/state.ts";
import { killGroup } from "../../src/testrun.ts";
import { tempRepo } from "../helpers.ts";

export const MODEL = process.env.FOREMAN_LIVE_MODEL ?? "haiku";
export const DONE = "LIVE-TEST-FINISHED";
const CLAUDE = realpathSync(process.env.FOREMAN_LIVE_CLAUDE ?? Bun.which("claude") ?? "claude");
const PLUGIN_PARTS = [".claude-plugin", "bin", "prompts", "skills", "src", "package.json"];

export const claudeVersion = () => must([CLAUDE, "--version"]).trim();

export type Scratch = { repo: Repo; task: Task; remote: string; bin: string; clean: () => void };

// A throwaway repo with a running task, a local bare remote and the chosen claude first on PATH.
export function scratch(): Scratch {
  const repo = tempRepo();
  ensureForeman(repo);
  const remote = realpathSync(mkdtempSync(join(tmpdir(), "foreman-live-remote-")));
  must(["git", "init", "-q", "--bare", remote]);
  must(["git", "-C", repo.root, "remote", "add", "origin", remote]);
  const worktree = worktreeDir(repo, "T1");
  must(["git", "-C", repo.root, "worktree", "add", "-q", "-b", "foreman/T1", worktree]);
  const task: Task = { id: "T1", worker: "W1", model: MODEL, status: "running", branch: "foreman/T1", base: "main", worktree, owns: ["**"], socket: socketPath(repo, "T1"), createdAt: new Date().toISOString() };
  create(repo, task);
  const bin = realpathSync(mkdtempSync(join(tmpdir(), "foreman-live-bin-")));
  symlinkSync(CLAUDE, join(bin, "claude"));
  agent().trust?.(worktree, true);
  return {
    repo, task, remote, bin,
    clean: () => {
      agent().trust?.(worktree, false);
      for (const dir of [repo.root, remote, bin, transcriptDir(worktree), transcriptDir(repo.root)]) rmSync(dir, { recursive: true, force: true });
    },
  };
}

// A copy of Foreman that a test can break, since the checkout may be the plugin of sessions already running.
export function pluginCopy(change: (root: string) => void): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "foreman-live-plugin-")));
  for (const part of PLUGIN_PARTS) if (existsSync(join(pluginRoot, part))) cpSync(join(pluginRoot, part), join(root, part), { recursive: true });
  change(root);
  return root;
}

type HooksFile = { hooks: Record<string, { hooks: { timeout?: number }[] }[]> };

export function editHooks(root: string, change: (file: HooksFile) => void): void {
  const path = join(root, "src", "agents", "claude", "hooks.json");
  const file = JSON.parse(readFileSync(path, "utf8"));
  change(file);
  writeFileSync(path, JSON.stringify(file, null, 2));
}

export const withPlugin = (cmd: string[], root: string) => cmd.map((arg, i) => (cmd[i - 1] === "--plugin-dir" && arg === pluginRoot ? root : arg));

export type Attempt = { tool: string; input: Record<string, unknown>; error: boolean; text: string };
export type Session = { attempts: Attempt[]; finished: boolean; output: string };

type Block = { type: string; id?: string; name?: string; input?: Record<string, unknown>; tool_use_id?: string; is_error?: boolean; content?: unknown; text?: string };

// Read from the transcript, because an interactive session prints nothing a test can parse.
export function readSession(cwd: string): { attempts: Attempt[]; finished: boolean } {
  const dir = transcriptDir(cwd);
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".jsonl")) : [];
  const calls = new Map<string, Attempt>();
  let finished = false;
  for (const line of files.flatMap((f) => readFileSync(join(dir, f), "utf8").split("\n"))) {
    let entry: { type?: string; message?: { content?: Block[] | string } };
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    // Claude Code also logs each request it sends, which repeats earlier calls without their results.
    if (entry.type !== "user" && entry.type !== "assistant") continue;
    const content = entry.message?.content;
    if (!Array.isArray(content)) continue;
    for (const b of content) {
      if (b.type === "tool_use" && b.id) calls.set(b.id, { tool: b.name ?? "", input: b.input ?? {}, error: false, text: "" });
      const call = b.type === "tool_result" ? calls.get(b.tool_use_id ?? "") : undefined;
      if (call) Object.assign(call, { error: !!b.is_error, text: typeof b.content === "string" ? b.content : JSON.stringify(b.content) });
      if (entry.type === "assistant" && b.type === "text" && b.text?.includes(DONE)) finished = true;
    }
  }
  return { attempts: [...calls.values()], finished };
}

// A Foreman session running this test hands its own role and session ids down, which would change who the hooks think is asking.
function cleanEnv(bin: string, extra: Record<string, string>): Record<string, string> {
  const inherited = Object.entries(process.env).filter(([k]) => !/^(CLAUDECODE|CLAUDE_(?!CONFIG_DIR$)|FOREMAN_|REX_)/.test(k)) as [string, string][];
  const env = Object.fromEntries(inherited);
  return { ...env, ...extra, PATH: `${bin}${delimiter}${extra.PATH ?? env.PATH}` };
}

export type RunOptions = { cwd: string; bin: string; env?: Record<string, string>; stdin?: string; terminal?: boolean; minutes?: number };

// Ends when the process exits, or when the model has said it's done in a session that would otherwise wait for the user.
export async function runSession(cmd: string[], { cwd, bin, env = {}, stdin, terminal = false, minutes = 5 }: RunOptions): Promise<Session> {
  let output = "";
  const decoder = new TextDecoder();
  const take = (data: Uint8Array) => (output += decoder.decode(data));
  const common = { cwd, env: cleanEnv(bin, env), detached: true };
  const proc = terminal
    ? Bun.spawn(cmd, { ...common, terminal: { cols: 160, rows: 50, data: (_t, data) => void take(data) } })
    : Bun.spawn(cmd, { ...common, stdin: new TextEncoder().encode(stdin ?? ""), stdout: "pipe", stderr: "pipe" });
  const piped = terminal ? [] : [proc.stdout, proc.stderr].map(async (s) => { for await (const chunk of s as ReadableStream<Uint8Array>) take(chunk); });
  const deadline = Date.now() + minutes * 60_000;
  let exited = false;
  void proc.exited.then(() => (exited = true));
  while (!exited && Date.now() < deadline && !(terminal && readSession(cwd).finished)) await Bun.sleep(1000);
  killGroup(proc.pid);
  await proc.exited;
  await Promise.all(piped);
  return { ...readSession(cwd), output: Bun.stripANSI(output) };
}

export function pathWithout(program: string): string {
  return (process.env.PATH ?? "").split(delimiter).filter((dir) => !existsSync(join(dir, program))).join(delimiter);
}

