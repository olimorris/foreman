# Agent layout

Foreman only runs Claude Code today, and the Claude Code code is spread across about twenty files in `src/`. This design gathers it into one folder, the same way each terminal already has its own folder, so another coding agent such as Codex or OpenCode can be added as a sibling. Nothing moves yet. `src/agent.ts` holds the proposed interface, and nothing uses it.

## Naming

- Terminals move from `src/integrations/` to `src/terminals/`, and agents get `src/agents/`. Each sits next to its contract: `src/terminal.ts` and `src/agent.ts`.
- Both under `src/integrations/` was rejected. It adds a level to every path, such as `src/integrations/agents/claude/hooks.ts`, and "integrations" tells the reader nothing the two folder names don't.
- Keeping `src/integrations/` for terminals and adding `src/agents/` was rejected, because two folders of the same kind would have different-shaped names.
- The Claude Code folder is `claude`, after its binary, the way `rex` and `ghostty` are named after theirs.
- `GLOSSARY.md` gains **Agent**: the coding tool a session runs in, such as Claude Code. Its _Avoid_ list for **Worker** keeps "agent", since a worker is a session, not the tool.
- Foreman picks the agent from `FOREMAN_AGENT=<folder>`, then `"agent"` in `.foreman/config.json`, then `claude`. Unlike a terminal, there's nothing to detect: Foreman starts the agent, so it never runs inside one it didn't choose. Every session Foreman starts gets `FOREMAN_AGENT` in its environment, so its hooks and MCP server know which agent called them.

## Trees

Today, with the Claude Code pieces marked `*`:

```
.claude-plugin/plugin.json  *  plugin manifest
agents/                     *  orchestrator.md, worker.md (Claude Code agent files)
hooks/hooks.json            *  Claude Code hook wiring
prompts/reviewer.md
skills/                        orchestrator skills (decide, dispatch, intake, recover, review)
src/
  terminal.ts                  Terminal type
  integrations/
    index.ts  README.md
    ghostty/  herdr/  orca/  rex/
  up.ts  spawn.ts  review.ts *  session commands
  transcripts.ts  limits.ts  * transcript reading, limit text
  cost.ts  permissions.ts    * prices, refusal texts, rule syntax
  hooks.ts  mcp.ts  trust.ts * hook JSON, --mcp-config, trust dialog
  paths.ts  skills.ts        * --plugin-dir args, skills plugin
  config.ts  doctor.ts       * Telegram plugin, claude --version
  send.ts  brief.ts          * messaging socket, model names
  deliver.ts  overview.ts    * model display names
  ...                          everything else is agent-neutral
```

Target:

```
.claude-plugin/plugin.json     stays: it's how Claude Code installs Foreman. Points "hooks" at src/agents/claude/hooks.json
prompts/                       every role's shared prompt, no frontmatter
  orchestrator.md  worker.md  reviewer.md
skills/                        stays: Claude Code loads a plugin's skills from here
src/
  terminal.ts                  Terminal type
  terminals/                   was src/integrations/
    index.ts  README.md
    ghostty/  herdr/  orca/  rex/
  agent.ts                     Agent type
  agents/
    index.ts                   finds agents by folder, picks one by FOREMAN_AGENT or config
    README.md                  how to add an agent
    claude/
      index.ts                 the Agent object
      README.md                requirements, setup and what we learned about Claude Code
      launch.ts                session and reviewer commands, grants to flags, MCP and plugin args
      history.ts               transcript reading: replies, activity, limits, refusals
      models.ts                prices, model name checks, display names
      permissions.ts           refusal texts, permission_denials, allow rules
      events.ts                hook input and output JSON
      hooks.json
      messages.ts              the messaging socket
      trust.ts
      telegram.ts              the Telegram plugin and --channels (ADR 6)
      prompts/                 Claude Code's lines for each role
        orchestrator.md  worker.md  reviewer.md
      *.test.ts                tests for the above, as rex.test.ts sits in rex/
```

`agents/` and `hooks/` at the root go away. The Homebrew formula installs `.claude-plugin agents bin hooks prompts scripts skills src`, so it drops `agents` and `hooks`.

## What moves where

