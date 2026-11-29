# MCP features other than Tasks that matter for agent orchestration (as of 2026-11-29)

Scope note: current spec revision is **2026-07-28** (final published July 28, 2026). The next revision is targeted for **March 30, 2027** (moved from December 2026). Tasks is covered by another researcher and only mentioned where it touches other features. Foreman context checked locally: Foreman already runs its own stdio MCP server per orchestrator/worker (`/Users/Oli/Code/Foreman/src/mcp.ts`, launched via `--mcp-config`), already implements the `io.modelcontextprotocol/tasks` extension on 2026-07-28 via `server/discover`, sets no tool `annotations`/`outputSchema` that I could find by grep, and uses the Telegram plugin as a Claude Code **channel** (`--channels`) in `src/up.ts`.

## Big-picture changes in 2026-07-28 that frame everything else

### Takeaway
2026-07-28 made MCP stateless (no initialize handshake, no sessions), replaced server-initiated requests with Multi Round-Trip Requests (MRTR), replaced resource subscribe and the GET stream with `subscriptions/listen`, deprecated Roots, Sampling and Logging, and formalised an extensions framework (Apps, Tasks, Skills, Server Cards, Events). Any new orchestration design should target these shapes, not the 2025-11-25 ones.

### Cited Findings
- Protocol-level sessions and `Mcp-Session-Id` removed; list endpoints no longer vary per connection; servers needing cross-call state use "explicit, server-minted handles passed as ordinary tool arguments" (SEP-2567). — [2026-07-28 changelog](https://modelcontextprotocol.io/specification/2026-07-28/changelog)
- `initialize`/`initialized` removed; every request carries protocol version and client capabilities in `_meta`; new mandatory `server/discover` RPC advertises versions, capabilities, identity (SEP-2575). — [changelog](https://modelcontextprotocol.io/specification/2026-07-28/changelog)
- MRTR (SEP-2322) replaces server-initiated `roots/list`, `sampling/createMessage`, `elicitation/create`: server returns `InputRequiredResult` (`resultType: "input_required"`) with `inputRequests` and opaque `requestState`; client retries the original call with `inputResponses`, so any server instance can handle the retry. — [changelog](https://modelcontextprotocol.io/specification/2026-07-28/changelog); [RC blog post](https://blog.modelcontextprotocol.io/posts/2026-07-28-release-candidate/)
- Server-initiated requests may only be sent while the server is processing a client request (SEP-2260), now a MUST. — [RC blog post](https://blog.modelcontextprotocol.io/posts/2026-07-28-release-candidate/)
- SSE resumability (`Last-Event-ID`) removed: a broken response stream loses the in-flight request; client must re-issue it. — [changelog](https://modelcontextprotocol.io/specification/2026-07-28/changelog)
- Deprecated (SEP-2577): Roots (use tool params/resource URIs/server config), Sampling (call LLM provider APIs directly), Logging (stderr or OpenTelemetry). Still work in this release and any spec version published within a year; removal needs a separate SEP; minimum 12-month window (SEP-2596). — [RC blog post](https://blog.modelcontextprotocol.io/posts/2026-07-28-release-candidate/); [changelog](https://modelcontextprotocol.io/specification/2026-07-28/changelog)
- Claude Code has two MCP client runtimes; v2 is built on TS SDK 2.0 and adds 2026-07-28; used by default on v2.1.274+ in many session types and v2.1.232+ where feature flags are fetched; `MCP_PROTOCOL_NEGOTIATION=auto|legacy` controls whether servers are asked for the new revision. — [Claude Code MCP docs](https://code.claude.com/docs/en/mcp)

### Inferences
- For a local stdio server like Foreman's, the stateless change mostly matters as "don't rely on per-connection state in list results" and "state lives in explicit handles (task ids)", which Foreman already does with task ids.

### Gaps
- I did not verify every SDK's exact 2026-07-28 support level beyond Claude Code's own docs.

## Elicitation (form mode and URL mode) for structured human decisions

### Takeaway
Elicitation is active (not deprecated), now delivered via MRTR `inputRequests` rather than a server-initiated request, and Claude Code supports both form and URL modes in interactive terminal sessions, with hooks to automate answers. It is the most directly useful non-Tasks feature for "ask the human a structured decision" in an orchestrator, with sharp limits outside interactive sessions.

### Cited Findings
- Form mode: flat object schemas only; properties may be string (formats `email`, `uri`, `date`, `date-time`), number, boolean, or enum; the only arrays allowed are multi-select enums. Actions are accept/decline/cancel. — [Elicitation spec 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/client/elicitation)
- In 2026-07-28 an elicitation is delivered inside `InputRequiredResult.inputRequests` and answered in `inputResponses` on the retried request. — [Elicitation spec](https://modelcontextprotocol.io/specification/2026-07-28/client/elicitation)
- URL mode (introduced 2025-11-25; "design and implementation may change") sends the user to a URL for out-of-band interactions that must not pass through the client (credentials, OAuth to third parties, payments); `accept` means consent to open, not completion; the server learns completion from the retried request's `requestState`. — [Elicitation spec](https://modelcontextprotocol.io/specification/2026-07-28/client/elicitation)
- 2026-07-28 removed `notifications/elicitation/complete` and the `elicitationId` field; servers correlate via their own id in `requestState`. — [changelog](https://modelcontextprotocol.io/specification/2026-07-28/changelog)
- Claude Code: form mode shows a terminal dialog; URL mode asks whether to open a link (URL length cap about 8,000 chars, about 4,000 if heavily percent-escaped). Declares `elicitation: {form: {}, url: {}}` on 2026-07-28 connections and on earlier-revision connections to user-configured stdio/sse/http/ws servers (v2.1.287+); bare `elicitation: {}` (form only) for claude.ai connectors on older revisions. — [Claude Code MCP docs](https://code.claude.com/docs/en/mcp)
- `Elicitation` hook can auto-respond without a dialog; cloud sessions show elicitation as cards at claude.ai/code or the Desktop app's Code tab. — [Claude Code MCP docs](https://code.claude.com/docs/en/mcp)
- In `claude -p` runs and Agent SDK sessions, a task that asks a question is cancelled without running Elicitation hooks or `onElicitation`. A call waiting on an open elicitation dialog isn't backgrounded. — [Claude Code MCP docs](https://code.claude.com/docs/en/mcp)
- Claude Code first added elicitation plus Elicitation/ElicitationResult hooks in v2.1.76 (March 14, 2026) per secondary sources. — [turboai.dev](https://www.turboai.dev/blog/claude-code-env-vars-v2-1-76) (secondary)
- Client support for URL mode is uneven; servers should check `elicitation.url` before sending. One comparison lists VS Code Copilot as form-yes, URL unconfirmed. — [ChatForest](https://chatforest.com/guides/mcp-elicitation-explained/) (secondary, ~110 days old); [Scalekit](https://www.scalekit.com/blog/mcp-elicitation-explained) (secondary)

### Inferences
- Orchestration use: a Foreman tool (e.g. a worker's "need a decision" tool, or the orchestrator's decision tool) could return an `input_required` result with a form (enum of options + free-text note) so the human answers in a native dialog instead of free chat. Because the orchestrator runs as an interactive terminal session, this works there; it would not work for any `-p`/headless worker.
- URL mode fits a "review this diff/PR in the browser, then continue" step, but Claude Code only reports consent, not completion, so the server must check state on retry.
- Workers running in Rex tabs are interactive sessions, so a worker's elicitation would pop in the worker's tab, not the orchestrator's; routing decisions to the human via the orchestrator's session (or Telegram channel) remains a design choice.

### Gaps
- No authoritative cross-client elicitation support matrix found on modelcontextprotocol.io; only secondary tables.

## Sampling (incl. sampling with tools)

### Takeaway
Sampling lets a server ask the client's model to generate (and, since 2025-11-25, run a tool loop), but it is **deprecated** in 2026-07-28 and Claude Code does not document support for it. Do not build Foreman features on it.

### Cited Findings
- SEP-1577 added `tools` and `toolChoice` to `sampling/createMessage`, gated on client capability `sampling.tools`, and soft-deprecated `includeContext`; motivation cites low client adoption of sampling. — [SEP-1577](https://modelcontextprotocol.io/seps/1577--sampling-with-tools)
- 2026-07-28 deprecates Sampling (suggested migration: "integrate directly with LLM provider APIs") and reclassifies `includeContext` values `thisServer`/`allServers` as Deprecated. — [changelog](https://modelcontextprotocol.io/specification/2026-07-28/changelog)
- FastMCP v2.14.1 implemented sampling with tools; reference "everything" server added a `trigger-agentic-sampling` demo. — [FastMCP release](https://github.com/PrefectHQ/fastmcp/releases/tag/v2.14.1); [servers PR #3163](https://github.com/modelcontextprotocol/servers/pull/3163)
- Claude Code's MCP page documents roots, elicitation, tasks, resources, prompts, list_changed, channels, but does not mention sampling. — [Claude Code MCP docs](https://code.claude.com/docs/en/mcp)
- Secondary sources agree VS Code supports sampling and Claude Code does not. — search summary of community comparisons (secondary, not verified against vendor docs)

### Inferences
- Foreman already has a better primitive than sampling: it spawns full Claude Code worker sessions. Sampling would only be relevant for small "ask the orchestrator's model to classify this" calls, and is the wrong bet given deprecation and no Claude Code support.

### Gaps
- No primary Anthropic statement explicitly saying "Claude Code does not support sampling"; inferred from absence in the docs plus secondary sources.

## Resources, subscriptions, templates, resource links: live status of workers/tasks

### Takeaway
Resources can expose worker/task state as readable URIs (e.g. `foreman://task/{id}`), and 2026-07-28 moves per-resource change notifications onto `subscriptions/listen`. Claude Code surfaces resources via @-mentions and auto-added list/read tools and handles `list_changed`, but its docs do not mention resource-update subscriptions, so "push live status into the model via resource updates" is not something Claude Code acts on today.

### Cited Findings
- Resources are application-driven; servers declare `resources: {listChanged, subscribe}`; `resources/list` MUST NOT vary per-connection. — [Resources spec](https://modelcontextprotocol.io/specification/2026-07-28/server/resources)
- Resource templates use RFC 6570 URI templates and arguments can be auto-completed via the completion API. — [Resources spec](https://modelcontextprotocol.io/specification/2026-07-28/server/resources)
- `subscriptions/listen` replaces `resources/subscribe`/`unsubscribe` and the HTTP GET endpoint: one long-lived stream; client opts in to `toolsListChanged`, `promptsListChanged`, `resourcesListChanged`, `resourceSubscriptions: [uris]`; server must ack first with `notifications/subscriptions/acknowledged` and must not send unrequested types. — [Subscriptions spec](https://modelcontextprotocol.io/specification/2026-07-28/basic/patterns/subscriptions); [changelog](https://modelcontextprotocol.io/specification/2026-07-28/changelog)
- List and read results now carry required `ttlMs` and `cacheScope` (SEP-2549). — [changelog](https://modelcontextprotocol.io/specification/2026-07-28/changelog)
- Claude Code: resources via `@server:protocol://path` mentions (fetched as attachments, fuzzy-searchable), and "Claude Code automatically provides tools to list and read MCP resources when servers support them". With `claude -p`, a resource mention stays plain text. — [Claude Code MCP docs](https://code.claude.com/docs/en/mcp)
- Claude Code: on `list_changed`, interactive sessions refetch; `-p`/Agent SDK refresh only tools; on v2 runtime notifications arrive over a held-open stream Claude Code reopens with limits. — [Claude Code MCP docs](https://code.claude.com/docs/en/mcp)
- Roadmap: content annotations (audience, priority) are little adopted; maintainers "should consider deprecating them" if not useful. — [MCP roadmap](https://modelcontextprotocol.io/development/roadmap)
- Events extension rationale: existing notifications carry no parameters or payload, need a live connection, and have no resumption cursor. — [Events overview](https://modelcontextprotocol.io/extensions/events/overview)

### Inferences
- Useful for Foreman: expose `foreman://task/{id}` (brief, status, last events) and `foreman://tasks` as resources so the human can @-mention a task in the orchestrator, and so Claude can read status via the auto list/read tools without a bespoke tool. Lower value than tools because models see them as optional context.
- Not useful for waking the orchestrator: `notifications/resources/updated` does not start a model turn in Claude Code per its docs; Foreman's events.jsonl wake path (or channels) remains the mechanism.

### Gaps
- Claude Code docs don't say whether it opens `resourceSubscriptions` at all; could not confirm.
- Did not confirm whether Claude Code renders `resource_link` content items in tool results specially.

## Progress notifications and cancellation

### Takeaway
Progress (`notifications/progress` keyed by `progressToken`) and cancellation are core and active. In Claude Code, progress resets the idle timeout and shows in `/tasks` for task-backed calls but does not extend the hard wall-clock timeout; on stdio, cancellation is an explicit `notifications/cancelled`.

### Cited Findings
- Progress: client puts `progressToken` in request `_meta`; server MAY send `notifications/progress` with `progress` (must increase), optional `total`, optional `message`. — [Progress spec](https://modelcontextprotocol.io/specification/2026-07-28/basic/utilities/progress)
- Request-scoped notifications (`notifications/progress`, `notifications/message`) flow on the response stream of the related request, not on `subscriptions/listen`. — [changelog](https://modelcontextprotocol.io/specification/2026-07-28/changelog)
- Cancellation: Streamable HTTP closes the response stream (no notification needed); stdio MUST send `notifications/cancelled` with the request id. Servers may only send `notifications/cancelled` to tear down a `subscriptions/listen` stream. Implementations MAY reset timeouts on progress but SHOULD enforce a max. — [Cancellation spec](https://modelcontextprotocol.io/specification/2026-07-28/basic/utilities/cancellation)
- Claude Code: per-server `timeout` is a hard wall-clock limit and "progress notifications from the server don't extend it"; idle timeout (no response and no progress) defaults to 5 min for HTTP/SSE/WS/connectors and 30 min for stdio; default `MCP_TOOL_TIMEOUT` about 28 hours. A task entry in `/tasks` "shows the latest progress the server has reported". — [Claude Code MCP docs](https://code.claude.com/docs/en/mcp)
- Roadmap priority 1 ("Agentic Messaging Primitives") calls out the risk of "three answers to 'the server isn't done yet'" (Tasks, `subscriptions/listen`, progress) that don't share lifecycle, cancellation or error surface, and plans a composition review. — [MCP roadmap](https://modelcontextprotocol.io/development/roadmap)

### Inferences
- For any long-running Foreman tool on stdio (30-min idle window), periodic progress notifications are what keep the call alive and visible; Foreman's `src/mcp.ts` comment indicates its task tools already report progress to `/tasks`.

### Gaps
- None material.

## Logging, completions, prompts, roots

### Takeaway
Logging and Roots are deprecated; prompts are active and Claude Code exposes them as slash commands; completions are active but I found no Claude Code statement about supporting them. Prompts are the most useful of the four for Foreman.

### Cited Findings
- Logging: `logging/setLevel` removed; level now per-request via `io.modelcontextprotocol/logLevel` in `_meta`; servers MUST NOT emit `notifications/message` unless requested; Logging deprecated in favour of stderr/OpenTelemetry. OpenTelemetry trace context keys (`traceparent`, `tracestate`, `baggage`) in `_meta` documented (SEP-414). — [changelog](https://modelcontextprotocol.io/specification/2026-07-28/changelog)
- Roots deprecated (SEP-2577); `notifications/roots/list_changed` removed in 2026-07-28. — [changelog](https://modelcontextprotocol.io/specification/2026-07-28/changelog)
- Claude Code answers `roots/list` with the launch directory plus every additional working directory and sends `notifications/roots/list_changed` when that set changes (for earlier revisions); `roots/list` in task `inputRequests` is served outside the cloud. — [Claude Code MCP docs](https://code.claude.com/docs/en/mcp)
- Claude Code lists each MCP prompt as `/servername:promptname (MCP)`; `/mcp__servername__promptname args` also runs it. — [Claude Code MCP docs](https://code.claude.com/docs/en/mcp)
- Skills over MCP extension (Beta): servers provide skills alongside tools; Claude Code supports it for connectors, added servers and plugin servers; names are `<server>:<skill>`. — [Claude Code MCP docs](https://code.claude.com/docs/en/mcp); [Extensions overview](https://modelcontextprotocol.io/extensions/overview)
- Completions back resource-template and prompt argument auto-complete. — [Resources spec](https://modelcontextprotocol.io/specification/2026-07-28/server/resources)

### Inferences
- Foreman could expose user-facing actions as MCP prompts (e.g. `/foreman:status`, `/foreman:review <task>`) with completion over task ids, though Foreman already ships plugin skills/commands, so this is mostly a duplicate surface. Skills over MCP could let Foreman's server deliver role-specific skills to workers dynamically instead of via plugin files.
- Roots: Foreman should keep passing the worktree path via config/tool args rather than relying on `roots/list`.

### Gaps
- Did not find Claude Code docs on `completion/complete` support.

## Structured tool output, tool annotations, icons, Claude-specific _meta

### Takeaway
`outputSchema`/`structuredContent` and annotations are active; Claude Code acts on `readOnlyHint` (parallel execution, safe retry) and `idempotentHint` (safe retry), plus Anthropic-specific `_meta` keys for result size and forced human approval. These are cheap wins for an orchestrator's tool surface. The roadmap plans to redesign the `tools/call` result shape.

### Cited Findings
- Tool fields: `name`, `title`, `description`, `icons`, `inputSchema`, optional `outputSchema`, optional `annotations`; clients MUST treat annotations as untrusted unless the server is trusted. — [Tools spec](https://modelcontextprotocol.io/specification/2026-07-28/server/tools)
- `inputSchema`/`outputSchema` accept full JSON Schema 2020-12 (input root must be `type: "object"`), `structuredContent` may be any JSON value, no auto-dereferencing external `$ref` (SEP-2106). — [RC blog post](https://blog.modelcontextprotocol.io/posts/2026-07-28-release-candidate/)
- Servers SHOULD return tools in deterministic order for client caching and LLM prompt-cache hits. — [changelog](https://modelcontextprotocol.io/specification/2026-07-28/changelog)
- Claude Code: `readOnlyHint` means the call runs in parallel with other read-only calls and can be repeated once on a new connection; `idempotentHint` allows one repeat after a closed connection (HTTP/connector servers). — [Claude Code MCP docs](https://code.claude.com/docs/en/mcp)
- Claude Code: `_meta["anthropic/requiresUserInteraction"]: true` forces a permission prompt on every call, even in `auto`/`bypassPermissions`, ignores allow rules, denies in `dontAsk`/`-p`; meant for "consent or access-grant" steps. — [Claude Code MCP docs](https://code.claude.com/docs/en/mcp)
- Claude Code: `_meta["anthropic/maxResultSizeChars"]` raises a tool's persist-to-disk threshold from 50,000 up to 500,000 characters. — [Claude Code MCP docs](https://code.claude.com/docs/en/mcp)
- Roadmap: content plus structuredContent "has confused server and client authors alike"; a Core Primitives WG will redesign the `tools/call` result shape; also "progressive discovery" of large tool sets. — [MCP roadmap](https://modelcontextprotocol.io/development/roadmap)
- Experimental `experimental-ext-tool-annotations` repo holds draft annotations for action metadata and trust. — [Extensions overview](https://modelcontextprotocol.io/extensions/overview)

### Inferences
- Foreman's status/read tools (task list, overview) could set `readOnlyHint` so Claude Code runs them in parallel; state-changing tools that are safe to repeat (e.g. "mark done" by id) can set `idempotentHint`. `anthropic/requiresUserInteraction` fits a "merge"/"ship" tool where the orchestrator must never self-approve, even in auto mode.
- `outputSchema` would give the orchestrator machine-checkable worker reports, but given the planned result-shape redesign, keep the text content primary.

### Gaps
- Didn't verify whether Claude Code displays tool `icons` anywhere (terminal UI unlikely).

## MCP Apps (UI extension) and the extensions framework

### Takeaway
MCP Apps (`io.modelcontextprotocol/ui`) is a **Stable** official extension and widely supported by chat hosts (Claude web/desktop, ChatGPT, VS Code, Cursor, Goose, M365 Copilot), but **Claude Code does not render it**. Other official extensions: Tasks (Beta, to Core), Skills over MCP (Beta), Server Cards (Beta), Events (Beta), plus auth extensions.

### Cited Findings
- Extensions use reverse-DNS ids, negotiated through an `extensions` map (in per-request client capabilities and the `server/discover` response); lifecycle Experimental, Beta, Stable; always opt-in. — [Extensions overview](https://modelcontextprotocol.io/extensions/overview); [RC blog post](https://blog.modelcontextprotocol.io/posts/2026-07-28-release-candidate/)
- Stage table: MCP Apps Stable; MCP Tasks "Beta, to Core"; Skills over MCP Beta; Server Cards Beta; Events Beta; OAuth Client Credentials and Enterprise-Managed Authorization Stable. Experimental repos: interceptors, variants, tool-annotations, file-uploads, filesystems. — [Extensions overview](https://modelcontextprotocol.io/extensions/overview)
- MCP Apps mechanics: tool declares `_meta.ui.resourceUri` pointing to a `ui://` resource (MIME `text/html;profile=mcp-app`); host can preload it; renders in a sandboxed iframe; `_meta.ui.csp`/`permissions`; the app can call server tools, send messages (`ui/message`), update model context (`ui/update-model-context`), open links; tools can be app-only (`visibility: ["app"]`). — [MCP Apps overview](https://modelcontextprotocol.io/extensions/apps/overview); [Apps API docs](https://apps.extensions.modelcontextprotocol.io/api/documents/overview.html)
- Launch (Jan 26, 2026): Claude web and desktop, Goose, VS Code Insiders, ChatGPT "starting this week"; example servers include `system-monitor-server` (real-time dashboards), map, PDF, three.js. — [MCP Apps blog](https://blog.modelcontextprotocol.io/posts/2026-01-26-mcp-apps/)
- Official extension support matrix (community-maintained): Apps supported by Claude (web), Claude Desktop, VS Code Copilot, M365 Copilot, Goose, Postman, MCPJam, ChatGPT, Cursor, Glean and others; **Claude Code: Skills yes, Tasks yes, Apps no, Events no**; Claude (web) has Apps, Skills, Tasks. — [Extension client matrix](https://modelcontextprotocol.io/extensions/client-matrix)
- Claude Code hides `ui://` resources from @ suggestions and resource lists; adding `model` to a tool's `_meta.ui.visibility` exposes an otherwise UI-only tool to Claude. — [Claude Code MCP docs](https://code.claude.com/docs/en/mcp)

### Inferences
- An MCP App "Foreman dashboard" (worker grid, approve buttons calling tools) would only appear if the orchestrator ran in Claude Desktop/web, not in the Claude Code terminal Foreman uses. Foreman's Rex status pane fills this role today. Low priority unless Foreman targets the Desktop app.

### Gaps
- No date found for Claude Code terminal or Desktop Code-tab MCP Apps support.

## Server-initiated notifications, Events extension, channels, transport changes

### Takeaway
Core MCP still has no general "wake the agent" push; the new **Events** extension (SEP-3415 Final, Beta) adds parameterised, resumable events by poll/push/webhook, but Claude Code doesn't support it yet. Claude Code's proprietary **channels** (`claude/channel`) is the working push-into-session mechanism today, with a caveat on 2026-07-28.

### Cited Findings
- Events: `events/list` (name, `inputSchema`, `payloadSchema`, delivery modes), subscribe with a cursor, occurrences `{eventId, name, timestamp, data, cursor}`, resumption with `truncated: true` when the server can't serve from the cursor; modes `events/poll`, `events/stream` (push; fits stdio), `events/subscribe` (webhook). "The client SDK hands each event to the agent runtime, which decides how to react, for example by starting a new agent turn." — [Events overview](https://modelcontextprotocol.io/extensions/events/overview)
- Events support: MCPJam full; ChatGPT partial (webhook only); OpenCode partial (push only); Claude Code not listed as supporting. — [Extension client matrix](https://modelcontextprotocol.io/extensions/client-matrix)
- Roadmap: Tasks & Events WG working on "server-initiated events... channels and subscriptions for push delivery, including webhooks" so servers can tell clients work finished without polling. — [MCP roadmap](https://modelcontextprotocol.io/development/roadmap)
- Claude Code channels: server declares `claude/channel`, user opts in with `--channels`; on the v2 runtime, a channel server that negotiates 2026-07-28 "can't deliver channel messages, so Claude Code doesn't register it as a channel"; `MCP_PROTOCOL_NEGOTIATION=legacy` keeps stdio servers on the earlier handshake. — [Claude Code MCP docs](https://code.claude.com/docs/en/mcp)
- Claude Code: when a task's result arrives and Claude is idle, "Claude starts on it unprompted". — [Claude Code MCP docs](https://code.claude.com/docs/en/mcp)
- Transport: Streamable HTTP requires `Mcp-Method`/`Mcp-Name` headers (SEP-2243); roadmap plans "HTTP over stdio" (Streamable HTTP as the single binding, possibly HTTP/2 over stdio) and ETag caching. — [changelog](https://modelcontextprotocol.io/specification/2026-07-28/changelog); [MCP roadmap](https://modelcontextprotocol.io/development/roadmap)

### Inferences
- For waking Foreman's orchestrator, the standard-track answer is Events (push mode over stdio) once Claude Code implements it; until then, the options are channels (proprietary, breaks if Foreman's server negotiates 2026-07-28 while also being the channel, since Foreman's server already speaks 2026-07-28 for Tasks) or a task result arriving while idle (which already starts a turn). That last behaviour may be a standards-based way to wake the orchestrator: a long-running orchestrator-side task tool "wait for next worker event" that completes when events.jsonl grows.
- The Telegram plugin channel Foreman uses is unaffected only as long as that plugin's server stays on the older revision.

### Gaps
- No Claude Code roadmap statement on Events support found.

## Server identity and discovery (.well-known, Server Cards)

### Takeaway
`server/discover` is mandatory in-protocol identity/capability discovery; Server Cards (SEP-2127 Final, extension Beta) give pre-connection discovery for remote servers. Neither matters much for a local stdio orchestrator server.

### Cited Findings
- SEP-2127: Final, Extensions Track, id `io.modelcontextprotocol/server-card`; recommended location `<streamable-http-url>/server-card`, with domain-level discovery via `/.well-known/ai-catalog.json`; cards cover identity and remote endpoints only, not tools or capabilities; if card and `server/discover` disagree, clients SHOULD prefer `server/discover`. — [SEP-2127](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/seps/2127-mcp-server-cards.md)
- Earlier SEP-1649 proposed `/.well-known/mcp/server-card.json`, which remains the most deployed path in the wild; a Nov 2026 survey of 1,008 AI tool sites found 62 publishing an MCP card and 16 an A2A card. — [SEP-1649 issue](https://github.com/modelcontextprotocol/modelcontextprotocol/issues/1649); [DEV survey](https://dev.to/sarathkavuru/mcp-server-cards-in-the-wild-62-of-1008-ai-tool-sites-publish-one-25-answer-an-open-handshake-4p9d) (secondary)
- Clients SHOULD send `clientInfo` on each request and servers SHOULD send `serverInfo` in each result `_meta`. — [changelog](https://modelcontextprotocol.io/specification/2026-07-28/changelog)

### Inferences
- Per-request `clientInfo` could let one Foreman server tell orchestrator calls from worker calls without separate config, though Foreman already passes role via env in `mcpArgs`.

### Gaps
- None material for Foreman.

## Agent-to-agent patterns over MCP and relation to A2A

### Takeaway
MCP's official stance treats agent delegation as an open question being evaluated by an Agents Interest Group (agent-as-tool, remote-agent, supervisor/sub-agent), building on Tasks. A2A (now also under the Linux Foundation's Agentic AI Foundation) is positioned as the agent-to-agent protocol, with MCP for each agent's tools. For a single-machine orchestrator like Foreman, MCP + Tasks is the relevant layer; A2A targets cross-organisation agents.

### Cited Findings
- MCP Agents IG mission: agent-backed systems are "typically exposed as ordinary tools or through framework-specific integrations, leaving durable execution, capability discovery, delegation, and multi-turn interaction to ad hoc conventions"; in scope: "agent-as-tool, remote-agent, and supervisor/sub-agent patterns, to determine whether an Agents Extension is needed to complement Tasks". — [Agents IG charter](https://modelcontextprotocol.io/community/interest-groups/agents)
- Roadmap priority 3: agents spawning "sub-agents that should get narrower authority than their parent"; work on agent identity and delegation (Workload Identity Federation, ID-JAG, RFC 8693 token exchange), DPoP. — [MCP roadmap](https://modelcontextprotocol.io/development/roadmap)
- A2A official docs: "A2A connects the agents to each other; MCP connects each agent to its own tools"; "Used together, MCP gives each agent depth, and A2A gives your system reach"; site banner: "A2A joins the Agentic AI Foundation". — [A2A and MCP](https://a2a-protocol.org/latest/topics/a2a-and-mcp/)
- Common production pattern reported: A2A across trust boundaries, MCP inside each agent. — [akoode](https://www.akoode.com/blog/mcp-vs-a2a) (secondary); [DEV](https://dev.to/jeff_pdc/a2a-vs-mcp-in-2026-when-agents-should-talk-to-agents-instead-of-calling-tools-4b9g) (secondary)
- Claude Code: when a subagent's MCP call becomes a task in a terminal session, the subagent waits for the result. — [Claude Code MCP docs](https://code.claude.com/docs/en/mcp)

### Inferences
- Foreman's pattern (orchestrator delegates to workers via its own MCP server, workers report back through tools) is exactly the "supervisor/sub-agent" case the Agents IG is studying; worth watching for an Agents Extension, but there is nothing standard to adopt yet.

### Gaps
- A2A version and exact AAIF join date conflict across secondary sources (some say June 2025 to LF, August 2026 to AAIF); not resolved.

## Which features are well supported by major clients vs mostly unimplemented

### Takeaway
Well supported: tools (with annotations), prompts, resources (read), list_changed, progress, cancellation, elicitation (Claude Code form+URL), MCP Apps in chat hosts, Skills and Tasks in Claude Code. Weak or absent: sampling (deprecated; not in Claude Code), resource-update subscriptions acted on by the model, Events (only MCPJam fully), Apps in Claude Code, logging (deprecated), Server Cards adoption.

### Cited Findings
- Extension matrix rows: Claude (web) Apps/Skills/Tasks; Claude Desktop Apps; Claude Code Skills/Tasks; VS Code Copilot Apps/Skills; ChatGPT Apps, partial Skills, partial Events; Cursor Apps; MCPJam Apps/Skills/Tasks/Events; Glean Apps/EntAuth/Skills/Tasks. — [Extension client matrix](https://modelcontextprotocol.io/extensions/client-matrix)
- Claude Code supported core features per its docs: elicitation form+URL, tasks (v2.1.304+), resources via @ and auto tools, prompts as slash commands, roots, list_changed, progress (idle timeout), cancellation via `/tasks`, annotations (`readOnlyHint`, `idempotentHint`), channels, Skills over MCP. Not mentioned: sampling, logging, completions, resource subscriptions, MCP Apps rendering. — [Claude Code MCP docs](https://code.claude.com/docs/en/mcp)
- Tasks in Claude Code are not available in the VS Code extension or desktop app; non-interactive runs cancel tasks that ask questions. — [Claude Code MCP docs](https://code.claude.com/docs/en/mcp); [Upstash blog](https://upstash.com/blog/claude-code-mcp-tasks) (secondary)
- Annotations underused: roadmap says most implementers haven't adopted content annotations. — [MCP roadmap](https://modelcontextprotocol.io/development/roadmap)

### Inferences
- Ranked for Foreman (highest value, lowest risk first): (1) tool annotations and the `anthropic/*` _meta keys; (2) elicitation via MRTR for human decisions in the orchestrator; (3) progress on long tools; (4) resources/templates for task status @-mentions; (5) Skills over MCP for role-specific worker instructions; (6) watch Events and the Agents IG; skip sampling, roots, logging and (for the terminal) MCP Apps.

### Gaps
- The extension matrix is community-maintained and may lag; core-feature support across non-Claude clients was only found in secondary sources.
