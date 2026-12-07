<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/foreman-night-dark.svg">
    <img src="assets/foreman-night-light.svg" alt="One night with Foreman: backlog to reviewed PRs">
  </picture>
</p>

Give Foreman your backlog, approve its plan and go to bed. In the morning you'll have reviewed PRs, the order to read them in and a list of what still needs you.

Foreman is a CLI and a Claude Code plugin. Its orchestrator plans the work, workers build each task in their own git worktree and a separate reviewer checks every change before a PR opens.

```text
Here's my backlog: BACKLOG.md. The deadline is tomorrow. Do it as cheaply as you can.
```

## :firecracker: The problem

A single Claude Code session won't chomp through that backlog. Five Claude Code sessions might, but you'll be relying on your prompting skills to enable the orchestration, covering every edge case. Which item goes first? How are dependencies resolved? When should the main agent reach out to me?! **Congratulations - you've just become the bottleneck**.

## :sunrise: What you wake up to

Run `foreman summary` in the morning, or, read the orchestrator's summary in the conversation:

```markdown
# Run summary: backlog.md items 1 to 5

4 PR(s) ready, $4.94 spent of $50.00. 1 task(s) not finished.

## Review in this order

1. **#41 Add teams** (T1) - T3 waits for this, so it goes first
   - Test:
     - Open /settings/team. Your account shows as the team's owner
   - Check: Existing users each get a team of one
   - Risk: low. One new table and a settings page
2. **#44 Update docs** (T4) - risk medium, so review it early
   - Test:
     - Open docs/teams.md. The setup steps match /settings/team
   - Risk: medium. Rewrites the getting started guide that new users follow
3. **#43 Invite teammates** (T3) - builds on #41 (T1), so merge it after that
   - Test:
     - Invite a second address from /settings/team. The invite appears in the dev mailbox
   - Risk: low. One new page and one API route
4. **#42 Fix date picker** (T2)
   - Test:
     - Open /bookings in Safari and pick a date. The field shows the date you picked
   - Risk: low. One component change

## Not finished

- **Migrate auth** (T5): blocked: Needs a sandbox API key for the auth provider to run the integration test

## Calls Foreman made during the run

- T3: Should invites expire? Foreman's call: after 7 days.
```

Every PR in that list has already passed the reviewer. The reviewer can send a change back to its worker twice. If it still isn't right, the orchestrator asks you what to do instead of opening the PR.

## :sparkles: Features

**Foreman runs agents in parallel, for you**

- :hourglass_flowing_sand: Makes its own calls mid-run, as far as your `autonomy.decisions` setting allows, and lists them in each PR for you to check
- :zzz: Restarts hung workers
- :money_with_wings: Stops workers that exceed task or plan budgets
- :repeat: Waits out usage limits, then resumes work
- :bulb: Warns every worker about known problems, like a flaky test

**Foreman ensures the work gets delivered**

- :clipboard: Reviews each task and rates its risk before opening a PR
- :test_tube: Finds failing and flaky tests on the base branch
- :link: Tests open PRs together for conflicts and failing tests
- :memo: Lists PRs in review order, with test steps and assumptions
- :camera: Captures before and after screenshots of web and macOS apps

**Foreman sticks to your rules**

