import type { Config } from "./config.ts";
import type { LimitHit } from "./limits.ts";
import type { Action, BlockKind, PermissionBlock, Who } from "./permissions.ts";
import type { Skill } from "./skills.ts";
import type { Check, Env } from "./terminal.ts";

export type Price = { input: number; output: number; cacheRead: number };

/** What a session may run without asking, on top of what its role allows. Each agent maps it onto its own permission system. */
export type Grants = {
  /** Shell command prefixes the session runs without asking, such as "git commit". */
  allowShell: string[];
  /** Shell command prefixes the session never runs, whatever else would allow them, such as "foreman". */
  denyShell: string[];
  /** Folders outside the working directory the session may read. */
  readDirs: string[];
};

/** Foreman's MCP server, which the agent starts for the session so it can call Foreman's tools. */
export type ToolServer = { name: string; command: string; args: string[]; env: Env; tools: string[] };

/** A worker never gets these. Foreman pushes and opens PRs from the orchestrator's own session, so a brief that hijacks a worker finds no token to leak. */
export const GITHUB_TOKENS = ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"];

/** An orchestrator or worker session the user can watch and type into. */
export type Launch = {
  role: "orchestrator" | "worker";
  /** The session's name where the agent shows one, such as "foreman T3". */
  label: string;
  /** The role's shared prompt from prompts/, which the agent adds its own lines to. */
  prompt: string;
  /** The first message, such as where the worker's brief is. */
  message?: string;
  model?: string;
  /** A session id to carry on from, as recorded from a session-start event. */
  resume?: string;
  /** Where Foreman sends messages into the running session. */
  socket: string;
  server: ToolServer;
  grants: Grants;
  /** The user's own skills, which the session loads as well as Foreman's. */
  skills: Skill[];
  /** The repo's .foreman folder, where the agent may keep files the session needs. */
  foreman: string;
  /** Variables the session gets, such as FOREMAN_ROLE. */
  env: Env;
  /** Variables the session must not inherit, such as the terminal's session ids. A worker must not inherit GITHUB_TOKENS either, whatever this holds. */
  unsetEnv: string[];
  /** Turns on pings to the user's phone, for the orchestrator alone. */
  pings?: boolean;
};

/** One reviewer round: a session with no one to ask, which reads the review request on stdin and prints a verdict. */
export type ReviewLaunch = {
  /** The reviewer's shared prompt from prompts/reviewer.md. */
  prompt: string;
  /** The JSON Schema the verdict must match. */
  schema: object;
  model?: string;
  /** Dollars the round may spend before the agent stops it. */
  budget?: number;
  grants: Grants;
};

/** The foreman interview session: interactive, in the user's tab, able only to read, ask the user and call Foreman's interview tool. */
export type InterviewLaunch = {
  /** Foreman's interview prompt from prompts/interview.md. */
  prompt: string;
  /** The first message: what the session knows about the repo's settings. */
  message: string;
  model?: string;
  server: ToolServer;
  /** The user's own skills, so the session sees their adr skill. */
  skills: Skill[];
  /** The repo's .foreman folder, where the agent may keep files the session needs. */
  foreman: string;
  /** Variables the session gets, such as FOREMAN_ROLE. */
  env: Env;
};

/** What a finished reviewer round printed, read into Foreman's terms. `answers` holds what may be the verdict, best first. */
export type ReviewOutput = { answers: unknown[]; limit?: LimitHit; blocks: BlockedCall[]; usd: number; models: string[] };

/** A tool call in Foreman's terms, so hook decisions don't depend on one agent's tool names. */
export type Call =
  | { kind: "edit"; paths: string[] }
  | { kind: "shell"; command: string }
  | { kind: "other" };

/** A call a permission stopped, described for the user. */
export type BlockedCall = {
  /** The agent's own id for the call, when it has one. */
  id?: string;
  at?: string;
  /** How the agent refused it, for a refusal found in the session's own record. */
  kind?: BlockKind;
  /** The agent's name for the tool, such as Bash. */
  tool: string;
  target: string;
  action: Action;
  /** The rule that would let this call through, in the agent's own syntax. */
  rule: string;
  reason?: string;
  transcript?: string;
};

/** An agent event Foreman acts on. Each agent delivers them its own way, such as Claude Code's hooks. */
export type AgentEvent =
  | { kind: "session-start"; session?: string; cwd: string }
  | { kind: "before-call"; call: Call; cwd: string }
  | { kind: "permission-asked"; call: BlockedCall; session?: string; cwd: string }
  | { kind: "permission-refused"; call: BlockedCall; cwd: string }
  | { kind: "turn-end"; cwd: string };

