# Findings

How Claude Code, Rex, git and gh behave, as checked against Claude Code 2.1.331 and Rex 0.1.0-preview.19 on macOS.

## Messaging socket

- `claude --messaging-socket-path <path>` sets where a session binds its inbox. Foreman picks the path at spawn time, so it never has to discover a worker's socket.
- The socket's directory must be a real directory with mode 700. `/tmp` is refused because it's a symlink.
- One line per message: `{"type":"user","message":{"role":"user","content":"..."}}`. No auth line is needed on macOS for a socket you own.
- A running session accepts a connection on its socket. A socket file can outlive its session, but a connection to it is refused. `foreman up` and `foreman remove` connect with `nc -U` and send nothing to tell whether the repo's orchestrator is running.
- An idle session starts a turn with the message. The receiver is told the message came from another session, along with a warning against permission laundering.

## Waking the orchestrator

- A background command that exits doesn't reliably wake an idle session. These sessions run with `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE` from user settings, where Bash runs inside a script.
- So the watcher posts its line to the orchestrator's socket as well as exiting. The socket wake was proven above.

## Rex

- `rex block call -b <block> process` returns `child: null` once the program has exited. With `--keep-open`, a closed worker stays readable and is still detected as exited.
- `rex block inspect BLOCK --json` works without `-s` and returns the block's session as a top-level `session_id`. `rex whoami --json` names no session outside a block, so it can't find one. Foreman uses the inspect call to find its session from `REX_BLOCK` when `REX_SESSION` is empty.
- `rex window new` uses the login shell's environment, not the caller's.
- Rex finds a block or window id only within the session given with `-s`, so every task records its session alongside its tab.
- Rex labels a pane "Exited" when the pane's own program ends and the pane was opened with `--keep-open`. A program started from a shell prompt never leaves that label, because the shell is still the pane's program, so an "Exited" orchestrator pane means `foreman up` or `claude` was the pane's own command.
- Rex's Program Resume brings Claude Code back through a shell, so quitting a resumed `claude` returns to the shell. Rex never saves a `claude` whose parent isn't a shell, such as the one `foreman up` runs under Bun.

## Folder trust

- A new worktree under `.foreman/worktrees/` shows Claude Code's trust dialog even when a folder above the repo is trusted. The repo root itself didn't prompt.

## Permissions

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

## Processes

- `lsof -d cwd -F pn` lists the working directory of every process in about 0.15 seconds, so the watcher runs it once a pass for all the worktrees.
- A worker's claude process runs each Bash command as `/bin/zsh -c source <snapshot> && eval '<command>'`, so the command the worker typed is that shell's child. The claude process also starts `caffeinate` and LSP servers such as `sourcekit-lsp` in the worktree, and they sit at 0% CPU.
- macOS `ps -o time` prints CPU time as minutes and seconds, with the minutes running past 60, like `296:01.75`. The watcher compares this between passes, because `%cpu` is a decaying average that stays up after a build stops.
- `ps -o time` leaves out children that have exited. The man page says `-S` adds them to the parent, but on macOS 27.2 it adds nothing: a shell that had waited on a child using 2 seconds of CPU still showed `0:00.01` with and without `-S`. So a serial make whose compiler runs are short looks idle by CPU time, and the watcher counts a new process in the worktree as a sign of work instead.
- Claude Code restarts `caffeinate -i -t 300` under the worker every 5 minutes, so new processes whose parent is the worker's claude process don't count as work.
- On macOS a process whose parent exits moves to launchd, pid 1. Rex tabs run under `rex server`, so a worker's claude process always has a live parent.
- A hung `timeout 900 swift test -j 3` showed as `timeout`, `swift-test` and `swiftpm-testing-helper`, all at 0% CPU.
- Outside Rex, `bun` running the orchestrator's full command with inherited stdio and SIGINT ignored exits as soon as claude does, under zsh and fish, also after a resumed conversation prints "Resume this session with". No process is left behind and the shell gets the terminal back blocking, canonical and echoing. Nothing `foreman up` imports keeps Bun's event loop open.
- `await Bun.spawn(...).exited` gives 128 plus the signal number for a child killed by a signal, such as 130 for SIGINT.
- Bun can't replace itself with another program, so `foreman up` writes claude's command to a file and `bin/foreman` runs it with `exec` once Bun exits. `exec` keeps the process id, so claude is then the user's shell's own child, with the id the shell started `foreman up` under, and `env` in the command replaces itself the same way.

## Base branch

