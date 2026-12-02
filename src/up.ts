import type { Launch } from "./agent.ts";
import { agent, agentName } from "./agents/index.ts";
import { loadConfig, mergeLimits, movedKeyLines, withoutChecksLines, type Config } from "./config.ts";
import { policyLines } from "./merging/policy.ts";
import { mergingWarnings, requiredChecks, type ReadRequired } from "./merging/required.ts";
import { history, loadSessions, sessionsFile } from "./sessions.ts";
import { checkModel } from "./brief.ts";
import { existsSync } from "node:fs";
import { basename } from "node:path";
import { run } from "./exec.ts";
import { sharedPrompt, socketPath, type Repo } from "./paths.ts";
import type { Terminal } from "./terminal.ts";
import { loadSkills } from "./skills.ts";
import { toolServer } from "./mcp.ts";

export function opensStatusPane(repo: Repo, noStatusPaneFlag = false): boolean {
  return !noStatusPaneFlag && loadConfig(repo).statusPane !== false;
}

// What foreman up says about the settings before it starts the orchestrator.
export function startLines(repo: Repo, read: ReadRequired = requiredChecks): string[] {
  const config = loadConfig(repo);
  return [...movedKeyLines(config), ...withoutChecksLines(config), ...mergingWarnings(repo, read), ...limitProblem(config), ...policyLines(repo)];
}

function limitProblem(config: Config): string[] {
  try {
    mergeLimits(config);
    return [];
  } catch (err) {
    return [`${(err as Error).message}. Until you fix it, you merge every PR`];
  }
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
  const model = loadConfig(repo).models?.orchestrator;
  try {
    if (model !== undefined) checkModel(model);
  } catch (err) {
    throw new Error(`models.orchestrator in .foreman/config.json: ${(err as Error).message}`);
  }
  return model;
}

// Resuming an id the agent has no record of exits at once, which would leave the user an empty tab.
export function lastOrchestratorSession(repo: Repo, hasTranscript = (id: string) => history(repo).exists(id)): string | undefined {
  return loadSessions(sessionsFile(repo)).findLast(hasTranscript);
}

export function orchestratorLaunch(repo: Repo, socket: string, model?: string, resume?: string): Launch {
  return {
    role: "orchestrator",
    label: "foreman",
    prompt: sharedPrompt("orchestrator"),
    ...(model ? { model } : {}),
    ...(resume ? { resume } : {}),
    socket,
    server: toolServer("orchestrator"),
    // The CLI is the user's, such as foreman budget reset, so the orchestrator can't raise its own spending room.
    grants: { allowShell: [], denyShell: ["foreman"], readDirs: [] },
    skills: loadSkills(repo),
    foreman: repo.foreman,
    env: { FOREMAN_ROLE: "orchestrator", FOREMAN_AGENT: agentName() },
    unsetEnv: [],
    pings: !!loadConfig(repo).telegram,
  };
}

export const orchestratorCommand = (repo: Repo, socket: string, model?: string, resume?: string): string[] => agent().command(orchestratorLaunch(repo, socket, model, resume));

const shellQuote = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;

// bin/foreman runs this once foreman up exits, so the coding agent replaces it and the user's shell waits on the agent itself.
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
