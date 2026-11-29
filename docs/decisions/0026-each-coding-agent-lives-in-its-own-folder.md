# ADR-0026: Each coding agent lives in its own folder under src/agents, so adding Codex or OpenCode touches one folder

## Status

Accepted

## Date

2026-11-29

## Context

Claude Code specific code is spread over about twenty files in `src/`, so adding a second coding agent, such as Codex or OpenCode, would touch all of them. Terminals solved the same problem with one folder each (ADR 5). The root `agents/` folder reads like a place agents should look, when it holds Foreman's own role prompts. As a Claude Code plugin agents folder, it also offers `foreman:orchestrator` and `foreman:worker` as subagents in every session that loads the plugin.

## Decision

Each coding agent integration lives in its own folder under `src/agents/`, next to its contract in `src/agent.ts`. Claude Code's folder is `src/agents/claude/`. Terminal integrations move from `src/integrations/` to `src/terminals/`, next to `src/terminal.ts`, so both kinds read the same way.

The role prompts for the orchestrator, the worker and the reviewer live in a top-level `prompts/` folder with no frontmatter. Each agent adds its own lines from `src/agents/<name>/prompts/`. Claude Code loads them inline with `--agents` plus `--agent`, so the root `agents/` folder goes, and `plugin.json` points `hooks` at a file under `src/`, so the root `hooks/` folder goes too. `.claude-plugin/` and `skills/` stay at the root, because Claude Code installs the plugin from there.

Foreman picks the agent from `FOREMAN_AGENT`, then `"agent"` in `.foreman/config.json`, then Claude Code.

## Alternatives Considered

### Both kinds under src/integrations/

- Pros: One folder for everything Foreman plugs into.
- Cons: An extra level on every path, and "integrations" says nothing.
- Rejected: `src/terminals/` and `src/agents/` say what they hold.

### Keep src/integrations/ for terminals beside a new src/agents/

- Pros: No move for the terminals.
- Cons: Two folders of the same kind with differently shaped names.
- Rejected: The layout should read the same for both kinds.

### Prompts inside src/

- Pros: Everything Foreman ships sits under one folder.
- Cons: Prompts are text that sessions read, not code Foreman runs.
- Rejected: A top-level `prompts/` folder keeps code and prompts apart.

### Keep --agent foreman:<role> from a plugin agents folder

- Pros: No change to how sessions start.
- Cons: It offers the roles as subagents in every session that loads the plugin.
- Rejected: It stays only as a fallback, with `plugin.json` listing the prompt files.

## Consequences

- Adding an agent means adding one folder under `src/agents/` that implements `src/agent.ts`.
- The Homebrew formula's list of top-level folders changes with the move.
- The full layout and the table of what moves where are in `docs/design/agent-layout.md`.
