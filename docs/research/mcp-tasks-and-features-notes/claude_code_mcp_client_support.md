# Claude Code as an MCP client: feature support matrix and plugin details (as of 2.1.332, 2026-11-29)

Local check: `claude --version` prints `2.1.332 (Claude Code)`. `claude --help` lists `--mcp-config`, `--strict-mcp-config`, `--plugin-dir`, `--bg`, but not `--channels` or `--dangerously-load-development-channels` (the docs say both work while hidden during the research preview). Release dates below come from GitHub release tags.

Quick matrix (detail and sources in the sections that follow):

| Feature | Supported? | Since | Notes |
| - | - | - | - |
| MCP Tasks (tasks extension, task-augmented tools/call) | Yes | docs: v2.1.304 (2026-10-19); changelog "Added support for MCP tasks in the terminal": v2.1.319 (2026-11-06) | Needs protocol revision 2026-07-28 (v2 runtime). Polled via tasks/get. Result wakes an idle session |
| Auto-backgrounding of slow plain tool calls | Yes | v2.1.212 (2026-07-17) | After 120 s in the main conversation |
| Channels (claude/channel push) | Yes, research preview | v2.1.80 (2026-03-19) | Allowlist-gated, stdio only, NOT registered on revision 2026-07-28 |
| Channel permission relay | Yes | v2.1.81 (2026-03-20) | claude/channel/permission capability |
| Elicitation form mode | Yes | (earlier) | Elicitation / ElicitationResult hooks |
| Elicitation URL mode | Yes | 2026-07-28: v2.1.281; 2025-11-25: v2.1.287 | |
| Sampling | No documented support | - | Open feature request #1785 |
| Roots | Yes | - | Launch dir + --add-dir dirs; sends roots/list_changed |
| Resources | Yes (@-mentions, list/read tools) | resource_link results: v1.0.44 | No documented resource subscription support |
| Prompts | Yes, as slash commands | - | /server:prompt (MCP) |
| list_changed (tools/prompts/resources) | Yes | - | -p and SDK refresh tools only |
| Progress notifications | Yes (shown in /tasks, reset idle timer) | background progress fixed v2.1.283 | Don't extend wall-clock timeout |
| Logging (notifications/message) | No documented model-facing use | - | |
| Cancellation | Yes (tasks/cancel; stop from /tasks) | - | |
| Tool annotations | readOnlyHint, idempotentHint used | - | Plus Anthropic _meta keys |
| structuredContent | Yes | v2.0.21 | outputSchema client-side handling undocumented |
| MCP Apps / ui:// | Partial: hidden from resource lists; _meta.ui.visibility honoured | v2.1.281 | No documented rendering in the terminal |
| Large outputs | Spill to file over 25k tokens / 50k chars | - | anthropic/maxResultSizeChars up to 500k |
| Timeouts | MCP_TIMEOUT 30 s startup; MCP_TOOL_TIMEOUT ~28 h; idle 5 min (remote) / 30 min (stdio) | - | |
| Plugin-bundled servers | Yes | - | .mcp.json or plugin.json mcpServers, ${CLAUDE_PLUGIN_ROOT} |
| Plugin monitors (not MCP, but relevant) | Yes | experimental | Background command whose stdout becomes notifications |

## Does Claude Code support MCP Tasks, and how?

### Takeaway
Yes. In an interactive terminal session on v2.1.304+ (changelog says v2.1.319 for general terminal support), a tool call answered with `resultType: "task"` returns to Claude immediately, Claude Code polls the server with `tasks/get`, and when the task ends the result is delivered to Claude as a task notification. If Claude is idle at that moment, it starts working on the result unprompted, so a completing task does wake the session. `input_required` is handled by answering `inputRequests` (elicitation reaches a person; roots/list is served). There is no built-in tool called `McpTaskCheck`: tasks are followed by Claude Code itself and surfaced in `/tasks`, the footer, and transcript lines.