- The user's local `main` lags behind merged PRs. Spawns, reviews, delivery and teardown all compare against `origin/<base>` when it exists, or a stale checkout puts other tasks' merged work into a review's diff.

## macOS screenshots

- Launching the app's executable directly never makes its window key, so it doesn't steal focus. Accent-coloured controls render grey in these captures.

## Reviewer

- `claude -p --agent <name> --json-schema …` returns prose with `structured_output` empty. Without `--agent`, the schema is honoured. So the reviewer runs with `--append-system-prompt-file prompts/reviewer.md --tools Read,Grep,Glob`.

## Usage limit

Checked against Claude Code 2.1.332 without spending usage: its docs, its changelog, its binary's strings and transcripts already on this machine. None of those transcripts had hit a usage limit, so the line Foreman matches is inferred from other API errors.

- The tab shows "You've hit your session limit · resets 3:45pm" or "You've hit your weekly limit · resets Mon 12:00am". The time is the machine's local time, with no date unless it's further out.
- `autoContinueAtUsageLimit` defaults to true. An interactive session then waits with "Continuing automatically at 3:45pm · Esc to cancel" and carries on by itself at the reset, up to three times in a row. It doesn't wait if Claude Code exits or relaunches during the wait.
- `claude -p` never waits. It exits with the limit message as its result, so a review that hits the limit fails unless Foreman reruns it.
- Every API error lands in the transcript as an assistant line with `"model":"<synthetic>"`, `"isApiErrorMessage":true`, an `error` type such as `authentication_failed` or `rate_limit`, and the message as its text. There's no reset time field, so Foreman reads it from the text. Versions before 2.1 wrote `Claude AI usage limit reached|<epoch seconds>` instead.
- `error: "rate_limit"` covers ordinary throttling too ("API Error: Rate limit reached"), which Claude Code retries itself. Only text about the usage limit or "hit your limit" counts as the account's limit.
- The only machine-readable reset time is the status line's input: `rate_limits.five_hour.resets_at` and `rate_limits.seven_day.resets_at`, in epoch seconds, for Pro, Max and Ultra accounts only. Using it would mean replacing the user's status line in every worker, so Foreman doesn't.
- The StopFailure hook gets `error: "rate_limit"` with no reset time.
- When the text has no time Foreman can read, it tries again an hour later. A worker resumed too early hits the limit again at no cost and is paused with the new time.

## Telegram

Checked against the Telegram plugin 0.0.7 and Claude Code 2.1.332.

- The plugin is an MCP server that also polls Telegram as a bot. It's published as `telegram@claude-plugins-official`, and Claude Code's plugin directory installs the same plugin as `telegram@anthropic-plugin-directory`. `~/.claude/plugins/installed_plugins.json` lists the ids installed.
- Any session with the plugin enabled starts the server, `claude -p` included, not just sessions started with `--channels`. Telegram allows one poller per bot token, so on start the server sends SIGTERM to the pid in `~/.claude/channels/telegram/bot.pid` and takes over. The newest session always owns the bot, and the one before loses it with no warning.
- `--settings '{"enabledPlugins":{"telegram@<marketplace>":false}}'` keeps the plugin out of one session even when the user enabled it for every session. A `claude -p` run with it had no Telegram tools and left `bot.pid` alone. The same run without it listed the tools and replaced the poller.
- `--channels plugin:<name>@<marketplace>` is a hidden flag. It takes several values, so a prompt after it is read as another channel and fails with "--channels entries must be tagged". Put it before another flag, or end it with `--`.
- Without `--channels`, the `reply`, `react` and `edit_message` tools still work, so pings go out. Messages from Telegram only reach a session started with `--channels`, as `<channel source="telegram" chat_id="..." message_id="..." user="..." ts="...">`.
- Plugin channels must be on Claude Code's approved allowlist, and a Team or Enterprise organisation can turn channels off. A `claude -p` run with `--channels` logged nothing about channels, so check messages from Telegram in an interactive session.
- `reply` needs a `chat_id`. For a direct message it's the user's numeric id, which pairing adds to `allowFrom` in `~/.claude/channels/telegram/access.json`. The token lives in `~/.claude/channels/telegram/.env` as `TELEGRAM_BOT_TOKEN`, and `TELEGRAM_STATE_DIR` moves that whole folder.

## Permission blocks

Checked against Claude Code 2.1.332: its binary's strings, transcripts already on this machine, and a `claude -p` run with hooks that logged their input. A second run to see the PermissionDenied hook fire was itself refused by the auto mode of the session running it, so that hook's input comes from the binary's schema.