- :policeman: Checks each change against your [`never` and `always` lists](#rules)
- :lock: Blocks edit tools outside each task's owned paths
- :robot: Keeps planning with the orchestrator and coding with workers
- :books: Gives workers your ADRs and accepted decisions
- :hammer_and_wrench: Uses your skills to build, review and document work
- :raised_hand: Leaves merging to you unless you give it more autonomy

## :mag: How Foreman works

You talk to one Claude Code session, the orchestrator. It turns your backlog into tasks (`Tn`) and starts a worker (`Wn`) for each one in its own tab.

Each worker gets its own git worktree. A worktree is a second checkout of your repo, with its own branch and its own copy of the files. Workers can edit, build and run tests at the same time without touching each other's files or the checkout you're working in. Each task also owns a set of paths, and a task that shares paths with a running one waits its turn, unless it starts on top of that task's branch.

When a worker finishes, a separate reviewer reads the change and either approves it or sends it back. Foreman pushes approved branches and opens their PRs. It also opens a PR that adds accepted decisions to your ADR folder. You merge the PRs unless your [autonomy settings](#autonomy) let Foreman merge some.

Foreman saves its state as it goes, so it picks up where it left off after a restart.

### Guarantees

To give you confidence to hand Foreman autonomy, the plugin guarantees the following:

**Enforced in code**

- Worker edit tools are limited to owned paths and temp folders
- A running task only gets more paths when no other unfinished task owns them
- Orchestrator edit tools are limited to Foreman's state, excluding worktrees
- The reviewer is read-only and must approve before Foreman pushes or opens a task PR
- Merging follows your [autonomy settings](#autonomy)
- No Foreman session can edit `.foreman/config.json`, so only you change your autonomy settings and budgets. Bash checks cannot catch every program that writes to it
- While running, the watcher enforces budgets, restarts hung workers and handles usage limits
- Cleanup refuses unmerged or uncommitted work unless told to discard it

**Asked of the agents**

- The orchestrator never writes code. Its Bash writes are not checked
- Workers stay within their brief and owned paths. Bash checks cannot catch every file a program writes, or pushes and merges hidden in scripts
- Agents follow your `never` and `always` lists and ADRs. The reviewer's verdict and risk rating depend on the model's judgment
- Raising budgets, discarding work and permission to merge still need your say-so

## :package: Install

Foreman runs on macOS in Ghostty, Orca, Herdr or Rex. You need:

- Claude Code 2.1.331 or later
- [GitHub CLI](https://cli.github.com/) signed in with `gh auth login`

```sh
brew install olimorris/tap/foreman
```

To upgrade:

```sh
brew upgrade foreman
```

For web screenshots, install Playwright's Chromium with `bunx playwright install chromium`. For macOS screenshots, install Xcode and grant your terminal Screen Recording permission in System Settings > Privacy & Security > Screen & System Audio Recording.

Run `foreman doctor` to check dependencies, terminal support, screenshot setup and your `.foreman/config.json`.

### Uninstall

```sh
brew uninstall foreman
```

This removes the command and plugin, but leaves Foreman's files in each repo where it ran: the `.foreman/` folder with its state and worktrees, and the `foreman/<task>` branches. To clean those up, run this in each repo first:

```sh
foreman remove
```

It closes any open worker tabs and also removes the `.foreman/` line Foreman added to `.git/info/exclude`.

The command refuses to run while the repo's orchestrator is running or any task has unmerged commits or uncommitted files. It names the tasks with work to keep. Run `foreman remove --discard` to discard that work. Pushed branches and PRs stay on GitHub; close or delete them there.

### Troubleshooting

Paste this to your coding agent, so it can answer questions about Foreman and help you set it up:

```text
Read https://raw.githubusercontent.com/olimorris/foreman/main/docs/agents.md and help me with Foreman
```

## :rocket: Usage

To get started, in each repo you intend to use foreman, run:

```sh
foreman interview
```

This instructs Claude to ask you a few questions which will align Foreman's autonomous behaviour with your risk appetite.

After that, run:

```sh
foreman up
```

This starts Foreman's orchestrator in your current pane, with the status pane beside it. Tell it your backlog and deadline if you have one.

```sh
foreman up --new
```

Starts a new conversation instead of carrying on the last one. To hide the status pane:

```sh
foreman up --no-status-pane
```


### Commands

Whilst running:

| Command | What it shows |
| --- | --- |
| `foreman list` | Every repo Foreman runs in, whether its orchestrator is running, its workers, its tasks in flight and its spend |
| `foreman status` | What each task is doing |
| `foreman summary` | The PRs to review, in order, and what still needs you |
| `foreman timeline` | What happened when, and who waited |
| `foreman budget` | What each task has spent against its limit |
| `foreman pane` | Opens the status pane again beside this tab |


To control a run:

| Command | What it does |
| --- | --- |
| `foreman workers 5` | Lets up to 5 workers run at once for this plan |
| `foreman budget <task> <usd>` | Changes one task's spend limit |
| `foreman note "<fact>"` | Tells every worker about a known problem, like a flaky test |
| `foreman resume <task>` | Reopens a stopped worker |
| `foreman restart <task>` | Closes a worker and reopens its session |
| `foreman down [<repo>]` | Closes a repo's orchestrator, workers and status pane. Its worktrees, branches and tasks stay, so `foreman up` there carries on later |


`foreman help` lists every command.

## :mag: How it works

### Starting the orchestrator

The orchestrator starts in the pane you ran `foreman up` from, with the status pane beside it. In Orca the status pane gets its own tab. Worker tabs open in the same session. Outside a supported terminal, Foreman opens a new session named `foreman-<repo>` instead.

The orchestrator picks up its last conversation in this repo unless you pass `--new`. Only one orchestrator runs per repo at a time.

Your skills and plugins load in the orchestrator, but your MCP servers don't.

### During a run

A plan with one task per backlog item, nothing out of scope and no open decisions starts straight away. Any other plan waits for your approval.

Once it starts, the orchestrator only asks you about the calls your [`autonomy.decisions`](#decisions) setting covers, and makes the rest itself. Each PR lists the calls Foreman made for that task, so approving the PR agrees with them. To change one, comment on the PR.

Tasks are numbered T1, T2 and so on, and the count carries on into your next plan. Workers show as W1 to Wn, and a worker's number goes to the next task when it finishes. Decisions are D1, D2 and questions Q1, Q2.

A task whose dependency has an approved, open PR starts on top of that PR's branch, even if they share files. Chains of PRs build up this way, and each PR says which one to merge first. When one merges, Foreman asks the worker on the next PR up to rebase, and points that PR at the branch below. Set `workers.stack` to `false` to make tasks wait for the merge instead.

### Watching a run

<img alt="foreman status" src="assets/README/foreman-status.png">

`foreman summary` writes `.foreman/summary.md` and displays it. [What you wake up to](#sunrise-what-you-wake-up-to) shows an example.

<img alt="foreman timeline" src="assets/README/foreman-timeline.png">

The timeline shows when each task started, when its worker went quiet and which tasks waited on it.

<img alt="foreman pane" src="assets/README/foreman-pane.png">

In the status pane, a worker that goes quiet turns yellow, then red. If a worker's tab closes before it reports done, its task moves to Needs you and the orchestrator asks whether to resume the worker or tear the task down.

### Cost

<img alt="foreman budget" src="assets/README/foreman-budget.png">

Each task gets $5 and the plan gets $50 by default. Foreman stops a worker that goes over its task budget, and stops every worker when the plan goes over. The plan's spend includes the orchestrator, counted from when you approved the plan. Only you can raise a limit, so the orchestrator asks when it needs more.

Set `budget.overage` to let a task run past its limit before Foreman stops it, as a percentage such as `"25%"` or in dollars such as `"$5"`. With `"25%"`, a task with a $20 limit stops at $25, and a $100 plan stops at $125.

| Command | What it does |
| --- | --- |
| `foreman budget` | Shows what each task has spent against its limit |
| `foreman budget <usd>` | Sets the limit for every task |
| `foreman budget <task> <usd>` | Sets the limit for one task |
| `foreman budget --plan <usd>` | Sets the limit for the whole plan |
| `foreman budget reset` | Starts the plan's count again at $0 |
| `foreman cost` | Splits spend into workers and reviews |

On a Claude subscription, budgets count work at list prices, not what you're billed. When you hit your usage limit, Foreman pauses running workers and holds new work until the reset, then carries on. `foreman status` shows when.

### Permissions

Workers run in Claude Code's auto mode, but a permission refusal or prompt can still stop a worker, the reviewer or the orchestrator. When that happens, the orchestrator tells you which session is blocked, on what call, and the permission rule to add. Add it with `/permissions` in that session's tab, or tell the orchestrator to skip the step. Blocks show under Needs you, and a worker waiting at a prompt isn't treated as hung.

A permission rule can't let a worker merge. Allowing `Bash(gh pr merge *)` still leaves Foreman's block in place, so raise `autonomy.merging.maxRisk` (see [Autonomy](#autonomy)) or merge the PR yourself.

### Workers

`foreman workers 5` lets up to 5 workers run at once for the current plan. The next plan goes back to `workers.max` from [Configuration](#gear-configuration). Lowering the limit lets running workers finish, and new tasks wait for room. After raising it, ask the orchestrator to start the waiting tasks. `foreman workers` on its own shows the current limit.

### Autonomy

Autonomy sets how much Foreman does without you, in two areas. Merging covers which PRs Foreman merges itself. Decisions covers which calls the orchestrator asks you about first.

Run `foreman interview` to choose them by answering a few questions, or set them in `.foreman/config.json`. Only you can change them:

```json
{ "autonomy": { "merging": { "maxRisk": "low" }, "decisions": "breaking" } }
```

#### Merging

`autonomy.merging.maxRisk` is the riskiest PR Foreman merges by itself:

| `maxRisk` | What Foreman merges |
| --- | --- |
| `"none"` | Nothing. You merge every PR. The default |
| `"low"` | Low-risk PRs |
| `"medium"` | PRs up to medium risk |
| `"high"` | PRs up to high risk |

Foreman merges an approved task PR within your `maxRisk` once the base branch's required GitHub checks and every other check pass, using a squash merge when the repo allows it. Failing checks go back to the worker unless they fail on the base branch too. A PR stacked on another task's branch waits until that one merges.

These PRs always wait for you, and `foreman status` and the status pane show the reason:

- Any PR in a repo with no required checks on GitHub, unless `autonomy.merging.withoutChecks` is `true`, or one a required check hasn't run on
- A PR that changes files outside its task's owned paths, and with `autonomy.merging.holdCalls` set to `true`, a PR whose task had a call Foreman made or a decision its worker proposed
- A PR that changes a file your tests already fail in on the base branch, or any PR when there's no baseline run to tell
- A PR the reviewer rated riskier than your `maxRisk` allows
- A PR that changes a file matching `rules.protect`
- A PR the reviewer marked as a [breaking change](#breaking-changes)
- A PR that a `never` rule about merging covers, such as "Merge a PR that changes a migration"

Foreman only merges its own task PRs and its own decisions PR, which only adds records to your decisions folder. Release PRs and your own PRs stay with you.

#### Decisions

`autonomy.decisions` is which calls the orchestrator asks you about. It's separate from the top-level `decisions` group, which says where decisions are written down.

| `decisions` | When the orchestrator asks you |
| --- | --- |
| `"none"` | Never. It lists its calls in the PR |
| `"breaking"` | When a call would make a breaking change or touch a protected path. The default |
| `"visible"` | Also before reversing an accepted decision or changing what a person sees or uses, such as CLI output, config, UI or an API |
| `"all"` | About every call |

Some questions wait for you whatever `autonomy.decisions` says, `"none"` included: spending more money, losing work, merging or closing a PR, and anything that breaks one of your `never` rules. While a question waits, the task carries on with whatever it doesn't block.

#### Breaking changes

`foreman interview` asks what a breaking change means in your project and what its public surface is, such as CLI commands and flags, config keys or an HTTP API. It saves your answer under `rules.breaking`:

```json
{ "rules": { "breaking": { "means": "Any change to an API that isn't backwards compatible", "surface": ["CLI commands and flags", "config keys", "MCP tool names"] } } }
```

Without one, a change is breaking when your existing setup stops working or needs changing.

When a change can keep the old way working, such as still reading an old setting and pointing you at the new one, the orchestrator does that and notes it in the PR. It only asks you when there's no such route. The reviewer marks each PR breaking or not, and Foreman never merges a breaking PR itself.

## :gear: Configuration

### Settings

Settings live in each repo's `.foreman/config.json`, so every project has its own. Foreman keeps `.foreman/` out of git, so the file stays on your machine and isn't shared with your team. There's no file for settings across every repo.

Every setting is optional. Settings are grouped by what they're for. The values below are defaults, or examples where no default exists:

```json
{
  "agent": "claude",
  "context": "CONTEXT.md",
  "statusPane": true,
  "models": { "orchestrator": "opus", "worker": "sonnet", "reviewer": "opus" },
  "workers": { "max": 3, "stallMinutes": 20, "stack": true },
  "rules": {
    "never": ["Merge a release PR. I cut every release."],
    "always": ["Fix a broken test, but get another worker to do it."],
    "protect": ["migrations/**", ".github/**"],
    "breaking": { "means": "Any change to an API that isn't backwards compatible", "surface": ["CLI commands and flags", "config keys"] }
  },
  "autonomy": { "merging": { "maxRisk": "none" }, "decisions": "breaking" },
  "budget": { "perTask": 5, "plan": 50, "tasks": { "T3": 15 }, "overage": "25%", "prices": {} },
  "tests": { "command": "bun install && bun test", "minutes": 15 },
  "decisions": { "record": "adr", "adr": { "dir": "docs/decisions" } },
  "screenshots": { "adapter": "web", "start": "npm run dev -- --port {port}", "url": "http://localhost:{port}", "inPRs": "local" }
}
```

| Setting | What it does |
| --- | --- |
| `agent` | The coding agent every session runs in. Only `"claude"`, the default, exists so far |
| `context` | The file that defines the repo's domain terms, such as `CONTEXT.md`. The orchestrator finds it for you |
| `statusPane` | Set to `false` to stop `foreman up` opening the status pane. `foreman up --no-status-pane` does the same for one run, and `foreman pane` still opens it |
| `models.orchestrator` | Orchestrator model alias or full model ID. `foreman up --model <name>` overrides it for one run. `foreman up` uses Claude Code's default when neither is set |
| `models.worker` | Model for tasks with no model in the plan. Accepts an alias like `"sonnet"` or a full model ID. Falls back to Claude Code's default |
| `models.reviewer` | Reviewer model. Falls back to Claude Code's default |
| `workers.max` | How many workers run at once. See [Workers](#workers) |
| `workers.stallMinutes` | Minutes without a reply or CPU activity before Foreman nudges a worker. Defaults to 20. It restarts at twice this idle time, or four times this without a reply even if commands use CPU. After two restarts, another hang goes to the orchestrator |
| `workers.stack` | `false` makes a task wait for its dependency to merge, instead of starting on top of its approved PR |
| `rules.never` | Things Foreman must never do in this repo. See [Rules](#rules) |
| `rules.always` | Things Foreman always does in this repo. See [Rules](#rules) |
| `rules.protect` | File globs, such as `migrations/**`, whose PRs Foreman always leaves to you to merge. No default |
| `rules.breaking` | What a breaking change means in this repo, in your words, and its public surface. Foreman never merges a PR the reviewer marks breaking. See [Breaking changes](#breaking-changes) |
| `autonomy.merging.maxRisk` | The riskiest PR Foreman merges by itself: `"none"`, `"low"`, `"medium"` or `"high"`. Defaults to `"none"`, where you merge every PR. See [Autonomy](#autonomy) |
| `autonomy.merging.withoutChecks` | `true` lets Foreman merge PRs in a repo with no required checks on GitHub, such as one with no CI. A failing check still holds a PR. Defaults to `false`. See [Merging](#merging) |
| `autonomy.merging.holdCalls` | `true` holds a PR whose task had a call Foreman made or a decision its worker proposed, so you read it first. Defaults to `false`, where those calls are listed in the PR. See [Merging](#merging) |
| `autonomy.decisions` | Which calls the orchestrator asks you about: `"none"`, `"breaking"`, `"visible"` or `"all"`. Defaults to `"breaking"`. See [Decisions](#decisions) |
| `budget` | Spend limits in dollars: `perTask` for every task, `plan` for the whole plan and `tasks` for one task. `foreman budget` sets these for you. `overage` lets each task and the plan run past their limits, as `"25%"` or `"$5"`. No overage by default. See [Cost](#cost) |
| `budget.prices` | Prices for models Foreman doesn't know, in dollars per million tokens, such as `{ "my-model": { "input": 3, "output": 15, "cacheRead": 0.3 } }` |
| `tests.command` | Test command for the baseline and together checks. Include setup for a fresh checkout. The orchestrator works it out from the repo if it's missing |
| `tests.minutes` | How long one test run can take before Foreman stops it as hung. Defaults to 15 |
| `decisions.record` | Where decisions are recorded. `"adr"` writes them to the repo's ADR folder through a decisions PR. `"ledger"` keeps them only in Foreman's ledger under `.foreman/decisions`, with no ADR files and no decisions PR. `foreman interview` asks about it |
| `decisions.adr` | How the repo writes decisions down, when `record` is `"adr"`. The orchestrator fills it in from your ADR folder or starts a new one |
| `screenshots` | How to run your app for before and after screenshots |
| `screenshots.inPRs` | `"local"` lists screenshot paths in the PR. `"branch"` pushes them to a `foreman-screenshots` branch so they show on GitHub |

Foreman reads settings only from these places. If your file still has a setting from an older Foreman, such as `maxWorkers`, `checkIns` or `"adr": false`, `foreman doctor`, `foreman up` and `foreman status` print one line naming it and where it moved. Foreman never rewrites the file for you.

`foreman doctor` also checks the whole file and prints one line for each problem, such as broken JSON, a misspelled setting or a value it doesn't accept: `autonomy.merging.maxRisk is "lo", but it must be "none", "low", "medium" or "high"`.

For a macOS app, `screenshots` builds the app instead of starting a server:

```json
{ "screenshots": { "adapter": "macos", "build": "xcodebuild -scheme App -derivedDataPath {derivedData} build", "app": "{derivedData}/Build/Products/Debug/App.app" } }
```

### Skills

Use skills for your coding rules, review checks and PR format. Save each skill as a `SKILL.md` file in one of these folders:

| Where to use it | File |
| --- | --- |
| Every repo | `~/.config/foreman/skills/<name>/SKILL.md` |
| This repo only | `.foreman/skills/<name>/SKILL.md` |

If both folders have a skill with the same name, Foreman uses the repo's copy. These files stay out of git.

Name a skill `pull-request` to set the PR title and description format. Use `adr` to set how decisions are written.

You can copy Foreman's [pull-request skill](.agents/skills/pull-request/SKILL.md) and edit it:

```sh
mkdir -p .foreman/skills/pull-request && curl -fsSL https://raw.githubusercontent.com/olimorris/foreman/main/.agents/skills/pull-request/SKILL.md -o .foreman/skills/pull-request/SKILL.md
```

New workers pick up skills added during a run. Each review reads your skills again.

### Rules

List what Foreman must never do in a repo under `rules.never` in its `.foreman/config.json`, and what it should always do under `rules.always`. Write one plain sentence each, starting with a verb. The last question of `foreman interview` is "What are a list of things Foreman should NEVER do?", and it shows your never list so you can add, reword or remove rules:

```json
{
  "rules": {
    "never": ["Merge a release PR. I cut every release.", "Edit a migration that has already shipped."],
    "always": ["Fix a broken test, but get another worker to do it."]
  }
}
```

The orchestrator reads both lists when it starts and every worker's brief includes them. The reviewer treats a change that breaks a rule as an issue. Where the two lists disagree, `never` wins. A question that would break a `never` rule always waits for you, and the reviewer is told to reject a PR that a `never` rule about merging covers, which keeps Foreman from merging it.