| Piece | From | To | What stays neutral |
| --- | --- | --- | --- |
| Orchestrator command: `--agent`, `--tools`, `--strict-mcp-config`, `--channels`, `--messaging-socket-path`, `-n` | `src/up.ts` `orchestratorCommand`, `ORCHESTRATOR_BUILTINS`, `orchestratorAllowedTools` | `claude/launch.ts` | Model choice, where to start, session name, the handoff to the shell |
| Worker command: `--permission-mode auto`, allow and deny lists, `--settings` | `src/spawn.ts` `workerCommand`, `workerToolNames` | `claude/launch.ts` | Worktree, brief, task state, tab labels |
| Reviewer: `claude -p --json-schema --append-system-prompt-file --max-budget-usd` | `src/review.ts` `reviewerCommand`, `parseVerdict` | `claude/launch.ts`, `claude/index.ts` `readReview` | Rounds, the review prompt, feedback, verdict lines |
| Transcripts and session ids: `~/.claude/projects`, JSONL lines, tool descriptions | `src/transcripts.ts` | `claude/history.ts` | The `sessions` files under `.foreman/` and `recordSession` |
| Usage limits: "resets 3:45pm" text, synthetic error lines, `claude -p` exits | `src/limits.ts` `isLimitText`, `resetTime`, `limitHit`, `reviewerLimit` | `claude/history.ts` | `UsageLimit`, `LimitHit`, waiting for the reset |
| Prices and Anthropic usage fields, cache write multipliers | `src/cost.ts` `PRICES`, `priceFor`, `usageCost` | `claude/models.ts` | Budgets, spend totals, the `Price` shape users write in config |
| Model names: `checkModel`, "claude-opus-5-5" as "Opus 5.5" | `src/brief.ts`, `src/deliver.ts`, `src/overview.ts` | `claude/models.ts` | Where model names come from in config |
| Refusal texts, `permission_denials`, `Bash(x *)` rules, tool names like `Bash` and `Edit` | `src/permissions.ts` `targetOf`, `ruleFor`, `transcriptBlocks`, `reviewerBlocks`, `hookBlock` | `claude/permissions.ts` | The block store, `foreman unblock`, block lines |
| Hook input and output JSON, `hookSpecificOutput`, event names | `src/hooks.ts` `writeTargets`, `src/cli.ts` `hook` | `claude/events.ts` | `areaLock`, `mergeOrPush`, `stopDecision`, session-start context |
| Hook wiring | `hooks/hooks.json` | `claude/hooks.json` | |
| Trust dialog in `~/.claude.json` | `src/trust.ts` | `claude/trust.ts` | |
| `--plugin-dir` for Foreman and the user's skills plugin | `src/paths.ts` `pluginArgs`, `src/skills.ts` `skillsPluginArgs` | `claude/launch.ts` | `pluginRoot`, loading and parsing skills, since `SKILL.md` is a shared format |
| `--mcp-config` | `src/mcp.ts` `mcpArgs` | `claude/launch.ts` | The MCP server and its tools |
| Messaging socket line `{"type":"user",...}` | `src/send.ts` `sendSocket` | `claude/messages.ts` | Typing a pointer into the tab when the socket is gone |
| Telegram plugin, `--channels`, `enabledPlugins` | `src/config.ts`, `src/doctor.ts` | `claude/telegram.ts` | The `telegram.when` setting |
| `claude --version` check | `src/doctor.ts` | `claude/index.ts` `checks` | Other doctor checks |
| `CLAUDE_PLUGIN_OPTION_MAXWORKERS` | `src/plan.ts` | `claude/index.ts` | `maxWorkers` in config |
| Findings about Claude Code | `docs/findings.md` | `claude/README.md` | Findings about git and gh |

One neutral file leans on Claude Code without naming it, and stays where it is. `src/procs.ts` finds a worker's process by the socket path in its command line, which holds for any agent given a socket. It also names a hung worker's command by assuming each command runs in a shell of its own under the worker's process. That's how Claude Code runs commands, so another agent may need its own way to find them.

## The interface

`src/agent.ts` gives Foreman only what it uses today:

- `command(launch)` and `reviewCommand(review)` start sessions. `Launch` carries the role, prompt, model, resume id, socket, Foreman's tool server, skills and grants. The agent turns them into its own flags.
- `readReview` reads a reviewer's output into a verdict, a usage limit and refused calls.
- `send` delivers a message into a running session.
- `history` reads what a session has done: replies priced in dollars, last reply, current activity, usage limit, refused calls, and whether an id can be resumed.
- `readEvent` and `writeReply` translate hook calls to and from Foreman's events: session start, before a call, permission asked, permission refused and turn end. Foreman's decisions stay neutral because `Call` names an edit, a shell command or another tool, not `Edit` or `Bash`.
- `checkModel`, `modelName`, `allowRule`, `trust`, `requires` and `checks` cover the rest.