- The PermissionRequest hook fires when a permission prompt shows. Its input has `session_id`, `transcript_path`, `cwd`, `permission_mode`, `tool_name`, `tool_input` and `permission_suggestions`, but no `tool_use_id`. A hook that prints nothing leaves the prompt as it is.
- `claude -p` fires PermissionRequest too, then refuses the call at once without asking. So a PermissionRequest from the reviewer is never a prompt it waits at.
- `claude -p --output-format json` lists each call it refused in `permission_denials`, with `tool_name`, `tool_use_id` and `tool_input`.
- For a Bash command, `permission_suggestions` holds an `addRules` entry with the exact command, like `Bash(curl -sI https://example.com)`. That only allows the same call again, so Foreman suggests the command's leading words with a wildcard instead, like `Bash(curl *)`.
- The PermissionDenied hook fires after auto mode refuses a call, with `tool_name`, `tool_input`, `tool_use_id` and `reason`. Returning `{"hookSpecificOutput":{"hookEventName":"PermissionDenied","retry":true}}` tells the model it may try again. Foreman returns nothing.
- Auto mode's refusal lands in the transcript as the call's `tool_result`, with `is_error` and text starting "Permission for this action was denied by the Claude Code auto mode classifier. Reason: [Destructive or Unwanted Actions]". The text tells the model to carry on with other work, and the session does. Other refusals start "Permission for this action has been denied".
- The Notification hook also fires for a prompt, with `notification_type` `permission_prompt`, but it only carries a message and a title. PermissionRequest names the tool and its input, so Foreman uses that.
- A session at a prompt has already written the call's `tool_use` line and writes nothing more until the user answers. Yes runs the call. No writes a `tool_result` starting "The user doesn't want to proceed with this tool use". Either way the call gets its `tool_result`, which is how Foreman knows the prompt was answered.

## Homebrew

Checked against Homebrew 7.0.16 and Claude Code 2.1.332, by installing a rendered formula from a local tap, then upgrading it to a second version and running `brew cleanup`.

- `bin.install_symlink libexec/"bin/foreman"` links `/opt/homebrew/bin/foreman` to the versioned folder, so `realpath` in `bin/foreman` lands in `/opt/homebrew/Cellar/foreman/<version>/libexec`. `brew cleanup` deletes that folder after an upgrade.
- `/opt/homebrew/opt/foreman` is a link Homebrew moves to the new version on upgrade. `pluginRoot` swaps a Cellar path for it, so `--plugin-dir` and the commands Foreman opens in tabs point at the link.
- Claude Code keeps a symlinked `--plugin-dir` as given. A `claude -p --debug-file` run with `--plugin-dir /opt/homebrew/opt/foreman/libexec` ran its hooks as `"/opt/homebrew/opt/foreman/libexec/bin/foreman" hook session-start`, not the Cellar path.
- After an upgrade, a running session's hooks run the new version's code, while its agents, skills and prompts stay as they were when it started.
- A formula can depend on another tap's formula, like `oven-sh/bun/bun`. It can't depend on a cask, so Claude Code is left to `foreman doctor` and the caveats.
- `brew audit --strict` and `brew test` pass on the formula. `libexec.install` skips dotfiles unless named, so `.claude-plugin` is listed by name.
- homebrew/core has its own `foreman` formula, the Procfile manager. So the install needs the full name, `brew install olimorris/tap/foreman`, or Homebrew installs the other tool. Once ours is installed, `brew upgrade foreman` and `brew uninstall foreman` find it. `Formulary.resolve` loads a short name from the installed keg, which records the tap it came from. The two can't be installed side by side, since both use `/opt/homebrew/Cellar/foreman` and `bin/foreman`.
- `brew audit` only checks for a clash with a core formula's name when the formula is in homebrew/core, so the tap's formula passes.
- The repo `olimorris/homebrew-tap` is what `brew tap olimorris/tap` clones, since Homebrew adds the `homebrew-` prefix itself.
- Release-please tags this repo `v0.2.0`, because `include-component-in-tag` is false and the `v` is on by default. The formula's url uses `v@VERSION@`, and the release job downloads `archive/refs/tags/$TAG.tar.gz` to hash it, so both name the same archive.
- The release job never names a branch. `git clone` checks out the tap's default branch, `main`, with `origin/main` as its upstream, so a plain `git push` lands there.
- The tap needs a first commit before the job runs. `git ls-remote --symref` on the empty GitHub repo returned no HEAD, so a clone of it falls back to the runner's own default branch name, and the job's push could create a branch other than `main`.
- The release job's clone, render and push ran against a local copy of the tap. The first run committed `Formula/foreman.rb` and the second found nothing new to commit, so rerunning the job is safe.
- The job pushes with the `HOMEBREW_TAP_TOKEN` secret, a fine-grained token limited to the tap with Contents read and write. Without the secret the job warns and passes. When the token expires, `git clone` fails with an authentication error instead, so the job goes red.

