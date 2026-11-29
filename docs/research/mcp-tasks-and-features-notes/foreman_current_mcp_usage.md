# Foreman's current MCP usage, and the non-MCP mechanisms MCP could take over

Scope: read-only inventory of /Users/Oli/Code/Foreman at commit ec483a9 (main, 2026-11-29). Every source below is a file in that repo (file:line), a git commit, or a doc in the repo. No web sources were used: the task was about what the code does. "Inference" marks anything not stated in code or docs.

## Does Foreman ship an MCP server, what does it expose, and which SDK and protocol version?

### Takeaway
Yes. `foreman mcp` runs a hand-written stdio JSON-RPC server with no SDK (src/mcp.ts). It speaks protocol 2026-07-28 through `server/discover` and older versions through `initialize`. It exposes **tools only** plus the `io.modelcontextprotocol/tasks` extension. It offers no resources, prompts, logging, completions, sampling, elicitation or server-sent notifications, and it never writes anything to stdout except replies to requests.

### Cited Findings
- The server is started by `bin/foreman mcp` → `serveMcp()`, which passes role and task from the environment (`FOREMAN_ROLE`, `FOREMAN_TASK`). Nothing else may write to stdout in that mode — [src/cli.ts:36-39](/Users/Oli/Code/Foreman/src/cli.ts), [src/cli.ts:55-56](/Users/Oli/Code/Foreman/src/cli.ts)
- No SDK: `package.json` has only `@types/bun` and `typescript` as dev dependencies — [package.json](/Users/Oli/Code/Foreman/package.json); docs say "`src/mcp.ts` is a stdio JSON-RPC server with no SDK. It speaks protocol 2026-07-28 through `server/discover`, and older versions through `initialize`" — [docs/mcp.md:17](/Users/Oli/Code/Foreman/docs/mcp.md)
- Supported versions: `["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26"]`. `initialize` falls back to 2025-11-25 for an unknown version — [src/mcp.ts:22-23](/Users/Oli/Code/Foreman/src/mcp.ts), [src/mcp.ts:50-53](/Users/Oli/Code/Foreman/src/mcp.ts)
- `server/discover` returns `capabilities: { tools: {}, extensions: { "io.modelcontextprotocol/tasks": {} } }`, `ttlMs: 0`, `cacheScope: "private"`. A comment says only 2026-07-28 carries the tasks extension — [src/mcp.ts:54-56](/Users/Oli/Code/Foreman/src/mcp.ts)
- Methods handled: `initialize`, `server/discover`, `ping`, `tools/list`, `tools/call`, `tasks/get`, `tasks/cancel`, `tasks/update`. Anything else returns -32601 "method not found" — [src/mcp.ts:45-90](/Users/Oli/Code/Foreman/src/mcp.ts). A test asserts `resources/list` returns -32601 — [test/mcp.test.ts:66](/Users/Oli/Code/Foreman/test/mcp.test.ts)
- Notifications (messages with no id) get no reply and are otherwise ignored, so `notifications/initialized` is a no-op — [src/mcp.ts:34-35](/Users/Oli/Code/Foreman/src/mcp.ts), [test/mcp.test.ts:65](/Users/Oli/Code/Foreman/test/mcp.test.ts)
- The transport reads one JSON-RPC message per line and runs each concurrently, "so a slow tool mustn't hold up a ping". When stdin closes, every running task is aborted — [src/mcp.ts:150-183](/Users/Oli/Code/Foreman/src/mcp.ts)
- Argument checking is a hand-rolled check of required keys and primitive types. Schemas allow only string/number/integer/boolean properties, with no arrays or nested objects. Multi-value inputs are newline- or space-separated strings ("The schema has no arrays") — [src/mcp.ts:139-148](/Users/Oli/Code/Foreman/src/mcp.ts), [src/tools/tool.ts:9](/Users/Oli/Code/Foreman/src/tools/tool.ts), [src/tools/worker.ts:15-16](/Users/Oli/Code/Foreman/src/tools/worker.ts)
- Tool results are always a single `text` content block. Failures return `isError: true` with the message, not a protocol error, "since a protocol error reads as Foreman being broken". No `structuredContent` or `outputSchema` is used — [src/mcp.ts:92-99](/Users/Oli/Code/Foreman/src/mcp.ts), [docs/mcp.md:32](/Users/Oli/Code/Foreman/docs/mcp.md)
- No `.mcp.json`. The server is injected per session with `--mcp-config` (JSON with `type: "stdio"`, `command: <plugin>/bin/foreman`, `args: ["mcp"]`, env `FOREMAN_ROLE` and `FOREMAN_TASK`), because "A plugin .mcp.json would start the server in every session a marketplace install loads in, the reviewer's included" — [src/mcp.ts:185-189](/Users/Oli/Code/Foreman/src/mcp.ts), [docs/mcp.md:19-21](/Users/Oli/Code/Foreman/docs/mcp.md)
- Tools are filtered by role. A session with no role gets no tools — [src/tools/tool.ts:27-29](/Users/Oli/Code/Foreman/src/tools/tool.ts), [src/mcp.ts:48](/Users/Oli/Code/Foreman/src/mcp.ts)
  - Worker (4): `report`, `propose`, `note`, `tidy` — [src/tools/worker.ts:18-99](/Users/Oli/Code/Foreman/src/tools/worker.ts)
  - Orchestrator: 5 overview tools (`status`, `timeline`, `summary`, `cost`, `budget`) — [src/tools/overview.ts:11-40](/Users/Oli/Code/Foreman/src/tools/overview.ts); 28 orchestrator tools (`plan`, `next`, `spawn`, `send`, `own`, `review`, `feedback`, `deliver`, `sync`, `teardown`, `pause`, `resume`, `restart`, `tidy`, `unblock`, `workers`, `automerge`, `set_budget`, `decisions`, `accept`, `reject`, `propose`, `adr`, `ask`, `answer`, `note`, `notes`, `shots`) — [src/tools/orchestrator.ts:260-442](/Users/Oli/Code/Foreman/src/tools/orchestrator.ts); 3 task tools (`watch`, `baseline`, `together`) — [src/tools/tasks.ts:11-46](/Users/Oli/Code/Foreman/src/tools/tasks.ts)
  - Reviewer: none. It's a `claude -p` run without the server — [docs/mcp.md:23-27](/Users/Oli/Code/Foreman/docs/mcp.md), [src/review.ts:134-146](/Users/Oli/Code/Foreman/src/review.ts)
