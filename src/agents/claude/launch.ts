import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { GITHUB_TOKENS, type Grants, type InterviewLaunch, type Launch, type ReviewLaunch, type ToolServer } from "../../agent.ts";
import { pluginRoot } from "../../paths.ts";
import type { Skill } from "../../skills.ts";
import { channelPlugin, telegramPlugins, withoutTelegram } from "./telegram.ts";

export const SKILLS_PLUGIN = "user-skills";

export const skillsPluginDir = (foreman: string) => join(foreman, "skills-plugin");

// A marketplace install already loads the plugin, and a second copy would run every hook twice.
export function pluginArgs(root = pluginRoot): string[] {
  return root.includes("/.claude/plugins/") ? [] : ["--plugin-dir", root];
}

// Claude Code loads a --plugin-dir's skills folder in any working directory, and linking each skill back to where it lives keeps the user's files out of every worktree a worker commits from.
export function skillsPluginArgs(skills: Skill[], foreman: string): string[] {
  if (!skills.length) return [];
  const dir = skillsPluginDir(foreman);
  mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
  writeFileSync(join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: SKILLS_PLUGIN, description: "The user's own skills from .foreman/skills and ~/.config/foreman/skills" }, null, 2) + "\n");
  linkSkills(join(dir, "skills"), new Map(skills.map((s) => [s.name, dirname(s.path)])));
  return ["--plugin-dir", dir];
}

// Before global skills, the whole folder was one link to .foreman/skills, and replacing it would write into the user's skills.
function linkSkills(dir: string, targets: Map<string, string>) {
  if (isLink(dir)) unlinkSync(dir);
  mkdirSync(dir, { recursive: true });
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (isLink(path) && readlinkSync(path) !== targets.get(name)) unlinkSync(path);
  }
  for (const [name, target] of targets) {
    try {
      symlinkSync(target, join(dir, name));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
  }
}

function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

// A plugin .mcp.json would start the server in every session a marketplace install loads in, the reviewer's included.
export function mcpArgs(server: ToolServer): string[] {
  return ["--mcp-config", JSON.stringify({ mcpServers: { [server.name]: { type: "stdio", command: server.command, args: server.args, env: server.env } } })];
}

// Claude Code names a server's tools mcp__<server>__<tool>.
export const toolNames = (server: ToolServer) => server.tools.map((t) => `mcp__${server.name}__${t}`);

const shellRule = (prefix: string) => `Bash(${prefix} *)`;

const DESCRIPTIONS: Record<Launch["role"], string> = {
  orchestrator: "Foreman orchestrator. Plans work with the user and runs a small crew of worker sessions in parallel git worktrees for one repo.",
  worker: "Foreman worker. Builds one task from its brief inside its own git worktree.",
};

// Claude Code's own lines for a role, after the prompt every agent shares.
export function rolePrompt(role: "orchestrator" | "worker" | "reviewer" | "interview", shared: string, dir = join(import.meta.dir, "prompts")): string {
  const own = join(dir, `${role}.md`);
  return existsSync(own) ? `${shared.trimEnd()}\n\n${readFileSync(own, "utf8").trim()}\n` : shared;
}

// An inline agent, rather than one in the plugin's agents folder, isn't offered as a subagent in every session that loads Foreman.
function agentArgs(launch: Launch): string[] {
  const name = `foreman-${launch.role}`;
  return ["--agents", JSON.stringify({ [name]: { description: DESCRIPTIONS[launch.role], prompt: rolePrompt(launch.role, launch.prompt) } }), "--agent", name];
}

const envArgs = (launch: Launch) => ["env", ...launch.unsetEnv.flatMap((v) => ["-u", v]), ...Object.entries(launch.env).map(([k, v]) => `${k}=${v}`)];

// Every built-in tool's definition rides along on every request, and the user's full set cost about 12K tokens on the first prompt.
export const ORCHESTRATOR_BUILTINS = ["Bash", "Read", "Edit", "Write", "Glob", "Grep", "Skill", "WebSearch", "WebFetch", "AskUserQuestion", "Artifact", "REPL", "Poll"];

export function command(launch: Launch, telegram = telegramPlugins()): string[] {
  return launch.role === "orchestrator" ? orchestratorCommand(launch, telegram) : workerCommand(launch, telegram);
}