### Cited Findings
- Definition and flow: "In the main conversation, Claude's tool call returns once the server accepts the job, so Claude keeps working unless you make Claude wait. When the job ends, the transcript says so and Claude gets the result." The footer shows a count such as `1 MCP task`, and Claude Code follows the task by checking its status with the server — [Claude Code MCP docs](https://code.claude.com/docs/en/mcp#mcp-tasks-that-run-on-the-server)
- Docs note: "MCP tasks require Claude Code v2.1.304 or later." — [MCP docs](https://code.claude.com/docs/en/mcp#mcp-tasks-that-run-on-the-server). The changelog first lists "Added support for MCP tasks in the terminal: when an MCP server runs a tool call as a task, Claude Code moves it to the background right away and tells Claude the result when it finishes" under 2.1.319, plus `CLAUDE_CODE_DISABLE_MCP_TASK_BACKGROUND` and `CLAUDE_CODE_DISABLE_MCP_TASKS=1` in the same release — [CHANGELOG](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md). Release dates: v2.1.304 on 2026-10-19, v2.1.319 on 2026-11-06 — [GitHub releases](https://github.com/anthropics/claude-code/releases/tag/v2.1.319). Discrepancy: likely flag-gated rollout from 2.1.304 and a public changelog entry at 2.1.319; not confirmed.
- Completion: a transcript line `MCP task <server task id> (<server>/<tool>) completed.` appears; "The result goes to Claude, not into the transcript, so ask Claude for it. If Claude is idle when the result arrives, Claude starts on it unprompted. When a subagent's call becomes a task in a terminal session, the subagent waits for the result." — [MCP docs](https://code.claude.com/docs/en/mcp#stop-an-mcp-task-or-get-its-result)
- Background task notifications delivered between turns go to the model inside `<system-reminder>` tags (v2.1.234) and explicitly state no human input occurred (v2.1.205) — [CHANGELOG](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md)
- Requirements: server supports tasks; HTTP, stdio, or claude.ai connector server connected on protocol revision 2026-07-28 (`MCP_SDK_GENERATION=v1` or `MCP_PROTOCOL_NEGOTIATION=legacy` rules it out); terminal CLI, Agent SDK and GitHub Actions on v2.1.304+; with feature-flag fetching off, interactive terminal on v2.1.317+; call from the main conversation, or from a non-fork subagent the main conversation started (interactive, flags on, v2.1.331+, and the server not defined in the subagent file); session interactive, or SDK / `-p --input-format stream-json` with `CLAUDE_AUTO_BACKGROUND_TASKS=1`. "A one-shot `claude -p \"<prompt>\"` run doesn't get MCP tasks." — [MCP docs](https://code.claude.com/docs/en/mcp#what-a-call-needs-to-become-an-mcp-task)
- Wire protocol (for server authors): on a 2026-07-28 connection every request carries client capabilities at `params._meta["io.modelcontextprotocol/clientCapabilities"]` with `"io.modelcontextprotocol/tasks": {}` under `extensions`; a call that can't become a task omits it. "Answer with a task only when the request carries the extension, or the call fails with the tool error `Unsupported result type 'task' for tools/call`." Task answer fields: `resultType: "task"`, `taskId` (≤128 printable ASCII, no spaces, must stay answerable across connections), `status`, `createdAt`, `lastUpdatedAt`, `ttlMs` (may be null), optional `statusMessage`, `pollIntervalMs` — [MCP docs](https://code.claude.com/docs/en/mcp#answer-the-call-with-a-task)
- Polling: Claude Code sends `tasks/get` right after the task answer and once per poll interval; `pollIntervalMs` clamped to 250-30000 ms locally, default 2000 when absent/null. `/tasks` shows the latest `statusMessage`. Since v2.1.317 missing `createdAt`/`lastUpdatedAt`/`ttlMs` or null `pollIntervalMs` is accepted — [MCP docs](https://code.claude.com/docs/en/mcp#answer-the-call-with-a-task)
- Status handling: `working` keeps polling; `completed` gives Claude the normal tools/call `result` (`isError: true` reported as failure); `failed` passes `error.message`; `cancelled` passes `statusMessage`; `input_required` reads `inputRequests` (key -> `{method, params}`) and answers each key once via `tasks/update` with `{ taskId, inputResponses }` (max 16 keys); `elicitation/create` reaches a person in interactive terminal sessions, `roots/list` is served outside the cloud; other methods cause a cancel. JSON-RPC `-32602` is read as unknown task ID (retried ~5 min). `tasks/cancel` sent when Claude or the person stops the task (not on exit). "`tasks/result`, `tasks/list`, `notifications/tasks`: Not used, so put the outcome in your `tasks/get` responses" — [MCP docs](https://code.claude.com/docs/en/mcp#report-status-results-and-questions)
- Answering questions: a task's elicitation dialog can be answered later with Esc then `/tasks` > details > Enter (v2.1.324+). In `claude -p` and Agent SDK sessions Claude Code cancels the task "without running your `Elicitation` hooks or calling the Agent SDK's `onElicitation` callback". In VS Code/desktop, the task is cancelled unless an `Elicitation` hook accepts — [MCP docs](https://code.claude.com/docs/en/mcp#answer-a-question-from-an-mcp-task). v2.1.325: "Claude is now told when a task is waiting for your answer, and can point you to `/tasks`" — [CHANGELOG](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md)
- Lifecycle: "A task on a remote server keeps running after you exit." "A stdio server's process stops when Claude Code exits, even though `/tasks` says the server's tasks keep running." Interactive `--resume`/`--continue` follows the task again if server name and connection settings are unchanged; one-shot `-p` resume and `--fork-session` don't — [MCP docs](https://code.claude.com/docs/en/mcp#exit-clear-or-resume-while-an-mcp-task-runs). v2.1.330: background sessions (`--bg`) can follow a task "but not if its server uses stdio or sets headers" — [CHANGELOG](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md)
- Time limits: outside the cloud a background task has no Claude Code time limit; tool-call wall-clock and idle timeouts apply only until the server answers with the task (or for the whole task if Claude is made to wait) — [MCP docs](https://code.claude.com/docs/en/mcp#time-limits-on-mcp-tasks)
- Making Claude wait: `CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS=0` (wait for every MCP call) or `CLAUDE_CODE_DISABLE_MCP_TASK_BACKGROUND=1` (wait for task result; still auto-backgrounded after 2 min as a plain background call that doesn't survive exit) — [MCP docs](https://code.claude.com/docs/en/mcp#make-claude-wait-for-the-result-of-an-mcp-task)
- Plugin servers in cloud: "In cloud sessions, servers from `.mcp.json` or a plugin get no tasks" — [MCP docs](https://code.claude.com/docs/en/mcp#mcp-tasks-in-cloud-sessions-and-claude-ai-chats)
- Hooks: Stop hook input has `background_tasks` with `type` such as `MCP task`, plus `server` and `tool` fields, to tell "session is done" from "paused waiting for background work to wake it back up" — [Hooks reference](https://code.claude.com/docs/en/hooks). An open feature request asks for a hook event when a background task ends (#100201, opened 2026-10-07) — [GitHub issue](https://github.com/anthropics/claude-code/issues/100201)
- Plain (non-task) slow calls: since v2.1.212 a main-conversation MCP call still running after 2 minutes moves to a background task; result arrives as a task notification; doesn't survive exit; not for subagent calls, IDE servers, or `-p` unless `CLAUDE_AUTO_BACKGROUND_TASKS=1` — [MCP docs](https://code.claude.com/docs/en/mcp#automatic-backgrounding-of-long-tool-calls); [CHANGELOG](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md). In `-p` runs, an auto-backgrounded call's "result is lost" when the run ends — [Headless docs](https://code.claude.com/docs/en/headless)
- `McpTaskCheck`: no mention in the MCP docs, tools reference, or changelog; GitHub issue search for it returned nothing. The tools reference lists `ListMcpResourcesTool`, `ReadMcpResourceTool`, `ToolSearch`, `WaitForMcpServers`, `Monitor` as MCP-adjacent built-ins — [Tools reference](https://code.claude.com/docs/en/tools-reference)

### Inferences
- For Foreman, an MCP task is a real "wake the orchestrator when this finishes" primitive: a remote (HTTP) server can hold a long job across orchestrator exits and resumes, whereas a stdio plugin server's tasks die when the orchestrator exits.
- Because only the main conversation (or a v2.1.331+ interactive non-fork subagent) gets tasks, and one-shot `-p` gets none, workers launched as `claude -p` cannot use tasks; interactive workers in Rex tabs can.
- A task's `input_required` elicitation is the closest MCP-native analogue to a worker asking the orchestrator a decision, but in headless sessions it cancels the task.

### Gaps
- Exact behaviour when several tasks complete while Claude is busy (batched like channels or one notification each) is not documented.
- Whether `notifications/progress` during a task updates `/tasks` (docs say status comes from `statusMessage` in tasks/get) is not stated explicitly for tasks, only for auto-backgrounded calls.
- No observed testing of MCP Tasks was done in this research.

## Claude Code channels (server-pushed messages)

### Takeaway
Channels let a stdio MCP server push `notifications/claude/channel` events that arrive in Claude's context as `<channel source=...>` tags and start a turn. They are a research preview: the server must declare `capabilities.experimental['claude/channel']`, be named in `--channels` at startup, and be on an allowlist (Anthropic's claude-plugins-official channel plugins, or an org's `allowedChannelPlugins`); anything else needs `--dangerously-load-development-channels` in an interactive session. Critically, on the v2 runtime a channel server that negotiates revision 2026-07-28 is not registered as a channel.

### Cited Findings
- Added in v2.1.80 (2026-03-19): "Added `--channels` (research preview) — allow MCP servers to push messages into your session"; permission relay v2.1.81; console API-key auth v2.1.128; `AskUserQuestion` and plan-mode tools disabled with `--channels` (v2.1.83) — [CHANGELOG](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md)
- Requirements: Anthropic auth via claude.ai or Console key, not Bedrock/Vertex/Foundry; Team/Enterprise must enable (`channelsEnabled`); "Being in `.mcp.json` isn't enough to push messages: a server also has to be named in `--channels`." — [Channels docs](https://code.claude.com/docs/en/channels)
- Allowlist: "During the preview, `--channels` only accepts plugins from an Anthropic-maintained allowlist, or from your organization's allowlist"; otherwise Claude Code starts normally but the channel doesn't register. Flags hidden from `--help`. Custom channels: `--dangerously-load-development-channels plugin:<name>@<marketplace>` or `server:<name>` — [Channels docs](https://code.claude.com/docs/en/channels#research-preview)
- Dev flag "Run ... in an interactive session ... If you pass it in non-interactive mode with `-p` or through the Agent SDK, Claude Code ignores the flag and the channel doesn't register." Shows a full-screen warning dialog. Bypass is per-entry — [Channels reference](https://code.claude.com/docs/en/channels-reference#test-during-the-research-preview)
- "A channel published to your own marketplace still needs `--dangerously-load-development-channels` to run ... The community marketplace is not on the channel allowlist." — [Channels reference](https://code.claude.com/docs/en/channels-reference#package-as-a-plugin)
- Contract: declare `capabilities.experimental['claude/channel']: {}`, emit `notifications/claude/channel` with `content` (string) and optional `meta` (Record<string,string>, keys identifiers only; hyphenated keys silently dropped), connect over stdio. `instructions` delivered to Claude. Two-way channels add `tools: {}` and a reply tool — [Channels reference](https://code.claude.com/docs/en/channels-reference)
- Delivery: no acknowledgement; events dropped silently if not loaded as a channel; "Events queue into the session and are processed in order. If several notifications arrive while Claude is busy, they're delivered together on the next turn" — [Channels reference](https://code.claude.com/docs/en/channels-reference#notification-format)
- Permission relay: `claude/channel/permission: {}`; Claude Code sends `notifications/claude/channel/permission_request` (`request_id`, `tool_name`, `description`, `input_preview`), server replies `notifications/claude/channel/permission` with `request_id` and `behavior: allow|deny`; IDs are five letters from [a-km-z]; `false` treated as declared before v2.1.234 — [Channels reference](https://code.claude.com/docs/en/channels-reference#relay-permission-prompts)
- Protocol conflict: "On the v2 runtime, a channel server that negotiates MCP protocol revision 2026-07-28 can't deliver channel messages, so Claude Code doesn't register it as a channel ... set `MCP_PROTOCOL_NEGOTIATION` to `legacy`, which keeps every server on it." Stdio servers are asked for that revision by default since v2.1.292 (2026-10-06) — [MCP docs](https://code.claude.com/docs/en/mcp#push-messages-with-channels); [CHANGELOG](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md)
- Plugin declaration: `plugin.json` `channels` array, each entry `{ server, displayName?, userConfig? }` bound to one of the plugin's `mcpServers`; saved values substitute into `${user_config.KEY}` in the server's `env` — [Plugin manifest reference](https://code.claude.com/docs/en/plugins-reference#channels)
- With `-p`, tools needing terminal input are disabled — [Channels docs](https://code.claude.com/docs/en/channels)

### Inferences
- Channels and MCP Tasks are mutually exclusive on one server connection: tasks need revision 2026-07-28; channels need the server to stay on the earlier handshake. A Foreman plugin wanting both would need two servers, and `MCP_PROTOCOL_NEGOTIATION=legacy` is global, so it would also kill tasks for every server.
- A Foreman channel would always require `--dangerously-load-development-channels` and its warning dialog unless listed in claude-plugins-official or an org allowlist.

### Gaps
- No date or roadmap for channels leaving research preview.

## Elicitation, sampling, roots, resources, prompts, progress, logging, cancellation

### Takeaway
Elicitation (form and URL), roots, resources, prompts and list_changed are supported; sampling has no documented support; logging has no documented model-facing behaviour.

### Cited Findings
- Elicitation: form mode shows a dialog; URL mode asks to open a browser link (URL capped ~8,000 chars). Claude Code declares `elicitation: {form: {}, url: {}}` on 2026-07-28 connections and (v2.1.287+) on earlier revisions to user-configured stdio/sse/http/ws servers; claude.ai connectors on older revisions get bare `elicitation: {}` (form only). `Elicitation` hook auto-responds — [MCP docs](https://code.claude.com/docs/en/mcp#respond-to-mcp-elicitation-requests). URL mode on 2026-07-28 since v2.1.281; on 2025-11-25 since v2.1.287 (`bareElicitationCapability: true` escape hatch) — [CHANGELOG](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md)
- Elicitation hooks: `Elicitation` and `ElicitationResult` events, matcher is the MCP server name; input includes `mcp_server_name`, `message`, `mode`, `url`, `elicitation_id`, `requested_schema`. `{"decision":"block"}` declines (fixed v2.1.284). Notification hook types include `elicitation_dialog`, `elicitation_url_dialog` — [Hooks reference](https://code.claude.com/docs/en/hooks); [CHANGELOG](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md)
- Sampling: no mention in the MCP docs, hooks, env vars, or changelog. Feature request "Support for MCP Sampling" #1785 (opened 2025-06-08) is still open — [GitHub issue](https://github.com/anthropics/claude-code/issues/1785)
- Roots: "Claude Code answers `roots/list` with the session's launch directory plus every additional working directory you've granted with `--add-dir`, `/add-dir`, or the `additionalDirectories` setting. Claude Code sends `notifications/roots/list_changed` when that set changes." — [MCP docs](https://code.claude.com/docs/en/mcp)
- Resources: `@server:protocol://path` mentions, fetched as attachments; `ListMcpResourcesTool` / `ReadMcpResourceTool` built-ins; with `-p` a mention stays plain text — [MCP docs](https://code.claude.com/docs/en/mcp#use-mcp-resources); [Tools reference](https://code.claude.com/docs/en/tools-reference). `resource_link` tool results since v1.0.44 — [CHANGELOG](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md). Resource subscriptions (`resources/subscribe`, `notifications/resources/updated`) are not mentioned anywhere in the docs.
- Prompts: listed as `/servername:promptname (MCP)`, also `/mcp__server__prompt`; arguments split on whitespace; results injected into the conversation — [MCP docs](https://code.claude.com/docs/en/mcp#use-mcp-prompts-as-commands)
- Skills from MCP servers (beta) added in v2.1.332: show as `server:skill` in the `/` menu — [CHANGELOG](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md)
- list_changed: interactive sessions refetch tools/prompts/resources; `-p` and Agent SDK refresh only tools; v2 runtime uses a held-open stream with reopen limits — [MCP docs](https://code.claude.com/docs/en/mcp#dynamic-tool-updates)
- Progress: progress notifications reset the idle timeout but don't extend the wall-clock timeout; background task entry shows the latest progress (fix in v2.1.283) — [MCP docs](https://code.claude.com/docs/en/mcp#time-limits-on-mcp-tool-calls); [CHANGELOG](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md)
- Cancellation: stopping a background call cancels it and tells Claude no result is coming; tasks get `tasks/cancel` — [MCP docs](https://code.claude.com/docs/en/mcp#automatic-backgrounding-of-long-tool-calls)

### Inferences
- Claude Code has no documented use for server `notifications/message` logging beyond debug logs; servers should not rely on it to reach the model.

### Gaps
- Logging: no documentation found on whether `notifications/message` reaches `--debug` output or the model.
- A parallel download of the MCP 2026-07-28 spec changelog indicates Roots, Sampling and Logging are deprecated and that `resources/subscribe` is replaced by `subscriptions/listen`; not verified against a canonical URL by this researcher.

## Tool annotations, structured output, MCP Apps, large output, timeouts

### Takeaway
Claude Code reads `readOnlyHint` and `idempotentHint`, supports `structuredContent`, has several Anthropic-specific `_meta` keys, spills large output to files, and has three timeout layers.

### Cited Findings
- Annotations: `idempotentHint` or `readOnlyHint` lets Claude Code repeat a pending call once on a new connection (HTTP / claude.ai connector); `readOnlyHint` tools also run in parallel with other read-only calls — [MCP docs](https://code.claude.com/docs/en/mcp#mark-tools-that-are-safe-to-call-twice)
- Anthropic `_meta` keys: `anthropic/requiresUserInteraction: true` forces a permission prompt every call even in bypass/auto modes; `anthropic/maxResultSizeChars` raises the spill threshold up to 500,000 chars; `anthropic/alwaysLoad` controls tool-search deferral — [MCP docs](https://code.claude.com/docs/en/mcp)
- `structuredContent` supported since v2.0.21; `claude mcp serve` outputSchema fixes in v2.0.33 and v2.1.101 — [CHANGELOG](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md)
- MCP Apps: `ui://` / `text/html;profile=mcp-app` resources are excluded from `@` suggestions and resource lists (v2.1.281) but readable by URI; a tool listed only for the server's own UI is hidden from Claude unless `_meta.ui.visibility` includes `model` — [MCP docs](https://code.claude.com/docs/en/mcp); [CHANGELOG](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md)
- Output limits: warning over 10,000 tokens; `MAX_MCP_OUTPUT_TOKENS` default 25,000; over the limit, saved to the session's `tool-results` directory and replaced with the path; foreground text results over 50,000 chars also spill; `isError` text over ~11,000 chars keeps first and last 5,000; 16 MiB response cap for HTTP/SSE/WS — [MCP docs](https://code.claude.com/docs/en/mcp#mcp-output-limits-and-warnings)
- Timeouts: `MCP_TIMEOUT` startup default 30,000 ms; `MCP_TOOL_TIMEOUT` default ~28 h; per-server `timeout` (≥1000 ms) overrides; HTTP per-request timer = max(60 s, tool timeout, MCP_TIMEOUT); idle timeout `CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT` default 5 min remote / 30 min stdio — [MCP docs](https://code.claude.com/docs/en/mcp#time-limits-on-mcp-tool-calls); [Env vars](https://code.claude.com/docs/en/env-vars)

### Inferences
- Foreman tools that only report state (status, list) should set `readOnlyHint` so they parallelize and survive reconnects.

### Gaps
- Whether Claude Code validates `structuredContent` against a server's `outputSchema`, or shows Claude the structured or text form, is not documented.
- No evidence Claude Code renders MCP Apps UI in the terminal.

## Plugins bundling MCP servers, and what hooks see

### Takeaway
Plugins ship servers in `.mcp.json` at the plugin root or `mcpServers` in `plugin.json`, with `${CLAUDE_PLUGIN_ROOT}`, `${CLAUDE_PLUGIN_DATA}`, `${CLAUDE_PROJECT_DIR}` substitution. Tools are named `mcp__plugin_<plugin>_<server>__<tool>`; the server is `plugin:<plugin>:<server>`. Hooks see MCP tool calls in PreToolUse/PostToolUse/etc. with an `mcp_server` provenance object, and can call MCP tools as `mcp_tool` hook handlers.

### Cited Findings
- Servers start automatically at session start for enabled plugins; substitution applies to stdio `command`, `args`, `env` and to remote `url`, `headers`, `headersHelper`; stdio servers receive `CLAUDE_PLUGIN_ROOT`, `CLAUDE_PLUGIN_DATA`, `CLAUDE_PROJECT_DIR` in their env — [MCP docs](https://code.claude.com/docs/en/mcp#plugin-provided-mcp-servers); [Plugin manifest reference](https://code.claude.com/docs/en/plugins-reference#environment-variables)
- Tool naming: "A hook matcher written against the bare server key, such as `mcp__database-tools__.*`, never fires for a plugin-bundled server." — [MCP docs](https://code.claude.com/docs/en/mcp#plugin-provided-mcp-servers)
- In `-p` runs, a failed stdio plugin server is skipped for 15 minutes on new runs — [MCP docs](https://code.claude.com/docs/en/mcp#stdio-servers-that-exit-or-fail-to-start)
- `claude plugin validate` checks MCP entries from v2.1.281 — [Plugin manifest reference](https://code.claude.com/docs/en/plugins-reference)
- Hook visibility: MCP tools appear in `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `PermissionRequest`, `PermissionDenied`; input carries `mcp_server` (`name`, `source` such as `plugin`, `sdk`, `user`, `project`) since v2.1.274; PostToolUse gets `tool_response` and can replace output via `updatedToolOutput` / `updatedMCPToolOutput` — [Hooks reference](https://code.claude.com/docs/en/hooks)
- `mcp_tool` hook type calls a tool on a configured server (`server` is `plugin:<plugin>:<server>` for plugin servers); skipped on `SessionStart` at launch and `Setup` because servers aren't up yet — [Hooks reference](https://code.claude.com/docs/en/hooks#mcp-tool-hook-fields)
- Plugin monitors (`monitors/monitors.json` or `experimental.monitors`): a shell command started in the background at session start, "What it prints reaches Claude as notifications"; don't start with `-p`; v2.1.310+ on Bedrock etc. — [Plugin components](https://code.claude.com/docs/en/plugins/components#monitors)

### Inferences
- Monitors give Foreman a channel-like push path (stdout line -> notification that reaches Claude) without the channel allowlist or protocol-revision conflict, interactive sessions only.

### Gaps
- Whether a hook can observe MCP task completion (as opposed to the initial tool call returning a task handle) is not documented; PostToolUse likely fires on the initial call only. Unverified.

## Agent SDK clarifications

### Takeaway
SDK sessions behave like `-p` for MCP: tasks only with `CLAUDE_AUTO_BACKGROUND_TASKS=1` and input kept open; task elicitations cancel without calling `onElicitation`; only the tool list refreshes on list_changed.

### Cited Findings
- "Keep an Agent SDK or stream-json session's input open, because the run doesn't wait for MCP tasks after input closes." — [MCP docs](https://code.claude.com/docs/en/mcp#what-a-call-needs-to-become-an-mcp-task)
- `canUseTool` receives `requiresUserInteraction` tools and can approve them — [MCP docs](https://code.claude.com/docs/en/mcp#require-approval-for-a-specific-tool)

### Gaps
- Agent SDK docs themselves were not fetched; behaviour above comes from the Claude Code MCP page.