- The orchestrator runs with `--strict-mcp-config` (only Foreman's server), unless Telegram pings are on. In that case the user's servers stay so the Telegram plugin's server starts. It also runs with `--tools` limited to 13 built-ins and `--allowedTools` set to every `mcp__foreman__*` orchestrator tool — [src/up.ts:46-80](/Users/Oli/Code/Foreman/src/up.ts)
- With `--strict-mcp-config`, "Foreman's 35 MCP tools load in full (about 5.6K tokens) instead of being deferred behind tool search" — [docs/findings.md:161](/Users/Oli/Code/Foreman/docs/findings.md)
- Workers allow their 4 tools by name and deny `Bash(foreman *)` — [src/spawn.ts:58-78](/Users/Oli/Code/Foreman/src/spawn.ts), [src/spawn.ts:82-83](/Users/Oli/Code/Foreman/src/spawn.ts)
- A server keeps the code it started with, so "A fix to a tool reaches a session only after it restarts" — [docs/mcp.md:51-54](/Users/Oli/Code/Foreman/docs/mcp.md)

### Inferences
- The orchestrator tool count is now 36 (5 + 28 + 3). The 35 in findings.md and the table in docs/mcp.md (which lacks `own`) predate commit 4669cdb "give a running task more paths with the own tool (#116)". Inference from counting `tool("…")` calls.
- With no SDK, any newer MCP feature (resources, elicitation, progress or status notifications, structured output, array schemas) needs hand-written protocol code in src/mcp.ts. The server today has no path for writing a message to the client that isn't a reply.

### Gaps
- No repo doc records why the SDK was dropped. The rejected 2026-11-25 plan named `@modelcontextprotocol/sdk` (git show e47710e:docs/mcp.md, "What it would take to build", step 2), but the built server has none and no ADR explains the change.

## Does Foreman use MCP Tasks? Where and how?

### Takeaway
Yes, and it is the core of how the orchestrator waits. Three orchestrator tools (`watch`, `baseline`, `together`) return `resultType: "task"` when the client offers the tasks extension. Claude Code polls `tasks/get` every 5 s, and the completed task wakes the idle orchestrator with a `<task-notification>`. Workers and the reviewer use no tasks. Task support is minimal: no `input_required`/`tasks/update` input, no TTL, no progress notifications, and `statusMessage` is only set for the usage-limit notice.

### Cited Findings
- Constants: `TASKS = "io.modelcontextprotocol/tasks"`, `POLL_MS = 5_000` ("Claude Code clamps this to 250-30000 … so it bounds how late a finished task reaches the agent") — [src/mcp.ts:17-20](/Users/Oli/Code/Foreman/src/mcp.ts)
- `tools/call` on a task tool: first runs `now()`, a quick check that answers in the turn when there's nothing to wait for (each task tool's `now` returns the "busy" message when its lock is held). It returns a task only if `params._meta["io.modelcontextprotocol/clientCapabilities"].extensions` contains the tasks extension. Otherwise it runs the handler inline — [src/mcp.ts:66-72](/Users/Oli/Code/Foreman/src/mcp.ts), [src/mcp.ts:105-109](/Users/Oli/Code/Foreman/src/mcp.ts), [src/tools/tasks.ts:18](/Users/Oli/Code/Foreman/src/tools/tasks.ts), [src/tools/tasks.ts:33](/Users/Oli/Code/Foreman/src/tools/tasks.ts), [src/tools/tasks.ts:43](/Users/Oli/Code/Foreman/src/tools/tasks.ts)
- `startTask` keeps tasks in an in-memory `Map` with id `<tool>-<uuid>` and status `working|completed|cancelled`. It returns `{resultType:"task", taskId, status, createdAt, lastUpdatedAt, ttlMs:null, pollIntervalMs:5000}` — [src/mcp.ts:111-123](/Users/Oli/Code/Foreman/src/mcp.ts)
- The `TaskContext` gives handlers an `AbortSignal` and `status(message)` that sets `statusMessage` ("a way to show progress in /tasks") — [src/mcp.ts:8-10](/Users/Oli/Code/Foreman/src/mcp.ts), [src/mcp.ts:115-119](/Users/Oli/Code/Foreman/src/mcp.ts)
- Only `watch` passes `status` (as `notice`). It fires once when the usage limit is first seen. `baseline` and `together` pass only the signal — [src/tools/tasks.ts:19](/Users/Oli/Code/Foreman/src/tools/tasks.ts), [src/tools/tasks.ts:34-35](/Users/Oli/Code/Foreman/src/tools/tasks.ts), [src/tools/tasks.ts:44](/Users/Oli/Code/Foreman/src/tools/tasks.ts), [src/watch.ts:424](/Users/Oli/Code/Foreman/src/watch.ts), [src/watch.ts:254-257](/Users/Oli/Code/Foreman/src/watch.ts)
- `tasks/get` returns the task with `resultType:"complete"`, `ttlMs:null` and `pollIntervalMs`. `tasks/cancel` settles it as cancelled and aborts. `tasks/update` is a no-op: "Foreman's tasks never ask for input, so there's nothing to take" — [src/mcp.ts:74-88](/Users/Oli/Code/Foreman/src/mcp.ts)
- `watch` = the watcher loop (`watchFor`) that returns one line when something needs the orchestrator. `baseline` = run tests on the base branch N times. `together` = merge every open PR into a throwaway worktree and test — [src/tools/tasks.ts:11-46](/Users/Oli/Code/Foreman/src/tools/tasks.ts)
- Behaviour checked against Claude Code 2.1.332 (Enterprise login): Claude Code connects with protocol 2026-07-28 via `server/discover`. A task answer lets the turn end. Claude Code polls `tasks/get` at the given interval (10000 and 30000 honoured). Completion wakes the idle session with a `<task-notification>` 0.02 s later. The tab shows "1 MCP task still running". A 65-minute task woke the session after 131 polls. The 30-minute stdio idle timeout does not apply once the task is returned. No managed setting disables tasks — [docs/findings.md:139-154](/Users/Oli/Code/Foreman/docs/findings.md)
- Env vars that break tasks: `CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS=0`, `CLAUDE_CODE_DISABLE_MCP_TASK_BACKGROUND=1` (wait in place), `MCP_SDK_GENERATION=v1`, `MCP_PROTOCOL_NEGOTIATION=legacy` (lose tasks). docs/agents.md tells users to unset them when "The orchestrator's turn hangs on `watch`" — [docs/findings.md:149](/Users/Oli/Code/Foreman/docs/findings.md), [docs/agents.md:251](/Users/Oli/Code/Foreman/docs/agents.md)
- Tasks die with the session. A resumed session asks the new server about the old id, gets "unknown task" for five minutes, then reports the outcome unknown. So the orchestrator must call `watch` again after a restart, and a running baseline or together check is lost — [docs/findings.md:153](/Users/Oli/Code/Foreman/docs/findings.md), [docs/agents.md:98](/Users/Oli/Code/Foreman/docs/agents.md), [agents/orchestrator.md:101](/Users/Oli/Code/Foreman/agents/orchestrator.md)
- `claude -p` gets no tasks. Non-task clients get the plain result, which for `watch` blocks until something happens — [docs/findings.md:154](/Users/Oli/Code/Foreman/docs/findings.md), [docs/mcp.md:40](/Users/Oli/Code/Foreman/docs/mcp.md)
- The watch task completes after each event, so the orchestrator must re-call `watch` every time ("Handle every item in the line, then call `watch` again") — [agents/orchestrator.md:58-99](/Users/Oli/Code/Foreman/agents/orchestrator.md)
- Because it can forget, ADR-0015 keeps a Stop hook that blocks ending a turn with tasks in flight and no watch running. `watch` writes `.foreman/watch.pid` before replying so the hook sees it. The hook gives up after 3 blocks (`STOP_BLOCK_BUDGET`) — [docs/decisions/0015-the-stop-hook-keeps-the-orchestrator-from-ending.md:13-29](/Users/Oli/Code/Foreman/docs/decisions/0015-the-stop-hook-keeps-the-orchestrator-from-ending.md), [src/hooks.ts:382-413](/Users/Oli/Code/Foreman/src/hooks.ts), [src/lock.ts:10](/Users/Oli/Code/Foreman/src/lock.ts)
- Tests: [test/mcp.test.ts:94-147](/Users/Oli/Code/Foreman/test/mcp.test.ts), [test/tasks-tools.test.ts](/Users/Oli/Code/Foreman/test/tasks-tools.test.ts)
- History: 7c30914 "let the orchestrator wait on the watcher as an MCP task (#60)" and 00cf34c "run the watcher, baseline and together check as MCP tasks (#61)", both 2026-11-25. Then e31439f "make the watch task tests pass without fswatch (#63)" and 1ae060d "wake the orchestrator only for lines that need it… (#82)" — git log

