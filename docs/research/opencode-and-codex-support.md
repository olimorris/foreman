# Supporting OpenCode or Codex

Checked on 2026-11-29 against Codex CLI 0.172.0 (released 2026-11-24) and OpenCode 2.4.2 (released 2026-11-26), using their docs, release notes, issues and source. Nobody has run Foreman on either one.

## Summary

Neither tool can wake Foreman's orchestrator the way Claude Code does, because neither supports MCP Tasks. Codex is the closer match overall: its hooks are written like Claude Code's, and it has a flag for the reviewer's JSON-schema output. Both tools have a better way than Claude Code to send a message into a session that's already running, and a port would be built around that.

## Feature by feature

| What Foreman uses | Codex | OpenCode |
| - | - | - |
| A finished MCP task wakes the orchestrator | Not supported. The 2026-07-28 spec is behind the `mcp_2026_07_28` flag, which is off by default (0.147.0). It handles `input_required` only while the call is still open, and has no `tasks/get`. | Not supported. Feature request [#49227](https://github.com/anomalyco/opencode/issues/49227) is open, and a maintainer says it needs work in the core. |
| Sending a message into a running session | Supported. `codex queue --thread <id> --message <text>` arrived in 0.149.0 and wakes an idle session. The app-server also offers `turn/steer` and `thread/queue/add`, but it's marked experimental. | Supported. `POST /api/session/:id/prompt` and `/synthetic` take `delivery: steer` (reaches the model mid-turn) or `queue` (waits for the current work to end). |
| Elicitation forms | Supported since 0.64.0 | Supported, but each form belongs to the project folder, not to the session that asked |
| `readOnlyHint` | Read, but used only to decide whether a call needs approval | Ignored |
| MCP config for each session at launch | `-c mcp_servers.<name>.command=...`. `codex exec` also has `--ignore-user-config`. There's no exact `--strict-mcp-config`. | The whole config as JSON in `OPENCODE_CONFIG_CONTENT`, or servers added at runtime over the HTTP API |
| Stop hook that can block the turn ending | Supported. Hooks are written like Claude Code's `hooks.json`, and `decision: "block"` forces another turn. | Not supported. `experimental.idle` can add more work but can't refuse the stop ([#60461](https://github.com/anomalyco/opencode/issues/60461) is open). |
| Permission hooks | PermissionRequest only, with no PermissionDenied | `permission.evaluate` in a TypeScript plugin |
| SessionStart hook | Supported | Not supported. The closest is listening for session events. |
| Hook trust | Hooks need the user's approval unless Codex runs with `--dangerously-bypass-hook-trust` | None needed, because hooks are plugin code |
| Loading a plugin folder per launch | No `--plugin-dir`. Plugins install from a marketplace, which can point at a local folder, and run from a cached copy. Agents are TOML files kept outside the plugin. | No `--plugin-dir`. The plugin is a TypeScript module set in the config. It already reads `.claude/skills` and `CLAUDE.md`. |
| Resuming and naming sessions | `codex resume <id-or-name>`, `thread/name/set` | `-s <id>`, `--title`, `/rename` |
| Reading the transcript | JSONL files on disk, but storage is moving, so the app-server's `thread/read` is the safer route | Stored in SQLite. Read it with `GET /api/session/:id/message` or `opencode export`. |
| Reviewer with JSON-schema output | `codex exec --output-schema FILE --json` | No flag for it. `opencode run --format json` streams events without a schema. |
| Channels | None. The app-server can stream MCP server events to the program driving it, not to the model. | MCP Events plus automations (beta, 2.4.0) |
| Monitors | None | Background shells wake the session when they exit. Nothing passes each output line to the model as it arrives. |
| Auto mode | `--approve-for-me` hands approvals to an automatic reviewer | `--auto` approves everything not explicitly denied, with no AI judging |
| Model per session | `-m` | `-m provider/model`, and it can switch mid-session |

## What a port needs

The orchestrator's wake-up is the part that doesn't carry over. Neither tool starts a turn when an MCP task finishes, so Foreman's own process would have to push each result into the session itself, with `codex queue` on Codex or the session message API on OpenCode. The way to keep the door open is to put the code that wakes the orchestrator behind one interface: an MCP task on Claude Code and a pushed message on the others. Then supporting another tool means one adapter, not rewriting the watch loop. The same place could replace `--messaging-socket-path` when Foreman messages workers.

The other blockers:

- **Codex:** the plugin folder can't be loaded as-is. It needs a local marketplace install plus separate agent TOML files. There's no PermissionDenied hook, hooks need trust approval, and the app-server a port would rely on is experimental.
- **OpenCode:** a turn can't be stopped from ending, so ADR-0015's Stop hook has no equivalent until #60461 lands. Hooks, agents and launch settings all become TypeScript plugin code. The reviewer would need a small plugin to get schema-checked output.

## Sources

- Codex releases: [0.64.0](https://github.com/openai/codex/releases/tag/rust-v0.64.0), [0.147.0](https://github.com/openai/codex/releases/tag/rust-v0.147.0), [0.149.0](https://github.com/openai/codex/releases/tag/rust-v0.149.0)
- Codex docs: [app-server](https://learn.chatgpt.com/docs/app-server), [hooks](https://learn.chatgpt.com/docs/hooks), [non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode), [plugins](https://developers.openai.com/codex/plugins/build), [subagents](https://learn.chatgpt.com/docs/agent-configuration/subagents)
- Codex source: [features/src/lib.rs](https://github.com/openai/codex/blob/main/codex-rs/features/src/lib.rs), [app-server README](https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md)
- OpenCode docs: [MCP servers](https://opencode.ai/docs/mcp-servers/), [server](https://opencode.ai/docs/server/), [plugins](https://opencode.ai/docs/plugins/), [skills](https://opencode.ai/docs/skills/), [CLI](https://opencode.ai/docs/cli/), [permissions](https://opencode.ai/docs/permissions/)
- OpenCode issues: [#49227](https://github.com/anomalyco/opencode/issues/49227) (MCP Tasks), [#60461](https://github.com/anomalyco/opencode/issues/60461) (stop hook), [#33585](https://github.com/anomalyco/opencode/issues/33585) (auto mode)
