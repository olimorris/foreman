# AGENTS.md

Foreman is a Claude Code plugin: one orchestrator session runs worker sessions in git worktrees and Rex tabs. TypeScript on Bun with no build step, since `bin/foreman` runs `src/cli.ts`.

## Where to work

- Make changes in a git worktree outside this folder. Live Foreman runs load the plugin from this checkout with `--plugin-dir`, so an edit here changes running orchestrators and workers at once, and Claude Code refuses auto-mode edits inside a loaded plugin folder.
- Try Foreman against scratch repos outside this folder too, with `bun src/cli.ts` from your worktree. `foreman` on PATH runs the clone at `~/.local/share/foreman`, not this checkout.
- Run `git config core.hooksPath scripts/git-hooks` once in this checkout, and every `git pull` here that brings in new commits fast-forwards `~/.local/share/foreman` to `origin/main` too. It prints one line when it can't. A pull that says "Already up to date" runs no hooks, so it leaves the clone alone.
- Git worktrees share one stash list, so stash in one worktree at a time.

## Checks

- `bun run test` and `bun run typecheck` are the gate. `bun run test` runs the test files in parallel, about four times faster than a bare `bun test`, which runs them one at a time. GitHub Actions fails every job on a billing error for now, so CI tells you nothing.
- Tests drive pure functions with `tempRepo()` and `fakeTerminal()` from `test/helpers.ts`, never real tabs or `claude` sessions. Code the watcher calls takes its outside world as probes, like `scan` in `src/watch.ts`.

## Skills

- Foreman doesn't ship these skills. If you have them installed, reach for each one at the moment below, including when you work without the user.
- `hook-development` ([anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official)): before you add or change a hook in `src/agents/claude/hooks.json`, or the code in `src/hooks.ts` that answers it.
- `plugin-structure` (anthropics/claude-plugins-official): before you change `.claude-plugin/plugin.json`, add a plugin component, or change how a path resolves from `${CLAUDE_PLUGIN_ROOT}`.
- `cli-for-agents` ([cursor/plugins](https://github.com/cursor/plugins)): before you add or change a `foreman` command, a flag, `--help` text or an error message. The orchestrator and workers run these commands, so each one has to work without a prompt and fail with a next step.
- `typescript-magician` ([mcollina/skills](https://github.com/mcollina/skills)): when a type gets hard, such as a generic, an `any` to remove, a type guard or a compiler error you can't read.
- `mcp-builder` ([anthropics/skills](https://github.com/anthropics/skills)): before you add or change a tool in `src/tools/` or how `src/mcp.ts` serves it.
- `codebase-design` ([mattpocock/skills](https://github.com/mattpocock/skills)): before you create a new folder under `src/`, so it gets a small interface that hides a lot.
- `improve-codebase-architecture` (mattpocock/skills): at the moments in "Keep src from sprawling".

## Keep src from sprawling

- Most of Foreman sits in one flat `src/` folder of about 60 files. That makes it hard to see where code belongs, so don't make it worse.
- New code goes in a folder that names its job, like `src/agents/`, `src/terminals/` and `src/tools/`. Don't add a new file at the top of `src/`.
- If no folder fits, create one in the same PR and say why in the description.
- Split a file by job, not by size. A long file that does one job is fine, and a dozen tiny files with one function each is worse than one.
- Moving existing files is its own PR. Don't move files in a PR that does something else.
- Run `improve-codebase-architecture` when a change would create a new folder under `src/`, or when a file you're changing already does more than one job.
- It reports and proposes. Put what it finds in your summary and leave the changes for their own PR.

## Rules

- Every new line in a task's `events.jsonl` wakes the orchestrator. Log Foreman's own steps with `logRun` instead.
- Record what you learn about how Rex, git or gh behave in `docs/findings.md`, and about Claude Code in `src/agents/claude/README.md`.
- A change to what the orchestrator, a worker or the reviewer should do updates `prompts/`, `skills/` or a coding agent's own prompts in `src/agents/<name>/prompts/` in the same PR.
- The README briefs a user on Foreman at a high level. Think hard about whether a change needs it at all, and change it only for a new feature with a usage impact that users would be excited about. How Foreman works under the hood stays out of it unless the user asks for it. Help a user needs goes in `docs/agents.md`.
- `docs/agents.md` is what other people's coding agents read to explain and set up Foreman. Any change to a command, a setting, a requirement or what the user sees updates it in the same PR.
- Docs, CLI output and prompts use Foreman's words from `GLOSSARY.md`, such as orchestrator, worker, reviewer, task, brief and decision. Write plain sentences, one idea each, with a plain dash where you'd reach for an em dash.
- Commits and PRs follow `.agents/skills/pull-request`.
- Releases come from the PR that release-please opens on `main`. Never edit the version in `.claude-plugin/plugin.json` or `.release-please-manifest.json` by hand.