/** Foreman's answer to an event: context for a new session, a refused call, a turn that may not end yet, or a warning for the user. */
export type EventReply = { context?: string; refuse?: string; keepGoing?: string; warn?: string };

/** One model reply, priced in dollars when the model's price is known. */
export type Reply = { model: string; at: number; usd?: number };
export type Activity = { what: string; since: number; idle: boolean };

/** What a session has done so far, read from the agent's own record of it. */
export type History = {
  /** Every model reply since a time, priced with the repo's overrides. The agent leaves out replies it made up itself, such as error notices. */
  replies(since?: number): Reply[];
  /** When the session replied, for the timeline's quiet stretches. */
  replyTimes(): number[];
  /** When the session last replied, to tell a hung worker from a busy one. */
  lastReply(): number | undefined;
  /** Every model id the session replied with. */
  models(): string[];
  /** What the session is doing right now, for the status pane. */
  activity(): Activity | undefined;
  /** The usage limit the session is waiting on, if its last reply hit one. */
  limit(): LimitHit | undefined;
  /** Calls the agent refused that no event reported, such as auto mode refusals. */
  blocks(): BlockedCall[];
  /** Whether a session id can be resumed. */
  exists(session: string): boolean;
};

/** An owned path as a task was given it, with the repo files it stands for. */
export type OwnedPath = { path: string; files: string[] };

/** What the agent needs to check a task's owned paths against the permission settings its worker will load. */
export type PathCheck = { root: string; worktree: string; home: string; owned: OwnedPath[] };

/** An owned path the agent's permissions make a worker ask about or refuse. `file` is the matching file when the owned path is a glob or folder. */
export type PathFinding = { owned: string; file?: string; outcome: "ask" | "deny"; rule: string; settings: string };

export type Agent = {
  name: string;
  /** Binaries that must be on PATH for this agent. */
  requires: string[];
  /** Requirements `foreman doctor` can't check as binaries on PATH, such as the agent's version. */
  checks?(config: Config): Check[];
  /** Throws when the agent wouldn't accept the model name, before a session starts with it. */
  checkModel(model: string): void;
  /** A model id as a person would say it, such as "Opus 5.5", or the id itself when the agent doesn't know it. */
  modelName(id: string): string;
  /** What the session runs on when no model is set, as in "on Claude Code's default model". */
  defaultModel: string;
  /** The command that starts an orchestrator or worker session in a terminal tab. */
  command(launch: Launch): string[];
  /** The command that runs one reviewer round. */
  reviewCommand(review: ReviewLaunch): string[];
  /** The command that runs foreman interview in the current tab. An agent without one can't run the interview. */
  interview?(launch: InterviewLaunch): string[];
  readReview(stdout: string, stderr: string, at: number): ReviewOutput;
  /** Delivers a message into a running session, or false when the session can't take one. Foreman then types into its tab. */
  send(socket: string, text: string): boolean;
  /** Reads a session's history from the sessions Foreman recorded for this working directory. */
  history(cwd: string, sessions: string[], prices?: Record<string, Price>): History;
  /** Whether the user has answered a prompt, or let a refused call through, since the block was recorded. */
  settled(block: PermissionBlock): boolean;
  /** Reads an event the agent sent to `foreman hook`, or undefined for one Foreman ignores. */
  readEvent(name: string, input: string): AgentEvent | undefined;
  /** Writes Foreman's reply to an event in the form the agent reads, or undefined to print nothing. */
  writeReply(event: AgentEvent, reply: EventReply): string | undefined;
  /** Words for a refused call: what refused it, such as "auto mode", and how the user lets it through next time. */
  permissionWords(block: Pick<PermissionBlock, "kind" | "rule"> & Who): { by?: string; allow: string };
  /** Lines for the orchestrator's session-start context when pings are on, in the user's words for when to ping. */
  pingContext?(when: string): string[];
  /** Which owned paths a worker will be asked about or never allowed to edit, by the permission settings it loads. Optional for agents without such settings. */
  pathPermissions?(check: PathCheck): PathFinding[];
  /** Marks a worktree as trusted so the agent doesn't stop the session to ask. Optional for agents that never ask. */
  trust?(dir: string, trusted: boolean): void;
};