function orchestratorCommand(launch: Launch, telegram: string[]): string[] {
  const channel = launch.pings ? channelPlugin(telegram) : undefined;
  return [
    ...envArgs(launch),
    "claude", ...pluginArgs(), ...skillsPluginArgs(launch.skills, launch.foreman), ...mcpArgs(launch.server),
    ...(launch.resume ? ["--resume", launch.resume] : []),
    ...agentArgs(launch),
    ...(launch.model ? ["--model", launch.model] : []),
    "--tools", ...ORCHESTRATOR_BUILTINS,
    // The user's other MCP servers cost about 13K tokens on the first prompt, but strict mode also drops the Telegram plugin's server, so a run with pings keeps them.
    ...(channel ? [] : ["--strict-mcp-config"]),
    "--allowedTools", ...launch.grants.allowShell.map(shellRule), ...toolNames(launch.server),
    "--disallowedTools", ...launch.grants.denyShell.map(shellRule),
    // Messages from Telegram only reach a session started with --channels, and only one copy of the plugin may load, since each kills the other's bot.
    ...(channel ? [
      "--channels", `plugin:${channel}`,
      "--settings", JSON.stringify({ enabledPlugins: Object.fromEntries([...telegram, channel].map((p) => [p, p === channel])) }),
    ] : []),
    "--messaging-socket-path", launch.socket,
    "-n", launch.label,
  ];
}

function workerCommand(launch: Launch, telegram: string[]): string[] {
  return [
    ...envArgs({ ...launch, unsetEnv: [...launch.unsetEnv, ...GITHUB_TOKENS] }),
    "claude", ...pluginArgs(), ...skillsPluginArgs(launch.skills, launch.foreman), ...mcpArgs(launch.server),
    ...agentArgs(launch),
    ...(launch.model ? ["--model", launch.model] : []),
    "--permission-mode", "auto",
    // Auto mode's classifier weighs the user's global "never commit" rule, but this workflow allows commits on the task branch.
    // Allow rules only reach plain Bash calls: in code mode the classifier judges the whole script first.
    "--allowedTools", ...launch.grants.allowShell.map(shellRule), ...toolNames(launch.server),
    // Without this, auto mode's classifier could still let a worker run commands it was refused, like foreman accept.
    "--disallowedTools", ...launch.grants.denyShell.map(shellRule),
    // The env block in the user's Claude Code settings would set a token again after env -u, and only a later settings source beats it.
    "--settings", JSON.stringify({ env: { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: "0", ...Object.fromEntries(GITHUB_TOKENS.map((t) => [t, ""])) }, includeCoAuthoredBy: false, ...withoutTelegram(telegram) }),
    "--messaging-socket-path", launch.socket,
    "-n", launch.label,
    ...(launch.resume ? ["--resume", launch.resume] : []),
    "--",
    launch.message ?? "",
  ];
}

// With no edit or shell tool, the interview can't write .foreman/config.json even if the user tells it to.
export const INTERVIEW_TOOLS = ["Read", "Glob", "Grep", "Skill", "AskUserQuestion"];

export function interviewCommand(launch: InterviewLaunch, telegram = telegramPlugins()): string[] {
  return [
    "env", ...Object.entries(launch.env).map(([k, v]) => `${k}=${v}`),
    "claude", ...pluginArgs(), ...skillsPluginArgs(launch.skills, launch.foreman), ...mcpArgs(launch.server),
    "--strict-mcp-config",
    ...(launch.model ? ["--model", launch.model] : []),
    "--append-system-prompt", rolePrompt("interview", launch.prompt),
    "--tools", ...INTERVIEW_TOOLS,
    "--allowedTools", "Read", "Glob", "Grep", "Skill", ...toolNames(launch.server),
    ...(telegram.length ? ["--settings", JSON.stringify(withoutTelegram(telegram))] : []),
    "-n", "foreman interview",
    "--",
    launch.message,
  ];
}

const REVIEWER_TOOLS = "Read,Grep,Glob";

export function reviewCommand(review: ReviewLaunch, telegram = telegramPlugins()): string[] {
  return [
    // Not --agent: with it, --json-schema leaves structured_output empty.
    "claude", "-p", ...pluginArgs(), "--output-format", "json", "--json-schema", JSON.stringify(review.schema),
    ...(review.model ? ["--model", review.model] : []),
    ...(review.budget !== undefined ? ["--max-budget-usd", review.budget.toFixed(2)] : []),
    "--append-system-prompt", rolePrompt("reviewer", review.prompt),
    "--tools", REVIEWER_TOOLS, "--allowedTools", REVIEWER_TOOLS, ...readDirs(review.grants),
    ...(telegram.length ? ["--settings", JSON.stringify(withoutTelegram(telegram))] : []),
  ];
}

const readDirs = (grants: Grants) => (grants.readDirs.length ? ["--add-dir", ...grants.readDirs] : []);
