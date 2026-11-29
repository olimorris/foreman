import { channelPlugin, loadConfig, telegramPlugins } from "./config.ts";
import { loadSessions, sessionsFile, transcripts } from "./transcripts.ts";
import { checkModel } from "./brief.ts";
import { existsSync } from "node:fs";
import { basename } from "node:path";
import { run } from "./exec.ts";
import { findRepo, pluginArgs, socketPath, type Repo } from "./paths.ts";
import type { Terminal } from "./terminal.ts";
import { skillsPluginArgs } from "./skills.ts";
import { SERVER_NAME } from "./mcp.ts";
import { TOOLS } from "./tools/index.ts";
import { toolsFor, type Tool } from "./tools/tool.ts";

export function opensStatusPane(repo: Repo, noStatusPaneFlag = false): boolean {
  return !noStatusPaneFlag && loadConfig(repo).statusPane !== false;
}

// A bad name would otherwise only fail inside the new session, after its tab has already opened.
export function orchestratorModel(repo: Repo, flag?: string): string | undefined {
  if (flag !== undefined) {
    try {
      checkModel(flag);
    } catch (err) {
      throw new Error(`--model: ${(err as Error).message}`);
    }
    return flag;
  }
  const model = loadConfig(repo).orchestratorModel;
  try {
    if (model !== undefined) checkModel(model);
  } catch (err) {
    throw new Error(`orchestratorModel in .foreman/config.json: ${(err as Error).message}`);
  }
  return model;
}

// The installed Telegram plugins when the repo turns pings on, or false to leave the plugin as the user set it.
export function orchestratorTelegram(repo: Repo): string[] | false {
  return loadConfig(repo).telegram ? telegramPlugins() : false;
}

export function orchestratorPlugins(repo: Repo): string[] {
  return [...pluginArgs(), ...skillsPluginArgs(repo)];
}

// Every built-in tool's definition rides along on every request, and the user's full set cost about 12K tokens on the first prompt.
export const ORCHESTRATOR_BUILTINS = ["Bash", "Read", "Edit", "Write", "Glob", "Grep", "Skill", "WebSearch", "WebFetch", "AskUserQuestion", "Artifact", "REPL", "Poll"];

export function orchestratorAllowedTools(tools: Tool[] = TOOLS): string[] {
  return toolsFor(tools, "orchestrator").map((t) => `mcp__${SERVER_NAME}__${t.name}`);
}

// claude --resume with an id it has no transcript for exits at once, which would leave the user an empty tab.
export function lastOrchestratorSession(repo: Repo, hasTranscript = (id: string) => transcripts(repo).exists(id)): string | undefined {
  return loadSessions(sessionsFile(repo)).findLast(hasTranscript);
}

export function orchestratorCommand(plugin: string[], socket: string, model?: string, telegram: string[] | false = orchestratorTelegram(findRepo()), resume?: string): string[] {
  const channel = telegram && channelPlugin(telegram);
  return [
    "env", "FOREMAN_ROLE=orchestrator",
    "claude", ...plugin,
    ...(resume ? ["--resume", resume] : []),
    "--agent", "foreman:orchestrator",
    ...(model ? ["--model", model] : []),
    "--tools", ...ORCHESTRATOR_BUILTINS,
    // The user's other MCP servers cost about 13K tokens on the first prompt, but strict mode also drops the Telegram plugin's server, so a run with pings keeps them.
    ...(channel ? [] : ["--strict-mcp-config"]),
    "--allowedTools", ...orchestratorAllowedTools(),
    // The CLI is the user's, such as foreman budget reset, so the orchestrator can't raise its own spending room.
    "--disallowedTools", "Bash(foreman *)",
    // Messages from Telegram only reach a session started with --channels, and only one copy of the plugin may load, since each kills the other's bot.
    ...(channel ? [
      "--channels", `plugin:${channel}`,
      "--settings", JSON.stringify({ enabledPlugins: Object.fromEntries([...telegram, channel].map((p) => [p, p === channel])) }),
    ] : []),
    "--messaging-socket-path", socket,
    "-n", "foreman",
  ];
}

const shellQuote = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;

// bin/foreman runs this once foreman up exits, so claude replaces it and the user's shell waits on claude itself.
export function handoffCommand(cmd: string[], cwd: string): string {
  return `cd ${shellQuote(cwd)} && exec ${cmd.map(shellQuote).join(" ")}`;
}

export function orchestratorSessionName(repo: Repo): string {
  return `foreman-${basename(repo.root)}`;
}

// A socket file outlives a session that crashed, so only a connection that's accepted counts as running.
export function socketAnswers(path: string): boolean {
  return existsSync(path) && run(["nc", "-U", "-w", "1", path]).code === 0;
}

export function orchestratorRunning(repo: Repo, answers = socketAnswers): boolean {
  return answers(socketPath(repo, "orchestrator"));
}

export type Start =
  | { refused: string }
  | { here: string; pane?: string }
  | { newSession: string };

// Inside a terminal Foreman drives, the orchestrator takes the user's pane, so worker tabs land in the session they already work in.
export function whereToStart(repo: Repo, term: Terminal, running = orchestratorRunning(repo)): Start {
  if (running) return { refused: "The orchestrator is already running for this repo. Switch to its pane, or quit it before running foreman up again." };
  const session = term.currentSession();
  if (session) return { here: session, pane: term.currentPane?.() };
  const name = orchestratorSessionName(repo);
  const existing = term.findSession(name);
  if (existing) return { refused: `${term.name} session ${name} already exists (${existing}). Switch to it, or close it before running foreman up again.` };
  return { newSession: name };
}