### Permissions

Each session's `Grants` says what it may do without asking, in Foreman's terms:

| Role | `abilities` | `otherwise` | `allowShell` | `denyShell` | `readDirs` |
| --- | --- | --- | --- | --- | --- |
| Orchestrator | read, search, edit, shell, web, ask-user, skills | ask | | foreman | |
| Worker | all | judge | git add, git commit, git rebase | foreman | |
| Reviewer | read, search | refuse | | | the task folder, decisions, skills folders |

Foreman's own tools are always allowed, through `ToolServer.tools`. Claude Code maps `otherwise` to its default mode, `--permission-mode auto` or `claude -p`, and the lists to `--tools`, `--allowedTools`, `--disallowedTools` and `--add-dir`. Codex would map `otherwise` to its approval policy and `abilities` to its sandbox. OpenCode would map both to allow, ask and deny entries in its `permission` config. Neither mapping has been checked against those tools yet.

Two limits aren't grants, because Foreman enforces them itself through the before-call event: a worker edits only its owned paths, and no session merges, approves or pushes (ADR 18). An agent with no hook before a tool call can't give Foreman that event. It would have to enforce owned paths another way, such as making only the worktree writable, and is a weaker fit.

## Prompts

The three prompts become plain role prompts in `prompts/`, outside `src/` because they're text the sessions read, not code Foreman runs. Most of each prompt is shared: the role, the rules, the tools by their short names, the watch loop, reporting and decisions. The Claude Code lines move to `src/agents/claude/prompts/<role>.md`. They're prompt text too, but they belong to one agent, so they sit with the rest of that agent's integration. That way adding or removing an agent touches one folder (D-43), and `prompts/` holds only the text every agent shares. The lines are:

- Orchestrator: tools named like `mcp__foreman__status`, "Claude Code blocks you from running" the CLI, the Stop hook, adding a rule in `/permissions`, and auto mode in the permission block lines.
- Worker: auto mode refusals, the Bash tool's `run_in_background`, and hooks that block edits and pushes.
- Reviewer: nothing today. Its read-only tools come from flags.

### How Claude Code loads them

What I checked with Claude Code 2.1.332:

- `--agent foreman:<name>` finds agents in a plugin's `agents/` folder. The `agents` field in `plugin.json` also takes a list of files, such as `["./prompts/orchestrator.md"]`, and `--agent probe:orchestrator` found it. A folder path, `"./prompts/"` or `"./prompts"`, loaded nothing.
- `--agents '{"orchestrator": {"description": "...", "prompt": "..."}}' --agent orchestrator` loads an agent defined inline, with no file and no plugin. I only ran it with `-p`.
- The `hooks` field in `plugin.json` can point at `./src/agents/claude/hooks.json`, and the hook fired.
- `--append-system-prompt-file` and `--system-prompt-file` exist for every session, and the reviewer already uses the first. With `--agent`, `--json-schema` returns no structured output, so the reviewer can't move to `--agent`.
- Agents in a plugin's `agents/` folder show up as subagent types in every session that loads the plugin. Any session with Foreman loaded today can start `foreman:orchestrator` or `foreman:worker` as a subagent, which no one wants.

The proposal: the Claude Code integration joins `prompts/<role>.md` and its own lines into one prompt when it starts a session. It passes the orchestrator's and worker's with `--agents` and `--agent`, and the reviewer's with `--append-system-prompt`. That needs no agents folder, keeps Foreman's roles out of the subagent list, and gives another agent the same shared text to join with its own. If `--agents` misbehaves in an interactive session or on `--resume`, the fallback is `plugin.json` listing the files, which keeps `--agent foreman:<role>` and needs the frontmatter back.

## Open questions

1. Does `--agents` with `--agent` hold up in an interactive session, across `--resume`, and with the long orchestrator prompt on the command line? Check this before the move.
2. Should one repo be able to run different agents per role, such as Codex workers with a Claude Code reviewer? The interface allows it, but this design picks one agent per repo.
3. Should **Agent** join the glossary as worded above, or use a longer term such as "coding agent" to keep clear of **Worker**'s _Avoid_ list?
4. The orchestrator's skills in `skills/` are Claude Code plugin skills, but `SKILL.md` is a shared format. Should they stay at the root, where the plugin needs them, or move once a second agent can load skills from another path?
5. Should `CLAUDE_PLUGIN_OPTION_MAXWORKERS` go, leaving `maxWorkers` in `.foreman/config.json` as the one setting?