### Inferences
- The "one-shot watch then re-arm" design is the main reason the Stop hook and the watch.pid lock still exist. Each watch task carries one wake, not a stream. Inference from ADR-0015 and orchestrator.md.
- `review` is long-running (screenshots plus a `claude -p` run, which can wait out a usage limit), but it is not a task tool. It opens a terminal tab running `foreman review-run`, and its result reaches the orchestrator via events.jsonl and the watcher (see the next section). Inference: it's a candidate for an MCP task.
- Worker sessions get no task tools at all. A worker waiting on a decision just ends its turn and waits for a socket message.

### Gaps
- No test or finding covers how multiple tasks behave at once (for example watch plus baseline plus together running together) in Claude Code's UI. Only single-task behaviour is recorded.
- No finding checks whether `statusMessage` actually shows in Claude Code's /tasks view.

## Does Foreman use Claude Code channels or server-pushed notifications to wake sessions? How does waking work today?

### Takeaway
Foreman's own server pushes nothing. Waking the orchestrator is done by completing the `watch` MCP task. The only channel in use is the third-party Telegram plugin (`--channels plugin:telegram@…`), which lets user replies from Telegram reach the orchestrator. A Foreman-owned channel was considered and rejected twice (research preview, and the user's org blocks channels). Orchestrator → worker messages go over Claude Code's `--messaging-socket-path` Unix socket, not MCP.

