import type { Price } from "./cost.ts";
import type { LimitHit } from "./limits.ts";
import type { PermissionBlock, Role, Who } from "./permissions.ts";
import type { Check, Env } from "./terminal.ts";

/** What a session may do without asking. Each agent maps it onto its own permission system. */
export type Grants = {
  /** The built-in abilities the session has at all. It gets none outside this list. */
  abilities: ("read" | "search" | "edit" | "shell" | "web" | "ask-user" | "skills" | "subagents")[];
  /** What happens to a call no rule here allows: the user is asked, the agent's own safety check judges it, or it's refused. */
  otherwise: "ask" | "judge" | "refuse";
  /** Shell command prefixes the session runs without asking, such as "git commit". */
  allowShell: string[];
  /** Shell command prefixes the session never runs, whatever else would allow them, such as "foreman". */
  denyShell: string[];
  /** Folders outside the working directory the session may read. */
  readDirs: string[];
};

/** Foreman's MCP server, which the agent starts for the session so it can call Foreman's tools. */
export type ToolServer = { name: string; command: string; args: string[]; env: Env; tools: string[] };

/** An orchestrator or worker session the user can watch and type into. */
export type Launch = {
  role: "orchestrator" | "worker";
  cwd: string;
  /** The session's name where the agent shows one, such as "foreman T3". */
  label: string;
  /** The role's shared prompt from prompts/, which the agent adds its own lines to. */
  prompt: string;
  /** The first user message, such as where the worker's brief is. */
  message?: string;
  model?: string;
  /** A session id to carry on from, as recorded from a session-start event. */
  resume?: string;
  /** Where Foreman sends messages into the running session. */
  socket: string;
  server: ToolServer;
  grants: Grants;
  /** Folders of the user's own skills, one skill per subfolder. */
  skills: string[];
  /** Variables the session must not inherit, such as the terminal's session ids. */
  unsetEnv: string[];
  /** Turns on pings to the user's phone, for the orchestrator alone. */
  pings?: boolean;
};

/** One reviewer round: a session with no one to ask, which reads its prompt on stdin and prints a verdict. */
export type ReviewLaunch = {
  cwd: string;
  /** The reviewer's shared prompt from prompts/reviewer.md. */
  prompt: string;
  /** The JSON Schema the verdict must match. */
  schema: object;
  model?: string;
  /** Dollars the round may spend before the agent stops it. */
  budget?: number;
  grants: Grants;
};

/** What a finished reviewer round printed, read into Foreman's terms. */
export type ReviewOutput = { verdict?: unknown; limit?: LimitHit; blocks: Omit<PermissionBlock, keyof Who>[] };

/** A tool call in Foreman's terms, so hook decisions don't depend on one agent's tool names. */
export type Call =
  | { kind: "edit"; paths: string[] }
  | { kind: "shell"; command: string }
  | { kind: "other"; tool: string; target: string };

/** An agent event Foreman acts on. Each agent delivers them its own way, such as Claude Code's hooks. */
export type AgentEvent =
  | { kind: "session-start"; session: string; cwd: string }
  | { kind: "before-call"; call: Call; cwd: string }
  | { kind: "permission-asked"; call: Call; session: string; transcript?: string }
  | { kind: "permission-refused"; call: Call; id: string; reason?: string; transcript?: string }
  | { kind: "turn-end"; cwd: string };

/** Foreman's answer to an event: context for a new session, a refused call, or a turn that may not end yet. */
export type EventReply = { context?: string; refuse?: string; keepGoing?: string; warn?: string };

export type Reply = { model: string; at: number; usd?: number };
export type Activity = { what: string; since: number; idle: boolean };

/** What a session has done so far, read from the agent's own record of it. */
export type History = {
  /** Every model reply, priced in dollars where the model's price is known. */
  replies(since?: number): Reply[];
  /** When the session last replied, to tell a hung worker from a busy one. */
  lastReply(): number | undefined;
  /** What the session is doing right now, for the status pane. */
  activity(): Activity | undefined;
  /** The usage limit the session is waiting on, if its last reply hit one. */
  limit(): LimitHit | undefined;
  /** Calls the agent refused that no event reported, such as auto mode refusals. */
  blocks(who: Who): PermissionBlock[];
  /** Whether a session id can be resumed. */
  exists(session: string): boolean;
};

export type Agent = {
  name: string;
  /** Binaries that must be on PATH for this agent. */
  requires: string[];
  /** Requirements `foreman doctor` can't check as binaries on PATH, such as the agent's version. */
  checks?(): Check[];
  /** Throws when the agent wouldn't accept the model name, before a session starts with it. */
  checkModel(model: string): void;
  /** A model id as a person would say it, such as "Opus 5.5". */
  modelName(id: string): string;
  /** The command that starts an orchestrator or worker session in a terminal tab. */
  command(launch: Launch): string[];
  /** The command that runs one reviewer round. */
  reviewCommand(review: ReviewLaunch): string[];
  readReview(stdout: string, stderr: string, at: number): ReviewOutput;
  /** Delivers a message into a running session, or false when the session can't take one. Foreman then types into its tab. */
  send(socket: string, text: string): boolean;
  /** Reads a session's history from the sessions Foreman recorded for this working directory, with the repo's price overrides. */
  history(cwd: string, sessions: string[], prices?: Record<string, Price>): History;
  /** Reads an event the agent sent to `foreman hook`, or undefined for one Foreman ignores. */
  readEvent(name: string, input: string): AgentEvent | undefined;
  /** Writes Foreman's reply to an event in the form the agent reads. */
  writeReply(event: AgentEvent, reply: EventReply): string;
  /** The rule the user would add to let a refused call through, such as `Bash(gh pr merge *)`, and where to add it. */
  allowRule(block: Pick<PermissionBlock, "tool" | "target">, role: Role): string;
  /** Marks a worktree as trusted so the agent doesn't stop the session to ask. Optional for agents that never ask. */
  trust?(dir: string, trusted: boolean): void;
};