## The user's skills in worktree sessions

Checked against Claude Code 2.1.332 on a Claude Enterprise login, with a session started like a worker: from a worktree, in auto mode.

- Claude Code loads skills from an MCP server that declares the `io.modelcontextprotocol/skills` extension. A stdio server passed with `--mcp-config` connected over protocol 2026-07-28 through `server/discover`, but its skills never reached the session. The debug log said: "On the Team and Enterprise plans, this app uses the skills of an MCP server that it connects to directly only if managed settings turn them on. Only an administrator can change that." The setting is `disableDirectMcpSkills: false` in managed settings.
- MCP skills also don't load in `claude -p`, and need a Fable, Opus 4.8, Sonnet 5 or Haiku 5.5 model or later and a direct connection to Anthropic, according to the MCP docs.
- A second `--plugin-dir` works on any plan. Foreman's is a folder with `.claude-plugin/plugin.json` and a `skills` symlink to `.foreman/skills`. Claude Code follows the link and names each skill `<plugin>:<folder>`, such as `user-skills:adr`, even when the frontmatter's `name` differs.
- The plugin's `skills` folder also works as a real folder holding one link per skill. With `claude -p --plugin-dir` on 2.1.332, links to skill folders in two different places all loaded as `user-skills:<folder>`. Where a global skill and a repo skill shared a name, the link pointed at the repo's copy and the session showed the repo's description.
- Loading a plugin skill with the Skill tool in auto mode asked nothing, so no `Skill(...)` allow rule is needed.
- An inline plugin passes a security check when it loads. The debug log showed "judged by cc-plugin-sec-default: admitted".
- The session's skill watcher listed only the user and project skill folders, so expect a skill added mid-run to reach only sessions started after it.

## MCP tasks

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

## Start-up context

- The first request of an interactive session carries the user's whole setup, not just what the session's flags add. In one orchestrator's first request (49,921 tokens), Foreman's own prompt was 1.3K. The built-in tool definitions were 12.4K and the skill listing 11.5K. The names of claude.ai connector tools came to 6.8K, MCP server instructions to 4.5K and SessionStart hook output to about 5K.
- `--strict-mcp-config` drops every MCP server outside `--mcp-config`, plugin servers included. `--channels plugin:<name>` doesn't bring a plugin's server back.
- `--tools` limits the built-in tools, and an unknown or unavailable name is skipped without an error. MCP tools aren't affected.
- With `--strict-mcp-config`, Foreman's 35 MCP tools load in full (about 5.6K tokens) instead of being deferred behind tool search, and the session calls them without `ToolSearch`.
- `ENABLE_CLAUDEAI_MCP_SERVERS=false` makes things worse when plugin MCP servers remain. Their tools drop under the deferral threshold and load in full, and a probe's first request grew from 57K to 111K tokens.
- Skills can't be trimmed per session without turning plugins off. The listing is already the lazy part: one name and description line per skill, with the body loaded only on use.

## Denying foreman to the orchestrator

- The orchestrator runs with `--disallowedTools "Bash(foreman *)"` and no `Bash` rule allowed, so it can't run the `foreman` command and has to use the Foreman tools.
- A `--disallowedTools` rule wins over a matching `--allowedTools` rule. In a scratch `claude -p` session in default permission mode, `--allowedTools "Bash(echo *)"` ran `echo hello-spike`, and adding `--disallowedTools "Bash(echo *)"` to the same call blocked it.

## Blocking merges and pushes

- The PreToolUse hook gets a Bash call's command in `tool_input.command` as the model wrote it, before Claude Code wraps it in `zsh -c` and `eval`. One call can chain several commands, wrap them in `bash -c "..."`, or quote a command's name inside a commit message, so the hook reads it with the same quote-aware scan as the edit guard rather than matching text.
- Hooks fire only on a Claude session's own tool calls. `mergePr` in the watcher, `deliver` and the decisions PR run `gh` and `git` from Foreman's process, so the hook never sees them and they keep working.
- The reviewer runs with `--tools Read,Grep,Glob`, so it has no Bash today. The hook still checks a reviewer's Bash calls in case that changes.
- The scan can't see inside a script file the command runs, a git alias that pushes, or a heredoc fed to a shell, like `bash <<EOF`.