### Cited Findings
- ADR-0014 rejected "Push events into the session through a Claude Code channel": "Channels are a research preview, and the user's organisation blocks them … Not available to the user" — [docs/decisions/0014-the-watcher-the-baseline-and-the-together-check.md:27-31](/Users/Oli/Code/Foreman/docs/decisions/0014-the-watcher-the-baseline-and-the-together-check.md)
- The earlier MCP evaluation (2026-11-25, commit e47710e) said channels are "the one thing a CLI can't do, and it could replace the messaging socket the watcher uses to wake the orchestrator… Look again if channels leave research preview" — git show e47710e:docs/mcp.md
- Telegram: `foreman up` adds `--channels plugin:<installed telegram plugin>` and an `enabledPlugins` override, and drops `--strict-mcp-config` so the plugin's server can start — [src/up.ts:58-79](/Users/Oli/Code/Foreman/src/up.ts), [src/config.ts:48](/Users/Oli/Code/Foreman/src/config.ts)
- Telegram messages arrive as `<channel source="telegram" chat_id=… >`. The orchestrator treats them as the user's words and answers with the plugin's `reply` tool — [agents/orchestrator.md:131-139](/Users/Oli/Code/Foreman/agents/orchestrator.md), [docs/findings.md:83-93](/Users/Oli/Code/Foreman/docs/findings.md)
- ADR-0006: Telegram goes only through Claude Code's official plugin, loaded by the orchestrator alone. "It depends on the user's org allowing Claude Code channels" — [docs/decisions/0006-foreman-reaches-the-user-on-telegram-only-through.md:15-31](/Users/Oli/Code/Foreman/docs/decisions/0006-foreman-reaches-the-user-on-telegram-only-through.md)
- Workers and the reviewer never get `--channels` — [test/lifecycle.test.ts:170](/Users/Oli/Code/Foreman/test/lifecycle.test.ts), [test/review.test.ts:60](/Users/Oli/Code/Foreman/test/review.test.ts)
- Messaging socket: every session starts with `--messaging-socket-path <path>`. A message is one line, `{"type":"user","message":{"role":"user","content":…}}`, sent with `nc -U`. An idle session starts a turn with it, and "The receiver is told the message came from another session" — [docs/findings.md:5-11](/Users/Oli/Code/Foreman/docs/findings.md), [src/spawn.ts:72](/Users/Oli/Code/Foreman/src/spawn.ts), [src/up.ts:77](/Users/Oli/Code/Foreman/src/up.ts)
- `sendToTask` tries the socket first. If that fails, it writes the message to `.foreman/tasks/<id>/inbox/<ts>.md` and types "Foreman message waiting: read <file>…" into the worker's terminal tab, because "Typing long text into the TUI drops characters" — [src/send.ts:8-25](/Users/Oli/Code/Foreman/src/send.ts)
- Callers of `sendToTask` (all orchestrator → worker or watcher → worker): `send` and `own` tools [src/tools/orchestrator.ts:176-196](/Users/Oli/Code/Foreman/src/tools/orchestrator.ts), review feedback [src/review.ts:206](/Users/Oli/Code/Foreman/src/review.ts), decisions [src/decisions.ts:74](/Users/Oli/Code/Foreman/src/decisions.ts), notes [src/notes.ts:82](/Users/Oli/Code/Foreman/src/notes.ts), sync rebase requests [src/sync.ts:91](/Users/Oli/Code/Foreman/src/sync.ts), stall nudges [src/watch.ts:379-382](/Users/Oli/Code/Foreman/src/watch.ts)
- The orchestrator's socket is only probed (connect, send nothing) to tell whether an orchestrator is running — [src/up.ts:93-100](/Users/Oli/Code/Foreman/src/up.ts)
- `notifyOrchestrator` (send to the orchestrator's socket) is defined, but a repo-wide search finds no caller — [src/send.ts:27-29](/Users/Oli/Code/Foreman/src/send.ts)
- findings.md still says "the watcher posts its line to the orchestrator's socket as well as exiting", from the pre-MCP background-command era — [docs/findings.md:13-16](/Users/Oli/Code/Foreman/docs/findings.md)

### Inferences
- `notifyOrchestrator` looks like dead code left from before ADR-0014, and the "Waking the orchestrator" section of findings.md looks stale. Both are inferences from grep and history, not confirmed.
- A server-to-client push from Foreman's own server isn't possible with the current code: `serve` has no write path except replies.

### Gaps
- No finding records whether channels have left research preview, or whether the user's org policy has changed since 2026-11-25.

## How do workers report, ask decisions and finish? How does the reviewer run? Where are polling, file-watching and shell-scraping used?

### Takeaway
Workers call plain (non-task) MCP tools that append to files (`events.jsonl`, the decisions ledger, notes). The orchestrator learns about them only through the watcher's polling loop. The watcher does a lot of polling and scraping: fswatch with a 30 s fallback, `gh pr view` every 5 min, `lsof`/`ps` CPU sampling, transcript reading for activity and usage limits, and permission-block files from hooks. Answers go back to workers as socket messages. The reviewer is a `claude -p --json-schema` subprocess in its own terminal tab, and its verdict also travels through events.jsonl.

### Cited Findings
**Worker → orchestrator**
- `report` (done, blocked, needs-decision or rebased, plus summary, tests and assumptions) calls `transition(... {type:"reported"})` and returns "reported X". It doesn't wait for an answer — [src/tools/worker.ts:19-47](/Users/Oli/Code/Foreman/src/tools/worker.ts)
- Worker instructions: "Report only when the state changes, then stop and wait." "Don't report progress." — [agents/worker.md:30-41](/Users/Oli/Code/Foreman/agents/worker.md)
- `propose` records a decision in the ledger and a `proposed` event. The worker carries on and "You'll get a [foreman] message when it's accepted or rejected" — [src/tools/worker.ts:48-69](/Users/Oli/Code/Foreman/src/tools/worker.ts), [agents/worker.md:14](/Users/Oli/Code/Foreman/agents/worker.md)
- Only the lifecycle appends to events.jsonl. "The watcher wakes the orchestrator for every new line", so Foreman's own actions go to `log.jsonl` via `logRun` — [src/events.ts:14-23](/Users/Oli/Code/Foreman/src/events.ts), [src/events.ts:43-53](/Users/Oli/Code/Foreman/src/events.ts), [src/lifecycle.ts:111](/Users/Oli/Code/Foreman/src/lifecycle.ts), [AGENTS.md](/Users/Oli/Code/Foreman/AGENTS.md)
- Event types: done, blocked, needs-decision, rebased, reviewed, proposed, worker-closed — [src/events.ts:5-8](/Users/Oli/Code/Foreman/src/events.ts)

**Orchestrator → worker / user questions**
- The orchestrator answers a blocked or needs-decision report with `send` (plus `call`, recorded for the PR). Only money, lost work, merging and never-rule questions wait for the user, recorded with `ask` and `answer` in `.foreman/questions.jsonl`, with no timeout — [docs/decisions/0024-the-orchestrator-decides-mid-run-questions-itself-and.md:11-15](/Users/Oli/Code/Foreman/docs/decisions/0024-the-orchestrator-decides-mid-run-questions-itself-and.md), [src/questions.ts:21-65](/Users/Oli/Code/Foreman/src/questions.ts), [agents/orchestrator.md:18-19](/Users/Oli/Code/Foreman/agents/orchestrator.md), [agents/orchestrator.md:45-46](/Users/Oli/Code/Foreman/agents/orchestrator.md)
- The user is asked in the orchestrator's tab, or by Telegram `reply` when pings are on. `AskUserQuestion` is among the orchestrator's allowed built-ins. No MCP elicitation is used anywhere — [src/up.ts:47](/Users/Oli/Code/Foreman/src/up.ts), [agents/orchestrator.md:129-137](/Users/Oli/Code/Foreman/agents/orchestrator.md); repo-wide grep for "elicit" finds nothing in src/agents/skills/prompts.

**The watcher (inside the `watch` task)**
- Each pass: reads every task's events.jsonl, checks tab liveness via the terminal integration, reads transcripts for the last reply and usage-limit text, samples processes per worktree (`lsof`, `ps -o time`), syncs permission blocks, polls PRs with `gh pr view --json …` every `GH_POLL_MS` = 5 min (fetching origin then too), checks the base sha, checks budgets, and can merge, nudge, restart, pause, resume or stop workers — [src/watch.ts:351-432](/Users/Oli/Code/Foreman/src/watch.ts), [src/watch.ts:312-330](/Users/Oli/Code/Foreman/src/watch.ts)
- Between passes it waits on `fswatch -1 -r` over `.foreman/tasks`, `.git/refs` and `.git/packed-refs`, or 30 s (`POLL_MS`), whichever comes first — [src/watch.ts:392](/Users/Oli/Code/Foreman/src/watch.ts), [src/watch.ts:427](/Users/Oli/Code/Foreman/src/watch.ts), [src/watch.ts:454-464](/Users/Oli/Code/Foreman/src/watch.ts)
- Stall handling: a silent worker is nudged after `stallMinutes` (default 20) via the socket, restarted after twice that, and escalated as `stuck` after 2 restarts — [src/watch.ts:53-58](/Users/Oli/Code/Foreman/src/watch.ts), [src/watch.ts:260-304](/Users/Oli/Code/Foreman/src/watch.ts)
- Process facts it relies on (lsof speed, ps CPU time, caffeinate noise) — [docs/findings.md:45-56](/Users/Oli/Code/Foreman/docs/findings.md)
- Usage-limit detection scrapes transcript text, because "There's no reset time field" — [docs/findings.md:70-81](/Users/Oli/Code/Foreman/docs/findings.md)

**Permissions and approvals**
- Hooks: SessionStart, Stop, PermissionRequest, PermissionDenied and PreToolUse (edit area lock plus a merge/push block) all run `foreman hook …` — [hooks/hooks.json:1-22](/Users/Oli/Code/Foreman/hooks/hooks.json)
- Permission blocks are recorded from hooks and transcripts. The watcher wakes the orchestrator once per block with a `permission` line, and the user allows it in the worker's tab or says skip — [agents/orchestrator.md:121-129](/Users/Oli/Code/Foreman/agents/orchestrator.md), [src/watch.ts:129-132](/Users/Oli/Code/Foreman/src/watch.ts), [docs/findings.md:95-106](/Users/Oli/Code/Foreman/docs/findings.md)

**Reviewer**
- The `review` tool opens a terminal tab running `foreman review-run <id>` — [src/review.ts:58-64](/Users/Oli/Code/Foreman/src/review.ts)
- `runReview` takes screenshots, writes the diff, then runs `claude -p --output-format json --json-schema <verdict> --append-system-prompt-file prompts/reviewer.md --tools Read,Grep,Glob` (not `--agent`, since with it "--json-schema leaves structured_output empty"). It waits out usage limits and reruns. It writes verdict files and records a `reviewed` event, which the watcher turns into a wake — [src/review.ts:68-121](/Users/Oli/Code/Foreman/src/review.ts), [src/review.ts:134-146](/Users/Oli/Code/Foreman/src/review.ts), [docs/findings.md:66-68](/Users/Oli/Code/Foreman/docs/findings.md)
- Feedback is sent to the worker with `sendToTask`, capped at two revision rounds — [src/review.ts:195-206](/Users/Oli/Code/Foreman/src/review.ts)

**Status**
- The status pane is a separate `foreman pane --live` process that redraws every 2 s (`REDRAW_MS`) and re-reads spend every 30 s — [src/pane.ts:190-217](/Users/Oli/Code/Foreman/src/pane.ts)
- The SessionStart hook injects in-flight task state and "Watch task: running/not running" into the orchestrator's context — [src/hooks.ts:415-442](/Users/Oli/Code/Foreman/src/hooks.ts)

### Inferences
- Every worker → orchestrator signal takes the path tool → file → fswatch or 30 s poll → watcher pass → watch task completes → Claude Code's next `tasks/get` (≤5 s). Worst-case latency is roughly the fswatch latency (0.5 s) plus up to 5 s. Without fswatch it's up to 30 s. Inference from the constants.
- Places where an MCP feature could plausibly replace a non-MCP mechanism (inference, not decided anywhere in the repo):
  - Worker `needs-decision` → an MCP task on the worker's own server that completes when the orchestrator answers. Today: report, then the socket message.
  - Reviewer run → a `review` task tool, replacing the tab plus `foreman review-run` plus events.jsonl round trip.
  - Watch re-arming → a long-lived task, or a channel push, replacing the Stop-hook policing and watch.pid.
  - Status pane and `status` → MCP resources. None exist today.
  - User questions (`ask`) → MCP elicitation, which Foreman doesn't implement.
  - `baseline`/`together` progress → `statusMessage` updates, which they don't send today.

### Gaps
- No finding in the repo records whether Claude Code supports MCP elicitation, resources subscriptions, or `input_required` task status. Those would have to be checked against Claude Code docs (outside this task's scope).

## What do the repo's docs, ADRs, glossary and history say about MCP, channels and tasks, including what was tried and rejected?

### Takeaway
MCP adoption all happened on 2026-11-25. A doc first recommended against a server (e47710e). ADR-0013 then reversed that (CLI for people, MCP for agents), and ADR-0014 moved the watcher, baseline and together check to MCP tasks. Rejected along the way: channels (research preview, org-blocked), MCP-served skills (Team/Enterprise needs an admin setting), a plugin `.mcp.json` (would load everywhere), and dual CLI-plus-MCP front doors.

### Cited Findings
- ADR-0013: "The CLI is for people and the MCP server … is for agents." Rejected: every command in both places ("Two front doors"), and keeping the CLI with narrower Bash rules ("fixes only the permissions"). The reviewer is unchanged — [docs/decisions/0013-people-use-the-foreman-cli-and-agents-use.md:11-37](/Users/Oli/Code/Foreman/docs/decisions/0013-people-use-the-foreman-cli-and-agents-use.md)
- ADR-0014: `watch`, `baseline`, `together` become MCP task tools. Rejected: keeping background commands plus the socket ("re-arms the watcher after every event, and the Stop hook has to police it"), and channels — [docs/decisions/0014-the-watcher-the-baseline-and-the-together-check.md:11-36](/Users/Oli/Code/Foreman/docs/decisions/0014-the-watcher-the-baseline-and-the-together-check.md)
- ADR-0015: keeps the Stop hook watch check, superseding ADR-0014's line that the hook loses it — [docs/decisions/0015-the-stop-hook-keeps-the-orchestrator-from-ending.md:11-29](/Users/Oli/Code/Foreman/docs/decisions/0015-the-stop-hook-keeps-the-orchestrator-from-ending.md)
- docs/mcp.md is the current design note (why, what was built, the role/tool table, MCP tasks, trade-offs). It refers to the decisions as D-16, D-17 and D-21, which became ADR-0013, 0014 and 0015 (inferred from content) — [docs/mcp.md:1-54](/Users/Oli/Code/Foreman/docs/mcp.md)
- First evaluation (e47710e, "weigh up Foreman as an MCP server (#30)") recommended "Keep the CLI as Foreman's only interface, and don't build an MCP server now". It flagged channels as the one thing only MCP can do, and named the SDK — git show e47710e:docs/mcp.md
- MCP skills rejected: a stdio server declaring `io.modelcontextprotocol/skills` connected over 2026-07-28, but on Team/Enterprise its skills only load with managed `disableDirectMcpSkills: false`. They also don't load in `claude -p`. Foreman uses a second `--plugin-dir` instead — [docs/findings.md:127-137](/Users/Oli/Code/Foreman/docs/findings.md), [docs/mcp.md:54](/Users/Oli/Code/Foreman/docs/mcp.md), [docs/agents.md:219](/Users/Oli/Code/Foreman/docs/agents.md)
- Start-up context: `--strict-mcp-config` drops plugin servers, and `--channels` doesn't bring them back. `ENABLE_CLAUDEAI_MCP_SERVERS=false` made the first request grow from 57K to 111K tokens — [docs/findings.md:156-163](/Users/Oli/Code/Foreman/docs/findings.md)
- docs/agents.md "The CLI and the MCP server" and "MCP tasks" sections describe user-visible behaviour ("MCP task still running", re-call watch after restart) — [docs/agents.md:81-98](/Users/Oli/Code/Foreman/docs/agents.md)
- README: the orchestrator starts "with Foreman's MCP server, not your own", and keeps the user's servers when Telegram is on — [README.md:205](/Users/Oli/Code/Foreman/README.md)
- CHANGELOG entries for #57–#61 and #70 — [CHANGELOG.md:16-57](/Users/Oli/Code/Foreman/CHANGELOG.md)
- git log hits (MCP/task/channel): 8d01b76 (#57) per-role tools; 6ee4c6a (#58) workers over MCP; 79c09b5 (#59) orchestrator over MCP; 7c30914 (#60) watch as a task; 00cf34c (#61) watcher, baseline and together as tasks; df40661 (#62) README docs; e31439f (#63) tests without fswatch; f78e8e1 (#70) drop pre-MCP instructions; 4bfbdc0 (#105) start the orchestrator with only the tools and MCP server it needs; 1ae060d (#82) wake only for lines that need it. Other hits are about Foreman's own "tasks", not MCP — `git log --oneline | grep -i -E 'mcp|channel|task|notif'`
- Help text: commands that moved to MCP print "isn't a command anymore… call the X tool on Foreman's MCP server" — [src/help.ts:74-82](/Users/Oli/Code/Foreman/src/help.ts)

### Inferences
- GLOSSARY.md was not found to define MCP, channel or MCP task. The repo-wide grep for "mcp|channel" returned no GLOSSARY.md hits. Foreman's own word "task" (a unit of work) collides with "MCP task", and docs always say "MCP task" or "watch task" to tell them apart. Inference.

### Gaps
- None of the ADRs looks at MCP features beyond tools and tasks (resources, prompts, elicitation, sampling, progress notifications, roots). As far as the repo shows, they haven't been weighed, rather than weighed and rejected.
