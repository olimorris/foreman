# Claude Code

Claude Code is Foreman's default coding agent, and so far its only one. Every orchestrator, worker and reviewer session runs in it.

## Requirements

- Claude Code 2.1.331 or later, for the messaging socket. `foreman doctor` checks the version.
- For Telegram pings, the official Telegram plugin, installed and paired. `foreman doctor` checks that only when `telegram` is set in `.foreman/config.json`.

## How Foreman uses it

- Foreman installs as a Claude Code plugin. `.claude-plugin/plugin.json` at the repo root points `hooks` at `hooks.json` in this folder, and Claude Code loads Foreman's skills from `skills/` at the root.
- The PreToolUse hook blocks the call when Foreman's check fails. See "When the PreToolUse hook fails" below.
- Each hook runs `foreman hook <event>`. `events.ts` reads the hook's JSON into one of Foreman's events and writes Foreman's reply back as the JSON Claude Code expects.
- `launch.ts` turns a session's role, prompt, model, grants and Foreman's tool server into `claude` flags. The orchestrator and workers get their role prompt inline with `--agents` and `--agent`. The reviewer runs `claude -p` with its prompt in `--append-system-prompt`.
- Each role's prompt is the shared one in `prompts/` at the repo root, followed by this folder's `prompts/<role>.md`, which holds what only applies in Claude Code.
- `history.ts` reads a session's transcript under `~/.claude/projects` for its replies and their cost, what it's doing now, whether it hit the usage limit and which calls auto mode refused. `models.ts` holds the list prices.
- `messages.ts` sends a message into a running session through its `--messaging-socket-path`.
- `trust.ts` marks each worktree as trusted in `~/.claude.json`, so a worker never stops at the trust dialog.

## What we learned

### Inline agents

Checked against Claude Code 2.1.332, with a throwaway interactive session in a scratch repo, started under `script` so it had a terminal, and messaged through its socket.

- `--agents '{"<name>": {"description": "...", "prompt": "..."}}' --agent <name>` works in an interactive session, not just with `-p`. The full orchestrator prompt, about 25KB, passed on the command line, and the session answered from it.
- On `--resume`, the session keeps the prompt it started with. A resume with a changed prompt in `--agents` still answered from the old one. A plugin agent started with `--agent <plugin>:<name>` does the same when its file changes, so moving from the plugin's `agents/` folder to `--agents` changes nothing for a resumed session.
- An inline agent exists only in the session started with it. Every agent in a loaded plugin's `agents/` folder shows as a subagent type in every session, so Foreman's roles no longer show up in the user's own sessions.

### Messaging socket

- `claude --messaging-socket-path <path>` sets where a session binds its inbox. Foreman picks the path at spawn time, so it never has to discover a worker's socket.
- The socket's directory must be a real directory with mode 700. `/tmp` is refused because it's a symlink.
- One line per message: `{"type":"user","message":{"role":"user","content":"..."}}`. No auth line is needed on macOS for a socket you own.
- A running session accepts a connection on its socket. A socket file can outlive its session, but a connection to it is refused. `foreman up` and `foreman remove` connect with `nc -U` and send nothing to tell whether the repo's orchestrator is running.
- An idle session starts a turn with the message. The receiver is told the message came from another session, along with a warning against permission laundering.

### Waking the orchestrator

- A background command that exits doesn't reliably wake an idle session. These sessions run with `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE` from user settings, where Bash runs inside a script.
- So the watcher posts its line to the orchestrator's socket as well as exiting. The socket wake was proven above.

### Folder trust

- A new worktree under `.foreman/worktrees/` shows Claude Code's trust dialog even when a folder above the repo is trusted. The repo root itself didn't prompt.

### Permissions

