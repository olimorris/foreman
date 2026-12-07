# Foreman

You're helping someone use Foreman. This file tells you how it works, how to set it up and how to change its settings. Use Foreman's words with them: orchestrator, worker, reviewer, task, brief, decision.

## What it is

Foreman is a Claude Code plugin. One Claude session, the orchestrator, runs a small crew of worker Claude sessions on one git repo. The orchestrator never writes code. It plans, writes a brief for each task and hands it to a worker. Each worker builds one task in its own git worktree, on a branch named `foreman/<task>`, in its own tab. A reviewer checks each finished task against the user's intent. Approved work becomes a PR, and the user merges every PR themselves, unless they raise `autonomy.merging.maxRisk`.

Tasks are named T1, T2 and so on, and the numbers keep counting across plans in the same repo. Workers are numbered W1, W2 and so on, and a finished task hands its number to the next one. Decisions are named D1, D2 and so on, and questions Q1, Q2 and so on.

## Requirements

- macOS, inside a terminal app Foreman can drive. Rex (https://www.superlogical.com) is the default. Foreman detects the terminal it's in, so `FOREMAN_TERMINAL=<name>` is only needed to override that and pick another. `foreman doctor` lists the ones available, and each terminal's setup is in its folder under `src/terminals/`.
- Claude Code 2.1.331 or later: `brew install --cask claude-code`. Claude Code is the coding agent Foreman runs every session in, and its setup is in `src/agents/claude/`.
- git, and gh signed in with `gh auth login`. Homebrew installs Bun, jq, fswatch and gh along with Foreman.
- Web screenshots need Playwright's Chromium: `bunx playwright install chromium`.
- macOS app screenshots need Xcode, and Screen Recording permission for the terminal in System Settings > Privacy & Security > Screen & System Audio Recording.

Install:

```sh
brew install olimorris/tap/foreman
foreman doctor
```

`foreman up` loads the plugin from the same Homebrew install, so the command and the plugin are always the same version. Foreman isn't in a Claude Code plugin marketplace, so there's nothing to install with `/plugin`.

Uninstall: `brew uninstall foreman` removes the command and the plugin, but not what Foreman made in each repo it ran in. Before uninstalling, run `foreman remove` in each of those repos. It closes any worker tabs still open, then removes every task's worktree, the `.foreman/` folder, the local `foreman/*` branches and the `.foreman/` line in `.git/info/exclude`. It refuses while the orchestrator is running for the repo. It also refuses while a task has unmerged commits or uncommitted files, and names those tasks. `foreman remove --discard` removes them anyway and loses that work. Branches Foreman pushed and its PRs stay on GitHub, so close or delete those there.

`foreman doctor` checks every requirement and prints each check on its own line, grouped under Terminal and coding agent, Tools, GitHub, This repo's config and Screenshots. A passing check gets a green ✓, a failing one a red ✗, and a missing one that only some features need, such as Screen Recording or Playwright for screenshots, a yellow `!`. The fix for a failing check sits indented under it, so the user can copy it straight off. The last line says Foreman is ready, or how many issues there are to fix. It exits non-zero only when a required check fails. Colour drops when the output isn't a terminal or `NO_COLOR` is set. Run it first whenever something doesn't start.

```
Tools
  ✓ bun               found
  ✗ fswatch           not found on your PATH
                      brew install fswatch

Screenshots
  ✓ screen recording  allowed, for macOS app screenshots
  ! playwright        Chromium not installed. Only web screenshots need it
                      bunx playwright install chromium

1 issue to fix before Foreman can run. 1 optional check isn't met, so some features won't work.
```

## How a run goes

1. The user opens their terminal in their repo and runs `foreman up`. The orchestrator starts in that pane, with the status pane beside it, or in its own tab in Orca. Worker tabs open in the same terminal session. Outside a terminal Foreman supports, it opens a new session named `foreman-<repo>` instead. If the user has run it in this repo before, the orchestrator carries on its last conversation.
2. The user gives the orchestrator a backlog and a deadline in plain words, or points it at a file.
3. The orchestrator asks about anything unclear, then writes one plan: the tasks, what runs first, which model each task runs on and what it would leave out of scope. If each backlog item became one task, nothing is out of scope and no decision is open, it starts straight away and shows the plan. Otherwise it waits for the user to approve it.
4. Workers start, up to `workers.max` at once. A task waits for the tasks it depends on, and for any running task that owns the same files.
5. When a worker finishes, the reviewer checks it and sends feedback until it's right. Then Foreman pushes the branch and opens the PR as a draft. Foreman marks it ready for review once the reviewer approved it and the merge gate passes, whatever `autonomy.merging.maxRisk` says. So on GitHub a draft means Foreman hasn't cleared the PR yet, and a ready PR has passed the merge policy and waits for the user or for Foreman to merge it.
6. A task that depends on one other task starts on top of that task's branch once its PR is approved and open, even when they share files, unless `workers.stack` is `false`. That task may itself be built on another one, so PRs can form a chain. Each PR says which PR to merge first, and when one merges, Foreman moves the PR above it to the next branch down.
7. When a PR merges, Foreman removes that task's worktree and tab, asks the other workers to rebase and starts the tasks that were waiting on it.
8. At the end, Foreman writes `.foreman/summary.md`: the PRs in review order, how to test each, the assumptions to check, the calls Foreman made on its own, the files outside each task's owned paths and what the plan left out of scope.

The user talks to the orchestrator in its tab for anything about the plan or a task. Changing settings, checking on the run and fixing setup are things you can help with from outside.

## Why a task is waiting

`foreman status` gives each waiting task's reason. A planned task starts once all of these are true:

- A worker slot is free. At most `workers.max` workers run at once.
- No running task owns files that overlap its own. Each task owns the smallest set of paths it changes, so two tasks that touch the same files run one after the other.
- The tasks it depends on have merged. A task with exactly one unmerged dependency is the exception: it starts on top of that dependency's branch once its PR is approved and open, unless `workers.stack` is `false`. That dependency can itself be built on another task, and the files they share don't make it wait. With two or more unmerged dependencies, it waits for them to merge.

Contract tasks go first. They're small tasks that set up a type, API or schema that other tasks share.

When a worker needs a file outside its owned paths, the orchestrator gives it that file with the `own` tool. The worker can edit it straight away, along with every path it already owned. `own` refuses a file another unfinished task owns and names that task, so two tasks still never edit the same files.

Owned paths read like shell globs. `*` and `?` match within one file name, so `Tests/*Dissolve*` covers `Tests/BRollDissolveTests.swift` but nothing in a folder below it. `**` matches across folders, and a path ending in `/` covers everything under that folder. Two tasks clash only when a real file name could match both paths, so `Tests/*InHold*` and `Tests/RemovePauseTests.swift` can belong to different tasks. A plan's `Owns` line can separate paths with commas, spaces or both.

A task built on another task's branch can take that task's files once that task has reported done or has an open PR, since its branch already carries their changes.

Two running tasks can each need a file the other owns. When `own` refuses both, its result and `foreman status` name the wait, such as "T153 waits for T154, which waits for T153". The orchestrator then calls `own` with `from`, which moves the paths from one task to the other and tells both workers. A path moves only when the giving task lists it as it is. One it owns through a wider glob stays put, and `own` names that glob.

When `spawn`, `next` or `own` gives a task paths, Foreman checks them against the permission rules a worker will load, before the worker reaches them. In Claude Code that means the `Edit` rules (and bare `Write`, plus `Read` deny rules) under `permissions.ask` and `permissions.deny` in `~/.claude/settings.json`, and in the repo's `.claude/settings.json` and `.claude/settings.local.json`. A glob or a folder counts when a file in it matches. A path matching an ask rule means the worker will wait at a permission prompt every time it edits it, and no allow rule gets past that, so the tool's result names the path, the rule and the settings file, and the orchestrator asks the user straight away. A path matching a deny rule means the worker can never edit it, so the orchestrator gives that change to the user or drops it. Either way the task shows under "Needs you" in `foreman status` and the pane, for example "will ask for a permission", until it finishes or the orchestrator closes it with `unblock` once the user has dealt with it. Foreman only names the rule. It never changes or suggests changes to anyone's permission settings.

## Decisions

A decision is a rule that affects more than one task, like the shape of an API. Decisions are named D1, D2 and so on.

- Every brief points the worker at the repo's ADR folder and the decisions accepted so far.
- A worker that needs a new decision proposes it. The orchestrator accepts or rejects it. When it affects other tasks, the orchestrator decides it without asking and marks it as its own call. The task's PR lists it under Decisions, and the user can overrule it with a comment on the PR.
- Accepted decisions reach every running worker straight away. They reach the repo as ADRs in one batched decisions PR, titled like `docs: record ADR 206 on the scrub update rate` or `docs: record ADRs 206 to 209`. The user merges it, or Foreman does when `autonomy.merging.maxRisk` is `"low"` or above.
- A PR comment that states a rule, like "always store times in UTC", can become a decision too.
- To overrule a decision, the user tells the orchestrator, such as "overrule D4". It rejects the decision and tells the workers.
- To see the proposed and accepted decisions, the user asks the orchestrator.

## Review

- When a worker reports done, a separate reviewer session checks the change against the user's intent. For a change to the app's screens, it takes before and after screenshots.
- If the reviewer finds problems, the same worker gets the issues, fixes them and reports done again. After two rounds of changes, the orchestrator stops and asks the user whether to send a third round, take over the task or merge it as is. Each round's screenshots are in `.foreman/tasks/<task>/review/round-<n>/`.
- Approved work becomes a PR. Its description has the user's intent, what changed, the decisions it touched, before and after screenshots, the reviewer's verdict and risk, and an AI Usage section that says "AI made this PR." and gives the task's cost. It never says who merges. A PR built on another task's branch says which PR to merge first. When the user has a `pull-request` skill, the PR's title and opening follow it, as below.

## Steering and stopping

- For anything about the plan, such as adding, changing or removing a task, or stopping the run, the user tells the orchestrator in its tab. There's no single command that stops everything.
- To steer one worker, the user can open its tab, named like `W1 · T1: add tags to notes`, and type to it.
- To stop one worker, the user asks the orchestrator to pause it, which closes its tab. Its commits stay on its branch and uncommitted work stays in its worktree. `foreman resume <task>` reopens its session where it left off.
- If the user closes a worker's tab, the orchestrator notices and asks whether to resume the task or tear it down. It never discards unmerged work without the user's yes.

## The CLI and the MCP server

The `foreman` CLI is for people. The orchestrator and workers call tools on Foreman's MCP server instead.

- Foreman starts the server only in the sessions it starts. It never runs in the user's own sessions or the reviewer.
- A worker gets `report`, `propose`, `note` and `tidy`. It can't run `foreman` commands.
- The orchestrator gets the rest, like `plan`, `spawn`, `own`, `deliver` and `status`. It can't run `foreman` commands either, so when the user asks for the status pane back, it tells them to run `foreman pane`.
- `foreman status` and the `status` tool share one implementation, so they agree. The same goes for `timeline`, `summary`, `cost` and `budget`.

### MCP tasks

`watch`, `baseline` and `together` run as MCP tasks. Each returns at once, and the orchestrator waits without spending tokens. When the task completes, its line wakes the orchestrator.

- While it waits, the orchestrator's tab shows "MCP task still running".
- When it completes, the tab shows "MCP task ... completed", then the orchestrator's reply. The user no longer sees a message from another session.
- The watcher wakes the orchestrator only for lines that can need its judgment. When the base branch moves and no task merged, the watcher runs `sync` itself, which asks workers to rebase, and wakes the orchestrator only if sync marked a task merged or couldn't reach a worker. A worker's rebased report doesn't wake it when the task has no PR, doesn't build on another task's branch and the note mentions no conflict, failing test or work left undone.
- The orchestrator calls `watch` again after each line. A Stop hook stops it ending a turn with tasks in flight and no watch running.
- Tasks don't survive a restart. The orchestrator calls `watch` again after one. A baseline or together check that was running is lost.

## Updating Foreman

```sh
brew upgrade foreman
```

Sessions that are already running keep working after an upgrade. Their hooks run the new version, but they keep the agents, skills and prompts they started with, so update between runs rather than in the middle of one.

## Commands for the user

`foreman help` lists these, plus `foreman hook` and `foreman mcp`, which Claude Code runs. The orchestrator and workers call Foreman's MCP tools for everything else.

- `foreman doctor`: check every requirement and `.foreman/config.json`, with a mark for each check and the fix under each failing one.
- `foreman --version`: print the installed version.
- `foreman up`: start the orchestrator and status pane in the current repo. The orchestrator carries on its last conversation in that repo, or starts a new one if it has none. Takes `--model <name>` to pick the orchestrator's model for that run, `--new` to start a new conversation, and `--no-status-pane` to skip the status pane for that run.
- `foreman list`: one entry per repo Foreman has run in on this machine, with the repo's folder name and path, whether its orchestrator is running, how many workers are running, how many tasks are in flight and the plan's spend against its limit. `foreman up` records each repo in `~/.local/state/foreman/repos.json` (`$XDG_STATE_HOME/foreman/repos.json` when `XDG_STATE_HOME` is set), with the terminal it ran in. A repo whose folder or `.foreman/` folder is gone drops off the list and out of that file.
- `foreman status`: what each task is doing, what's waiting to start and the questions waiting on the user.
- `foreman pane`: reopen the status pane beside the current tab, or in its own tab in Orca.
- `foreman budget`: what each task has spent against its limit. `foreman cost` splits it into workers and reviews.
- `foreman budget <usd>`, `foreman budget <task> <usd>`, `foreman budget --plan <usd>`: set the limit for every task, one task, or the plan.
- `foreman budget reset`: start the plan's count again at $0 from now. The plan, its limit, every task's limit and every task's own spend stay as they are. `foreman budget`, the watcher's over-budget check and the spending room given to reviews and resumed workers all use the count since the reset. It's stored on the plan as `budgetResetAt`, so the next plan starts its own count. The orchestrator has no tool for it.
- `foreman workers <n>`: run up to n workers at once until the current plan finishes. The next plan goes back to `workers.max`. Lowering it stops no worker, and raising it starts nothing until the orchestrator starts the next tasks. `foreman workers` with no number prints the limit and where it comes from.
- `foreman resume <task>`: reopen a stopped worker's session, such as after raising its limit. Takes `--model <name>`.
- `foreman restart <task>`: close a worker and reopen its session. Takes `--model <name>`.
- `foreman down [<repo>]`: stop a repo's run. It stops the orchestrator's coding agent, closes every worker's tab and the status pane through the terminal the repo ran in, and names the tasks whose workers it closed. Every worktree, branch, task and its state stays, so `foreman up` in that repo carries on and the orchestrator can resume the workers. `<repo>` is the folder name `foreman list` shows, or a path. When two repos share a folder name it refuses and lists their paths. With no argument it acts on the current repo.
- `foreman halt [<repo>]`: stop a repo's run at once and turn merging off. It does what `foreman down` does, stops any review that's running, and writes `.foreman/halt.json`. From then on no worker, resume, restart or review starts, and the watcher merges nothing, even one still in the middle of a pass. A stopped review's round is marked stopped, so the orchestrator reviews the task again later. `.foreman/config.json` isn't touched. `foreman up` carries the run on and lets workers and reviews start again, but merging stays off and the user merges every PR until they run `foreman halt --off [<repo>]`. `foreman status` and the status pane say which of the two states the repo is in. No Foreman session can edit or delete `.foreman/halt.json`, and the orchestrator can't run the `foreman` CLI, so only the user lifts a halt. Halt is CLI only: Telegram messages reach the orchestrator, which halt stops, so there's no way to halt from Telegram. Run it again to halt again after a `foreman up`.
- `foreman summary`: write and show the run summary.
- `foreman timeline [<task>]`: what happened to each task and when, and which tasks waited on a quiet worker.
- `foreman interview`: choose the autonomy settings, the budget overage, where decisions are recorded, what a breaking change means and the never list by answering a few questions. It opens a coding agent session in the current tab with Foreman's interview skill. The session asks about merging, the merge policy, decisions, the overage and decision records as scenarios, names each setting's value in words, asks how the project defines a breaking change and what its public surface is, and ends with "What are a list of things Foreman should NEVER do?", showing the current never list so the user can add, reword or remove rules. Then it proposes the settings. That session can only read files, ask the user and propose: it has no tool that edits files, and Foreman refuses any edit it makes to `.foreman/config.json`. When the user quits it with `/exit`, the CLI shows the proposal in words and asks "Write these to .foreman/config.json?". On a yes it writes `autonomy.merging.maxRisk` and `autonomy.decisions` (keeping `autonomy.merging.withoutChecks`), the merge policy rules the user settled under `autonomy.merging` and `rules.protect`, `budget.overage`, `decisions.record` (with `decisions.adr` for an ADR folder), `rules.breaking` and `rules.never`, keeping every other setting. The never list it writes replaces the old one. On a no, or with no proposal, the file is unchanged. Only Claude Code can run the interview so far. The user can also set these keys by hand, described below. `foreman automerge` is gone, and running it says to set `autonomy.merging.maxRisk` instead.
- `foreman notes`, `foreman note "<fact>"`, `foreman note --remove <n>`: list, add or remove known problems every worker should know about, such as a test that deadlocks.
- `foreman remove`: take Foreman's worktrees, branches and files out of the current repo. Takes `--discard` to remove them even when a task has unmerged work.

The watcher, the baseline, the `together` check and tidying a task's leftover processes are the orchestrator's jobs. When the user wants one done, they ask the orchestrator.

## Settings

Settings live in `.foreman/config.json` in the user's repo. The file is plain JSON, so it can't hold comments. Every key is optional. Foreman writes some keys itself, so edit the file in place and keep the keys already there. Only the user edits it: Foreman refuses edits from its own sessions.

- `agent` (string, default `"claude"`): the coding agent every session in this repo runs in, named by its folder under `src/agents/`. `FOREMAN_AGENT=<name>` in the environment overrides it. Claude Code is the only one so far.
- `context` (string): the path to the repo's glossary of domain terms, which every brief points workers at. Foreman finds `CONTEXT.md` or `docs/CONTEXT.md` on its own.
- `statusPane` (boolean): set to `false` to stop `foreman up` opening the status pane. `foreman up --no-status-pane` does the same for one run. `foreman pane` still opens it. Without it, the pane opens.
- `models` (object): which model each kind of session runs on. Each takes an alias like `"sonnet"` or a full model id like `"claude-sonnet-5-5"`, and falls back to Claude Code's default model. `orchestrator` is the model `foreman up` starts the orchestrator on, and `foreman up --model <name>` overrides it for one run. `worker` is the model a task runs on when the plan doesn't name one. `reviewer` is the model the reviewer runs on.
- `workers` (object): `max` (number, default 3) is how many workers run at once, and `foreman workers <n>` overrides it until the current plan finishes. `stallMinutes` (number, default 20) is how long a worker can go without replying, while its commands use no CPU, before Foreman nudges it. `stack` (boolean, default true) set to `false` makes a task wait for its dependency to merge, instead of starting on top of its approved PR.
- `rules` (object): the user's rules for this repo.
  - `never` (array of strings): things Foreman must never do in this repo, one plain sentence each, like `"Merge a release PR. The user cuts every release."`. The orchestrator gets the list in its session-start context and follows it above any other instruction. Every new brief lists it, and the reviewer treats a change that breaks one as an issue. An empty or missing list adds nothing. Nothing blocks these actions in code, so the list relies on each session following it.
  - `always` (array of strings): things Foreman always does in this repo, one plain sentence each, like `"Fix a broken test, but get another worker to do it."`. They reach the orchestrator, every brief and the reviewer the same way as the never list. Where the two disagree, the never list wins.
  - `protect` (array of globs): files whose PRs Foreman always leaves to the user to merge, like `"migrations/**"`. Workers can still edit them. With any merge policy limit set under `autonomy.merging`, moving a file out of a protected path counts as touching it.
  - `breaking` (object): what a breaking change means in this repo. `means` is the user's definition in their own words, and `surface` is a short list of what other people rely on, such as `["CLI commands and flags", "config keys", "MCP tool names"]`. Without it, a change is breaking when a user's existing setup stops working or needs changing. The orchestrator's session-start context and every brief carry it, with the rule to take a backwards-compatible route whenever one exists, such as still reading an old setting and printing a line that points at the new one. With `autonomy.decisions` at `"breaking"`, the default, or above, the orchestrator asks the user before a breaking change. The reviewer marks each verdict breaking or not against it, the PR says so on its own line under Risk, and Foreman never merges a PR marked breaking, whatever `autonomy.merging.maxRisk` says, waking the orchestrator once with `breaking <task> #<pr>: <reason>`. `foreman interview` sets it.
- `autonomy` (object, default `{ "merging": { "maxRisk": "none" }, "decisions": "breaking" }`): how much Foreman does without asking the user. Not the same as the top-level `decisions` group, which says where decisions are written down. A bad value shows in red in `foreman status` and the status pane, as an error naming the setting. `merging.maxRisk` is the riskiest PR Foreman merges by itself: `"none"` means the user merges every PR, and `"low"`, `"medium"` and `"high"` let Foreman merge an approved task PR at or below that risk once the merge gate allows it. The gate holds a PR when the base branch has no required checks on GitHub, unless `merging.withoutChecks` is true, a required check hasn't run on the PR, any check is pending or failed, the baseline already fails in a file the PR changes, or Foreman can't read any of those. It also holds a task's PR when the PR changes a file outside the task's owned paths, including any added with `own`, or when Foreman can't list the changed files. With `merging.holdCalls` true, it also holds a task's PR when Foreman recorded a call on the task, or the task's worker proposed a decision, whoever settled it, or when Foreman can't read those records. Foreman's call is a worker's question it answered itself, or a proposal it accepted or rejected without the user's answer. Without `holdCalls`, those calls are listed in the PR and don't hold it. These holds have no setting, and the user clears one by merging the PR themselves. With `decisions` at `"none"`, Foreman makes more calls itself, so more PRs wait. The PR lists the calls and proposals under Decisions, and the files under Outside the brief. The summary lists them too. Required checks come from the repo's rulesets and branch protection, and a check that runs without being required doesn't count as one. The baseline is the last one for the PR's base branch, and a run with no baseline holds every PR. When Foreman can't tell which files the baseline's failing tests are in, it holds every PR. It finds a file by the test's name in the base branch's code, so a test named at run time can't be found, and neither can a failure that isn't a named test, such as a file that didn't load. A held PR stays open, shows under "Needs you" in `foreman status` and the status pane, and has its reasons in the summary. The decisions PR is listed there too when the gate holds it. With `maxRisk` above `"none"`, `foreman up` and `foreman status` print a line when the base branch has no required checks and `merging.withoutChecks` isn't true, since Foreman then merges nothing. To let it merge, the user requires a status check on the base branch on GitHub, or sets `merging.withoutChecks` to true. A PR rated riskier than `maxRisk` allows, a PR that touches a `rules.protect` path or a PR the reviewer marked breaking stays with the user, and `foreman status` lists it under "Ready to merge" with the reason. The never list holds whatever `maxRisk` says. Foreman merges task PRs from `foreman/<task>` branches and its own decisions PR, so release PRs and the user's own PRs are never touched. The decisions PR merges at `maxRisk` `"low"` or above, with no reviewer verdict, once every changed file is in the decisions folder, its README or its superseded folder, it targets the base branch, `rules.protect` doesn't cover a changed file and the merge gate allows it. When any of that fails, the PR waits for the user and the orchestrator says why in one line. A failing check never merges, and Foreman sends the worker to fix it unless the same check fails on the base branch too. Foreman looks at every open task PR each time it polls GitHub and merges it as soon as it's ready, whether that came from a new commit, a rerun check, a review or a branch rule a person satisfied, so a PR never needs a fresh commit to be tried again. After GitHub refuses a merge, Foreman waits five minutes before trying that PR again, or tries straight away once deliver pushes it again, and the orchestrator hears about each failure once. A PR built on another task's branch waits until that task merges. Merges use squash when the repo allows it, then a merge commit, then rebase. `decisions` is which calls the orchestrator asks the user about. `"none"` means it never asks and lists its calls in the PR. `"breaking"` means it asks only when a call would make a breaking change or touch a protected path. `"visible"` means it also asks about reversing an accepted decision and anything that changes what a person sees or uses, such as CLI output, config, UI or an API. `"all"` means it asks about every call. When it asks, the task carries on with whatever the question doesn't block. Only the user changes these settings and the budget: Foreman refuses any edit to `.foreman/config.json` from the orchestrator, a worker or the reviewer, by edit tool or shell, and the orchestrator has no tool that sets them. A PR missing a required check waits while GitHub shows checks on their way for its latest commit, or for five minutes when Foreman can't ask GitHub, before the user hears that it's held. The merge policy is the rest of `merging`, all of it optional. `merging.maxLines` (number) and `merging.maxFiles` (number) are the most lines, added and removed, and files a PR may change. A file git can't count lines in, such as an image, holds the PR when `maxLines` is set. `merging.maxRounds` (number) is the most review rounds the PR may have taken, counting the one that approved it and any that failed. `merging.requireTests` (boolean) holds a PR that changes a source file without adding or changing a test file. Docs, images, dotfiles and data files such as JSON, YAML and lock files aren't source, and everything else is. A test file sits in a folder like `test/`, `spec/` or `AppTests/`, or has a name like `a.test.ts`, `test_a.py` or `LoginTests.swift`. `merging.categories` (array of strings) lets Foreman merge only tasks whose category is listed, and an empty list lets it merge none. The orchestrator gives each task a category in its plan with `- Category: docs`, it shows in the task's brief, and a task without one is held. A task that started before it had a category is held too, so the user merges that PR. With any of these set, the merge gate also checks `maxRisk`, `rules.protect` and breaking changes, so a held PR is listed under "Needs you" with every rule it broke, such as `held: it changes 512 lines (maxLines is 400)`. The orchestrator hears them all in one `held` line. When Foreman can't list the PR's changes, it holds the PR. A bad value makes Foreman merge nothing until the user fixes it, and `foreman up`, `foreman status` and the status pane name it. With `maxRisk` above `"none"`, `foreman up` and `foreman status` print the policy in force on a line starting `Merge policy:`. With none of these set, Foreman merges by `maxRisk`, the merge gate and `rules.protect` alone. The decisions PR has no task, so only its own checks and `rules.protect` hold it. `merging.perRun` (number, default 3) is the most PRs Foreman merges in a run, and `merging.cooldownMinutes` (number, default 0) is how long it waits after one merge before the next, so stacked tasks don't land back to back and the base branch's CI can run between them. A run is everything since the plan's `startedAt`, or all of Foreman's merges when there's no plan. Foreman counts its own merges from a record in `.foreman/merges.jsonl`, so a restart keeps the count, and a PR the user merges never counts. Neither setting is part of the merge limits above, so they apply at any `maxRisk` above `"none"`. A PR past the quota is held with `quota reached`, shows under "Needs you", is listed in the summary under "Held by the merge quota", and the orchestrator hears about it in one `held` line. The user merges it, or raises `perRun` so Foreman does. A PR inside the cooldown is held with `cooldown`, waits without telling the orchestrator and merges once the time is up. When Foreman can't read the record, it holds the PR. The decisions PR is neither counted nor delayed. A bad value for either makes Foreman merge nothing until the user fixes it. Every task PR opens as a draft and stays one until the watcher sees it pass. At `maxRisk` `"none"` the risk rule doesn't apply, every other rule does, and Foreman marks the PR ready for the user to merge. Above `"none"`, a PR riskier than `maxRisk` stays in draft too. The quota, the cooldown and `foreman halt` only say when Foreman merges, so they don't keep a PR in draft. A held PR stays in draft, and Foreman comments on it with every reason it's held, once per new reason. A ready PR that gets a new commit goes back to draft until the gate passes again, and deliver puts it back before it pushes. A repo with no required checks on its base branch keeps every task PR in draft, unless `merging.withoutChecks` is true, since the gate never passes there otherwise. To take a draft over, the user marks it ready for review and merges it. Foreman leaves a PR the user moved in or out of draft as they set it until a new commit lands, and never merges a PR the user put back to draft. GitHub doesn't allow drafts in private repos on some plans. There the PR opens ready for review, and deliver's note says Foreman can't hold it in draft. `merging.withoutChecks` (boolean, default false) set to true lets Foreman merge an approved PR within `maxRisk` when the base branch has no required checks, such as in a repo with no CI. A check that runs and fails still holds the PR, and so does every other rule here. `merging.holdCalls` (boolean, default false) set to true holds a task's PR when Foreman made a call on the task or its worker proposed a decision, so a person reads those before it merges.
- `budget` (object, default `{ "perTask": 5, "plan": 50 }`): spend limits in US dollars. `perTask` covers each task's worker and its reviews. `plan` covers the current plan's tasks, any task spawned while it runs, and the orchestrator since the plan was first approved. Tasks from earlier plans don't count. With no plan stored, it covers every task. `tasks` maps a task to its own limit, like `{ "T3": 15 }`. Keys you leave out keep their defaults. `overage` lets each task and the plan run past their limits before the watcher stops them, as a percentage like `"25%"` or dollars like `"$5"`. With `"25%"`, a task with a $20 limit stops at $25, and a $100 plan stops every worker at $125. With `"$5"`, that plan stops at $105. With no overage, a task and the plan stop at their limits. `foreman status` and the status pane show the overage next to the plan's limit, such as "$19.52 of $100.00 (25% overage)". `foreman budget` writes this key for you. `prices` maps a model Foreman doesn't know to its dollars per million tokens, so it can work out its cost: `{ "my-model": { "input": 3, "output": 15, "cacheRead": 0.3 } }`. Foreman already knows claude-fable-5-2, claude-opus-5-5, claude-sonnet-5-5 and claude-haiku-5-5.
- `tests` (object): `command` (string) runs the repo's tests, like `"swift test"`. Foreman runs it in a fresh checkout for the baseline and the `together` check, so include any setup, like `"bun install && bun test"`. The orchestrator works it out and saves it when it plans, if it's missing. `minutes` (number, default 15) is how long one test run can take before Foreman stops it as hung. Raise it for a slow suite.
- `decisions` (object): where the repo's decisions are recorded. `record` is `"adr"` or `"ledger"`. `"ledger"` means the user keeps decisions only in Foreman's ledger under `.foreman/decisions`: the orchestrator writes no ADR files and opens no decisions PR, and the `adr` tool refuses everything but rewriting the decisions index. With `"adr"`, `adr` holds how the repo writes its architecture decision records. The orchestrator fills it in from the repo's ADR folder, or sets up a new one, and `foreman interview` sets both from the user's answer. Don't write `adr` by hand.
- `screenshots` (object): how to run the app for before and after screenshots. See below. `inPRs` (`"local"` or `"branch"`, default `"local"`): `"local"` keeps screenshots on the user's machine and lists their paths in the PR. `"branch"` pushes them to a `foreman-screenshots` branch so they show in the PR on GitHub.
- `telegram` (object): turns on pings through Claude Code's Telegram plugin, like `{ "when": "only when a question has waited 10 minutes, or the run is finished" }`. `when` is free text in the user's own words, and the orchestrator gets it in its session-start context. Without `when`, the orchestrator pings when a question needs the user's answer or the run is finished. Without `telegram`, nothing changes. See "Telegram" below for setting up the plugin.

Foreman reads settings only from these places. When the file still has a top-level key from an older Foreman, such as `maxWorkers`, `test` or `"adr": false`, `foreman doctor`, `foreman up`, `foreman status` and the status pane print one line naming it and where it moved. `checkIns` gets one line per key, naming its place under `autonomy` and the word for its old number, such as `checkIns.merging` 2 becoming `autonomy.merging.maxRisk` `"low"`, except `allowNoChecks`, whose line says to remove it because it no longer does anything. Foreman never rewrites the file itself, so the user moves it.

`foreman doctor` also checks the whole file, under This repo's config. It prints one failing `config` line for each problem, and the moved-key lines go there too: JSON that doesn't parse, with the line and column where it breaks, a key Foreman doesn't read, with the closest known key when one is close, and a value of the wrong type or one it doesn't accept, with what's allowed. For example, `autonomy.merging.maxRisk is "lo", but it must be "none", "low", "medium" or "high"`. A key close to `checkIns` gets `autonomy` as its suggestion. A repo with no `.foreman/config.json` gets a passing `config` line saying Foreman uses its defaults.

### Screenshots

The reviewer takes screenshots of the screens a task changes, before and after, and puts them in the PR. The orchestrator lists those screens in each brief. Each task's app runs from its own worktree, so tasks never share a server or an app's data.

For a web app:

```json
{ "screenshots": { "adapter": "web", "start": "npm run dev -- --port {port}", "url": "http://localhost:{port}" } }
```

- `start` (required): the command that starts the dev server. Foreman replaces `{port}` with a free port.
- `url` (required): where the app answers, with the same `{port}`.
- `install`: a command to run in the worktree first, like `"npm install"`.
- `viewport` (default `"1280,800"`): the browser's width and height.
- `readySeconds` (default 120): how long to wait for the URL to answer.

For a macOS app:

```json
{ "screenshots": { "adapter": "macos", "build": "xcodebuild -scheme App -derivedDataPath {derivedData} build", "app": "{derivedData}/Build/Products/Debug/App.app" } }
```

- `build` (required): the command that builds the app. Foreman replaces `{derivedData}` with a folder of its own for each task.
- `app` (required): the path to the built `.app`, with the same `{derivedData}`.
- `prepare`: a command to run in the worktree before the build, like generating the Xcode project.
- `settleSeconds` (default 5): how long to wait after launch before the screenshot.
- `env`: environment variables for the app, like `{ "UI_TESTING": "1" }`.

Each copy of a macOS app runs with its own bundle id and home folder, so screenshots never touch the user's real app data.

## Telegram

With `telegram` set in `.foreman/config.json`, the orchestrator pings the user through Claude Code's official Telegram plugin, and the user can answer from Telegram. Set it up once:

1. The user creates a bot: they message @BotFather on Telegram, send `/newbot` and copy the token.
2. In any Claude Code session: `/plugin install telegram@claude-plugins-official`, then `/telegram:configure <token>`. The token goes to `~/.claude/channels/telegram/.env`.
3. Add `telegram` to `.foreman/config.json` with the user's own words for when to ping.
4. Run `foreman up`. The user DMs the bot, which replies with a pairing code, and runs `/telegram:access pair <code>` in the orchestrator's tab. Pings start straight away, with no restart, because the orchestrator reads the paired chat from the plugin's `access.json`. After that, `/telegram:access policy allowlist` stops strangers getting pairing codes.
5. `foreman doctor` checks the plugin is installed, has a token and is paired.

How it works:

- `foreman up` starts the orchestrator with `--channels plugin:<the installed plugin>`, which lets messages from Telegram reach it. The plugin may be installed as `telegram@claude-plugins-official` or `telegram@anthropic-plugin-directory`, and Foreman uses whichever is installed.
- Only one session at a time can own the bot. Each session that loads the plugin starts its own bot and stops the one already running. So workers and the reviewer always start with the plugin turned off, whether or not `telegram` is set. Any other Claude Code session the user opens with the plugin on will take the bot from the orchestrator until the orchestrator restarts.
- The orchestrator pings with the plugin's `reply` tool when the `when` text matches, in a line or two that names the task and worker. A message from Telegram counts as the user's own words, the same as typing in the orchestrator's tab.
- Messages from Telegram need the user's Claude Code account to allow channels. Some Team and Enterprise organisations turn them off. Pings still go out without them, but answers have to go in the orchestrator's tab.

## What Foreman does on its own

- **Over budget.** Foreman checks spend at least every 30 seconds. A task over its limit, plus any `budget.overage`, has its worker stopped, and the orchestrator asks the user to raise the limit with `foreman budget`. When the plan goes over its limit, plus the same overage, every worker stops and no new task starts. Work already committed stays on the task's branch, and uncommitted work stays in its worktree. Costs use Anthropic's list prices, so on a subscription they show how much work was done, not what the user pays.
- **Usage limit.** On Pro, Max and other Claude subscriptions, every worker, reviewer and the orchestrator share the account's usage limit. When a worker hits it, the watcher pauses every running worker by closing its tab, starts no new task and holds reviews. A review that hits the limit waits for the reset and runs again. At the reset time, the watcher reopens each paused worker and tells it to carry on where it was. Uncommitted work stays in each worktree. `foreman status`, the status pane and `foreman timeline` show the wait and the reset time. Dollar budgets still apply on a subscription, but they measure how much work was done at list prices, not what the user pays, so a user who only cares about the limit can raise them with `foreman budget`.
- **Hung workers.** After `workers.stallMinutes` with no reply and no CPU use, Foreman messages the worker and names the command that looks hung. At twice that, it restarts the worker in a new tab. A worker whose commands keep using CPU, like a long build, is left alone until four times `stallMinutes`. After two restarts, the orchestrator steps in.
- **Permission blocks.** When auto mode refuses a worker's call, or a worker waits at a permission prompt in its tab, Foreman records it from Claude Code's PermissionRequest and PermissionDenied hooks and the worker's transcript. A reviewer's refusals come from its `claude -p` output. The orchestrator tells the user which session was blocked, from what, and the rule to add in /permissions, such as `Bash(gh pr merge *)`, or that they can say skip it. The worker carries on with what doesn't need that step. `foreman status` and the pane list the block under "Needs you" until the user answers a prompt in the worker's tab, the call later runs, or the orchestrator closes it. A worker waiting at a prompt is never nudged or restarted. Blocks live in `.foreman/blocks.json`.
- **Leftover processes.** Foreman stops any process in a worktree whose parent has exited, such as a test runner left behind by a timed-out run. Anything else open in the worktree, like the user's shell or editor, is left alone.
- **Questions mid-run.** `autonomy.decisions` decides which calls the orchestrator asks the user about: none at `"none"`, a call that makes a breaking change or touches a protected path at `"breaking"` (the default), also one that reverses an accepted decision or changes what a person sees or uses at `"visible"`, and every call at `"all"`. It makes every other call itself, including answers to a worker's blocked or needs-decision question, and records it, so the task's PR lists it under Decisions. Money, lost work, merging and anything that would break a never rule wait for the user whatever it says: raising a budget, discarding unmerged work, closing or merging a PR. Questions have no timeout, and the task carries on with whatever the question doesn't block. The orchestrator's session-start context and each brief state the setting in words.
- **PRs that clash.** Once two or more PRs are open, Foreman merges them into a throwaway copy of the base branch and runs `tests.command`. It reports PRs that conflict, the order to merge them in and tests that fail only when they're combined.

## The user's own skills

Skills go in Claude Code's skill format, in one of two folders. Every session gets them, and they stay out of git.

- `~/.config/foreman/skills/<name>/SKILL.md` holds skills for every repo. Foreman reads `$XDG_CONFIG_HOME/foreman/skills` instead when `XDG_CONFIG_HOME` is set.
- `.foreman/skills/<name>/SKILL.md` holds skills for one repo. A repo skill replaces a global skill of the same name, including the `pull-request` and `adr` skills below.
- Workers and the orchestrator load them as `user-skills:<name>`, from a plugin folder that links to each skill where it lives. Foreman rebuilds the links when each session starts. Nothing is copied into a worktree. It's a plugin folder because Team and Enterprise logins turn off skills from MCP servers.
- The reviewer checks each change against the skills whose description fits reviewing code.
- A `pull-request` skill shapes the PRs Foreman opens. Foreman adds its own sections after the description.
- An `adr` skill shapes the decisions it records, unless the repo's ADR folder already has its own convention.
- A skill is named by its folder, not its frontmatter.
- A skill added mid-run reaches workers started after it, and the reviewer from its next review.

Start from Foreman's own pull-request skill:

```sh
mkdir -p .foreman/skills/pull-request && curl -fsSL https://raw.githubusercontent.com/olimorris/foreman/main/.agents/skills/pull-request/SKILL.md -o .foreman/skills/pull-request/SKILL.md
```

Put it in `~/.config/foreman/skills/pull-request` instead to use it in every repo.

## Where things live

- `.foreman/` in the user's repo holds every bit of Foreman's state. Foreman keeps it out of git. If the orchestrator restarts, it picks up from there.
- `.foreman/config.json` and `.foreman/skills/` are the only things in there for people to edit, along with `~/.config/foreman/skills/` outside the repo. Change the rest through `foreman` commands.
- `.foreman/summary.md` is the run summary.
- `.foreman/worktrees/<task>` is each task's worktree.
- The repo's ADR folder, such as `docs/decisions` or `docs/adr`, holds the decisions that have merged.

## When something goes wrong

- Something won't start: run `foreman doctor`.
- Telegram pings stopped: another Claude Code session with the Telegram plugin on took the bot. Close it, then restart the orchestrator.
- The orchestrator came back with an old conversation the user doesn't want: exit it and run `foreman up --new`.
- `foreman up` says the orchestrator is already running: one is running for this repo. Switch to its pane, or quit it first. Outside a supported terminal, it says the `foreman-<repo>` session already exists: switch to that session or close it.
- The status pane is gone: run `foreman pane` from the orchestrator's tab.
- A task stopped over budget: `foreman budget <task> <usd>`, then `foreman resume <task>`.
- The orchestrator sits idle with tasks in flight: tell it to call `watch`.
- The orchestrator's turn hangs on `watch`: unset `CLAUDE_CODE_DISABLE_MCP_TASK_BACKGROUND`, `CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS`, `MCP_SDK_GENERATION` and `MCP_PROTOCOL_NEGOTIATION`. Each one stops MCP tasks running in the background.
- A worker seems stuck: `foreman timeline <task>` shows when it went quiet. Foreman restarts hung workers itself, and `foreman restart <task>` does it by hand.
- Tests hang or fail on the base branch: `foreman note "<what happens and how to avoid it>"` tells every worker. Ask the orchestrator to run the baseline again to check the base branch.
- The `together` check says tests ran too long: raise `tests.minutes`.
