import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Agent } from "../agent.ts";
import { loadConfig } from "../config.ts";
import { findRepo } from "../paths.ts";
import type { Env } from "../terminal.ts";

export const DEFAULT_AGENT = "claude";

/** The folders here that hold an `index.ts`; the folder name is what `FOREMAN_AGENT` and `"agent"` in config select. */
export function availableAgents(root = import.meta.dir): string[] {
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(root, entry.name, "index.ts")))
    .map((entry) => entry.name)
    .sort();
}

// Unlike a terminal there's nothing to detect: Foreman starts the agent, so it never runs inside one it didn't choose.
export function pickAgent(env: Env = process.env, configured = configuredAgent): string {
  return env.FOREMAN_AGENT || configured() || DEFAULT_AGENT;
}

function configuredAgent(): string | undefined {
  try {
    return loadConfig(findRepo()).agent;
  } catch {
    return undefined;
  }
}

const loaded = new Map<string, Agent>();
let chosen: string | undefined;

// The status pane asks for the agent once per task and block on every render, and finding the repo's config runs git each time.
export function agentName(): string {
  return (chosen ??= pickAgent());
}

/** The coding agent every session in this repo runs in, worked out once per process. */
export function agent(name = agentName(), root = import.meta.dir): Agent {
  const key = join(root, name);
  const found = loaded.get(key);
  if (found) return found;
  const available = availableAgents(root);
  if (!available.includes(name)) throw new Error(`there's no coding agent called "${name}". Foreman has: ${available.join(", ")}`);
  loaded.set(key, load(name, root));
  return loaded.get(key)!;
}

function load(name: string, root: string): Agent {
  const exports = require(join(root, name, "index.ts")) as Record<string, unknown>;
  const found = [exports[name], exports.default, ...Object.values(exports)].find(isAgent);
  if (!found) throw new Error(`src/agents/${name}/index.ts must export an Agent, either as default or named "${name}"`);
  return found;
}

function isAgent(value: unknown): value is Agent {
  const candidate = value as Partial<Agent> | undefined;
  return typeof candidate?.command === "function" && typeof candidate.history === "function" && typeof candidate.name === "string";
}