- Edit and Write permission rules, as Claude Code documents them at https://code.claude.com/docs/en/permissions (checked 2026-12-01), and how `pathrules.ts` reads them:
  - The rules come from `permissions.ask` and `permissions.deny` in `~/.claude/settings.json` (or `$CLAUDE_CONFIG_DIR/settings.json`), the repo's `.claude/settings.json` and `.claude/settings.local.json`. Deny beats ask and ask beats allow, across every file. The local file is gitignored, so it exists only in the main checkout, and a worktree session loads it from there.
  - Only `Edit(path)` takes a path for editing. `Edit` covers every tool that edits files. A path on `Write`, `MultiEdit` or `NotebookEdit` is accepted but never matched, so only the bare tool name counts for those. A `Read(path)` deny rule also refuses edits to that path. A bare `Edit` rule, or `Edit(*)`, covers every path.
  - Paths are gitignore patterns. `//path` is absolute from the filesystem root, `~/path` is from home, `/path` is from the settings source's anchor and `path` or `./path` is from the session's folder. The anchor is the primary working directory (the worker's worktree) for project and local settings, and `~/.claude` for user settings, so `/docs/**` in user settings means `~/.claude/docs/**`.
  - A bare file name such as `project.yml` or `*.yml` matches at any depth. A pattern with a `/` in the middle, such as `src/gen/**` or `/src/**`, matches only at its anchor. A deny or ask `name/**` with a single folder name matches a folder called `name` at any depth. A pattern that matches a folder covers everything in it.
  - A `!` pattern in a deny or ask list carves paths out of the relative rules before it in the same file, and can't reach a rule anchored with `/`, `~/` or `//`.
  - Not checked: managed settings, `--settings` files, symlinks and Windows paths. We matched against the documentation only and haven't driven a real Claude Code session against each pattern shape.

- Without `--allowedTools "Bash(foreman *)"`, the orchestrator has to ask before every `foreman` call. In `-p` mode that left the Stop guard and the blocked tool calls going round in a loop until the block budget ran out.
- Workers inherit the user's global instructions. A rule like "never run git commit" overrides the worker's brief.
- Auto mode's classifier blocked a worker's `git commit` even with `--allowedTools "Bash(git commit *)"`. Two things got in the way. In code mode the classifier judges the whole script before any allow rule is checked. And a chained command such as `git add && git commit && git log` only skips the classifier when every part matches an allow rule. What worked: launch workers with code mode off (`--settings '{"env":{"CLAUDE_CODE_EXPERIMENTAL_CODE_MODE":"0"}}'`) and grant the commit in the worker's first prompt, which the classifier counts as the user's intent.
- `--allowedTools`, `--add-dir` and `--tools` take any number of values, so they swallow a prompt that follows them. Put `--` before an interactive prompt, and pipe a `-p` prompt on stdin.
- Workers share the orchestrator's Rex session, and a user hook that tells every Claude session to name its Rex session makes each worker rename it. The worker instructions forbid renaming.

- Auto mode refuses every Edit and Write inside the directory of a loaded `--plugin-dir` plugin, with "the classifier gave no verdict". Scratch repos for testing Foreman must live outside the plugin folder.
- A new repo root shows the trust prompt too, and a message typed into it answers "No" and exits. `foreman up` pre-trusts the repo root.
- Any `claude` started with `REX_SESSION` set follows the user's hook and renames that Rex session. Workers start without `REX_SESSION` and `REX_BLOCK`.
- `foreman up` runs the orchestrator in the user's own pane, so it keeps `REX_SESSION` and `REX_BLOCK`. Its MCP server needs them to open worker tabs in that session. A user hook that names Rex sessions would rename the user's session, so the orchestrator's instructions and session-start context tell it to ignore that hook, and `foreman up` names the orchestrator's tab "Foreman" instead.
- `rex whoami --json` gives `session_id`, `window_id` and `block_id` for the block in `REX_BLOCK`. Without `REX_BLOCK` it gives none of them. `rex window rename -s SESSION WINDOW LABEL` renames that tab and leaves the session's name alone.

### Reviewer

- `claude -p --agent <name> --json-schema …` returns prose with `structured_output` empty. Without `--agent`, the schema is honoured. So the reviewer runs with its prompt in `--append-system-prompt` and `--tools Read,Grep,Glob`.

### Usage limit

Checked against Claude Code 2.1.332 without spending usage: its docs, its changelog, its binary's strings and transcripts already on this machine. None of those transcripts had hit a usage limit, so the line Foreman matches is inferred from other API errors.

- The tab shows "You've hit your session limit · resets 3:45pm" or "You've hit your weekly limit · resets Mon 12:00am". The time is the machine's local time, with no date unless it's further out.
- `autoContinueAtUsageLimit` defaults to true. An interactive session then waits with "Continuing automatically at 3:45pm · Esc to cancel" and carries on by itself at the reset, up to three times in a row. It doesn't wait if Claude Code exits or relaunches during the wait.
- `claude -p` never waits. It exits with the limit message as its result, so a review that hits the limit fails unless Foreman reruns it.
- Every API error lands in the transcript as an assistant line with `"model":"<synthetic>"`, `"isApiErrorMessage":true`, an `error` type such as `authentication_failed` or `rate_limit`, and the message as its text. There's no reset time field, so Foreman reads it from the text. Versions before 2.1 wrote `Claude AI usage limit reached|<epoch seconds>` instead.
- `error: "rate_limit"` covers ordinary throttling too ("API Error: Rate limit reached"), which Claude Code retries itself. Only text about the usage limit or "hit your limit" counts as the account's limit.
- The only machine-readable reset time is the status line's input: `rate_limits.five_hour.resets_at` and `rate_limits.seven_day.resets_at`, in epoch seconds, for Pro, Max and Ultra accounts only. Using it would mean replacing the user's status line in every worker, so Foreman doesn't.
- The StopFailure hook gets `error: "rate_limit"` with no reset time.
- When the text has no time Foreman can read, it tries again an hour later. A worker resumed too early hits the limit again at no cost and is paused with the new time.

### Telegram

Checked against the Telegram plugin 0.0.7 and Claude Code 2.1.332.

- The plugin is an MCP server that also polls Telegram as a bot. It's published as `telegram@claude-plugins-official`, and Claude Code's plugin directory installs the same plugin as `telegram@anthropic-plugin-directory`. `~/.claude/plugins/installed_plugins.json` lists the ids installed.
- Any session with the plugin enabled starts the server, `claude -p` included, not just sessions started with `--channels`. Telegram allows one poller per bot token, so on start the server sends SIGTERM to the pid in `~/.claude/channels/telegram/bot.pid` and takes over. The newest session always owns the bot, and the one before loses it with no warning.
- `--settings '{"enabledPlugins":{"telegram@<marketplace>":false}}'` keeps the plugin out of one session even when the user enabled it for every session. A `claude -p` run with it had no Telegram tools and left `bot.pid` alone. The same run without it listed the tools and replaced the poller.
- `--channels plugin:<name>@<marketplace>` is a hidden flag. It takes several values, so a prompt after it is read as another channel and fails with "--channels entries must be tagged". Put it before another flag, or end it with `--`.
- Without `--channels`, the `reply`, `react` and `edit_message` tools still work, so pings go out. Messages from Telegram only reach a session started with `--channels`, as `<channel source="telegram" chat_id="..." message_id="..." user="..." ts="...">`.
- Plugin channels must be on Claude Code's approved allowlist, and a Team or Enterprise organisation can turn channels off. A `claude -p` run with `--channels` logged nothing about channels, so check messages from Telegram in an interactive session.
- `reply` needs a `chat_id`. For a direct message it's the user's numeric id, which pairing adds to `allowFrom` in `~/.claude/channels/telegram/access.json`. The token lives in `~/.claude/channels/telegram/.env` as `TELEGRAM_BOT_TOKEN`, and `TELEGRAM_STATE_DIR` moves that whole folder.

### Permission blocks

Checked against Claude Code 2.1.332: its binary's strings, transcripts already on this machine, and a `claude -p` run with hooks that logged their input. A second run to see the PermissionDenied hook fire was itself refused by the auto mode of the session running it, so that hook's input comes from the binary's schema.

- The PermissionRequest hook fires when a permission prompt shows. Its input has `session_id`, `transcript_path`, `cwd`, `permission_mode`, `tool_name`, `tool_input` and `permission_suggestions`, but no `tool_use_id`. A hook that prints nothing leaves the prompt as it is.
- `claude -p` fires PermissionRequest too, then refuses the call at once without asking. So a PermissionRequest from the reviewer is never a prompt it waits at.
- `claude -p --output-format json` lists each call it refused in `permission_denials`, with `tool_name`, `tool_use_id` and `tool_input`.
- For a Bash command, `permission_suggestions` holds an `addRules` entry with the exact command, like `Bash(curl -sI https://example.com)`. That only allows the same call again, so Foreman suggests the command's leading words with a wildcard instead, like `Bash(curl *)`.
- The PermissionDenied hook fires after auto mode refuses a call, with `tool_name`, `tool_input`, `tool_use_id` and `reason`. Returning `{"hookSpecificOutput":{"hookEventName":"PermissionDenied","retry":true}}` tells the model it may try again. Foreman returns nothing.
- Auto mode's refusal lands in the transcript as the call's `tool_result`, with `is_error` and text starting "Permission for this action was denied by the Claude Code auto mode classifier. Reason: [Destructive or Unwanted Actions]". The text tells the model to carry on with other work, and the session does. Other refusals start "Permission for this action has been denied".
- The Notification hook also fires for a prompt, with `notification_type` `permission_prompt`, but it only carries a message and a title. PermissionRequest names the tool and its input, so Foreman uses that.
- A session at a prompt has already written the call's `tool_use` line and writes nothing more until the user answers. Yes runs the call. No writes a `tool_result` starting "The user doesn't want to proceed with this tool use". Either way the call gets its `tool_result`, which is how Foreman knows the prompt was answered.

### The user's skills in worktree sessions

Checked against Claude Code 2.1.332 on a Claude Enterprise login, with a session started like a worker: from a worktree, in auto mode.

- Claude Code loads skills from an MCP server that declares the `io.modelcontextprotocol/skills` extension. A stdio server passed with `--mcp-config` connected over protocol 2026-07-28 through `server/discover`, but its skills never reached the session. The debug log said: "On the Team and Enterprise plans, this app uses the skills of an MCP server that it connects to directly only if managed settings turn them on. Only an administrator can change that." The setting is `disableDirectMcpSkills: false` in managed settings.
- MCP skills also don't load in `claude -p`, and need a Fable, Opus 4.8, Sonnet 5 or Haiku 5.5 model or later and a direct connection to Anthropic, according to the MCP docs.
- A second `--plugin-dir` works on any plan. Foreman's is a folder with `.claude-plugin/plugin.json` and a `skills` symlink to `.foreman/skills`. Claude Code follows the link and names each skill `<plugin>:<folder>`, such as `user-skills:adr`, even when the frontmatter's `name` differs.
- The plugin's `skills` folder also works as a real folder holding one link per skill. With `claude -p --plugin-dir` on 2.1.332, links to skill folders in two different places all loaded as `user-skills:<folder>`. Where a global skill and a repo skill shared a name, the link pointed at the repo's copy and the session showed the repo's description.
- Loading a plugin skill with the Skill tool in auto mode asked nothing, so no `Skill(...)` allow rule is needed.
- An inline plugin passes a security check when it loads. The debug log showed "judged by cc-plugin-sec-default: admitted".
- The session's skill watcher listed only the user and project skill folders, so expect a skill added mid-run to reach only sessions started after it.

### MCP tasks

Checked against Claude Code 2.1.332 on a Claude Enterprise login, with an interactive session started like the orchestrator: `FOREMAN_ROLE=orchestrator`, auto mode, and a stdio server passed with `--mcp-config`. The plugin and its hooks were left out, so the Stop hook's watcher check didn't get in the way.

- Claude Code connects to a stdio server on protocol 2026-07-28 through `server/discover`, with `io.modelcontextprotocol/tasks` under `extensions` in the client capabilities on every request. The server declares the same extension in its `server/discover` capabilities. `initialize` never came.
- A `tools/call` answered with `resultType: "task"` lets the turn end at once. Claude got "MCP tool "spike/wait" started server-side task wait-z1cmlu9f. It was moved to the background as task ka8e0z4f2 and keeps running on the server; you'll receive a notification with the result when it completes", and ended its turn with one sentence.
- Claude Code then sends `tasks/get` straight away and once per `pollIntervalMs`. It honoured 10000 and 30000. A `tasks/get` answer needs `resultType: "complete"`.
- When `tasks/get` says `completed`, the idle session wakes and starts a turn on its own. Claude gets a `<task-notification>` with the summary "MCP task wait-z1cmlu9f (spike/wait) completed." and the tool's text as the result. It arrived 0.02 seconds after the `tasks/get` that saw it complete.
- In the tab, the user sees "1 MCP task still running" next to the turn's time while it waits, then the line "⏺ MCP task wait-z1cmlu9f (spike/wait) completed." followed by Claude's reply. Nothing says the message came from another Claude session.
- Auto mode let the call through without asking, with no allow rule for the tool.
- No managed setting turns tasks off. The MCP docs say "You can't turn MCP tasks on for your account in a setting", and list only `CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS=0` and `CLAUDE_CODE_DISABLE_MCP_TASK_BACKGROUND=1` as ways to make Claude wait for a task in place, and `MCP_SDK_GENERATION=v1` or `MCP_PROTOCOL_NEGOTIATION=legacy` as ways to lose tasks. Unlike MCP skills, Enterprise needs no admin change.
- The 30-minute stdio idle timeout only covers a call until the server answers it with a task. After that, "a task in the background has no Claude Code time limit by default", and each answered `tasks/get` counts as activity. So a long wait needs no progress updates.
- A task that waited 65 minutes over stdio, with `pollIntervalMs` at 30000 and no progress notifications, still woke the idle session when it completed. Claude Code had sent 131 `tasks/get` checks by then and never stopped following it.
- A stdio server inherits the environment of the `claude` that started it, `TERM_PROGRAM`, `REX_SERVER`, `CLAUDE_PROJECT_DIR` and `CLAUDE_CODE_SESSION_ID` included. So the server finds the terminal integration and the repo the same way the CLI does.
- A stdio server stops when Claude Code exits, so a task can't outlive the session. According to the MCP docs, a resumed session asks the new server about the old task ID, gets an unknown-task error for five minutes and then tells Claude the outcome is unknown. So after a restart the orchestrator has to call `watch` again.
- A one-shot `claude -p` gets no tasks. A client that doesn't offer the extension gets the tool's plain result when the handler finishes, which for `watch` means a call that blocks until something happens.

### Start-up context

- The first request of an interactive session carries the user's whole setup, not just what the session's flags add. In one orchestrator's first request (49,921 tokens), Foreman's own prompt was 1.3K. The built-in tool definitions were 12.4K and the skill listing 11.5K. The names of claude.ai connector tools came to 6.8K, MCP server instructions to 4.5K and SessionStart hook output to about 5K.
- `--strict-mcp-config` drops every MCP server outside `--mcp-config`, plugin servers included. `--channels plugin:<name>` doesn't bring a plugin's server back.
- `--tools` limits the built-in tools, and an unknown or unavailable name is skipped without an error. MCP tools aren't affected.
- With `--strict-mcp-config`, Foreman's 35 MCP tools load in full (about 5.6K tokens) instead of being deferred behind tool search, and the session calls them without `ToolSearch`.
- `ENABLE_CLAUDEAI_MCP_SERVERS=false` makes things worse when plugin MCP servers remain. Their tools drop under the deferral threshold and load in full, and a probe's first request grew from 57K to 111K tokens.
- Skills can't be trimmed per session without turning plugins off. The listing is already the lazy part: one name and description line per skill, with the body loaded only on use.

### Denying foreman to the orchestrator

- The orchestrator runs with `--disallowedTools "Bash(foreman *)"` and no `Bash` rule allowed, so it can't run the `foreman` command and has to use the Foreman tools.
- A `--disallowedTools` rule wins over a matching `--allowedTools` rule. In a scratch `claude -p` session in default permission mode, `--allowedTools "Bash(echo *)"` ran `echo hello-spike`, and adding `--disallowedTools "Bash(echo *)"` to the same call blocked it.

### When the PreToolUse hook fails

Checked against Claude Code's hook docs at https://code.claude.com/docs/en/hooks on 2026-12-02, and with `bun run test:live` on 2.1.331 and 2.1.334. Its tests break a copy of the plugin and start a real session with it.

- By default a hook that fails doesn't stop the call. An exit code other than 0 or 2, a missing script and a timeout all let it through.
- `"onFailure": "block"` on the hook turns a missing script, an exit code other than 0 or 2, and a timeout into a refusal. It needs Claude Code 2.1.295, and Foreman needs 2.1.331. A crash, a missing `bin/foreman`, a missing `bun` and a check that never answered each blocked `touch made.txt` in a real session, with "failed; blocking because onFailure is "block"" or "timed out; blocking" as the call's result.
- `onFailure` doesn't cover everything. A hook that exited 0 after printing `{"hookSpecificOutput":` let the call run on 2.1.334, because output that isn't JSON counts as plain text. So Foreman prints `{}` for a call it allows, and the command in `hooks.json` exits 2 when the output isn't a whole `{...}`. A reply cut short, or a process that exits 0 in silence, blocks the call.
- Bad JSON on the hook's input, or a call with no command, path or working directory, makes Foreman throw, so it fails the same way. `events.test.ts` runs the command from `hooks.json` with each of these.
- `foreman hook` answers nothing for a working directory outside a git repo or a role it doesn't know. The hook blocks those calls in a Foreman session.
- The command in `hooks.json` checks `FOREMAN_ROLE` first and exits 0 without it, so a user's own session is never blocked by a broken Foreman.
- A `Bash` matcher also covers the shell commands Claude starts with the Monitor tool. The hook gets them as a Bash call.
- The hook isn't the only layer. It doesn't run at all with `disableAllHooks` in the user's or project's settings, or with the plugin disabled.
- PreToolUse doesn't fire for shell commands a skill injects as it loads (`` !`command` ``). Claude Code 2.1.332 added PreSkillShellCommand for those, but 2.1.331 warns about the unknown event at startup, so Foreman doesn't use it yet.
- `bun run test:live` starts a worker with the same command Foreman uses, so it's the check that the hook still fires in auto mode, in `claude -p` and with a wildcard `--allowedTools`. `FOREMAN_LIVE_CLAUDE=<path>` picks the Claude Code binary, and `FOREMAN_LIVE_MODEL` the model, haiku by default.

### Settings env

- An env block in Claude Code settings sets variables again after `env -u`, and an empty value in `--settings` env beats it (checked on 2.1.334).

### Blocking merges and pushes

- The PreToolUse hook gets a Bash call's command in `tool_input.command` as the model wrote it, before Claude Code wraps it in `zsh -c` and `eval`. One call can chain several commands, wrap them in `bash -c "..."`, or quote a command's name inside a commit message, so the hook reads it with the same quote-aware scan as the edit guard rather than matching text.
- Hooks fire only on a Claude session's own tool calls. `mergePr` in the watcher, `deliver` and the decisions PR run `gh` and `git` from Foreman's process, so the hook never sees them and they keep working.
- Workers and the reviewer are also refused `gh pr ready`, `gh api` calls that write, and any `foreman` command. `gh api` writes when its method isn't GET or HEAD, or when it has a field or a body and no method. A GraphQL call passes only when its query is written out in the command and has no mutation.
- The reviewer runs with `--tools Read,Grep,Glob`, so it has no Bash today. The reviewer loads Foreman's plugin, so the hook would check its Bash calls too if that changed. Before, only a marketplace install loaded it there, and a live test with Bash added showed `git push` going through. The plugin gives the reviewer no tools, and its SessionStart and Stop hooks say nothing to it.
- The scan can't see inside a script file the command runs, a git or gh alias, or a heredoc fed to a shell, like `bash <<EOF`. It doesn't see `curl` calls to GitHub either.
