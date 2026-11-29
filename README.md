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

4 PR(s) ready, $4.94 spent of $40.00. 1 task(s) not finished.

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

- :hourglass_flowing_sand: Makes its own calls mid-run, as far as your decisions level allows, and lists them in each PR for you to check
- :zzz: Restarts hung workers
- :money_with_wings: Stops workers that exceed task or plan budgets
- :repeat: Waits out usage limits, then resumes work
- :bulb: Warns every worker about known problems, like a flaky test
- :speech_balloon: Pings you on Telegram when you choose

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
- :raised_hand: Leaves merging to you unless you lower its check-in level

## :mag: How Foreman works

You talk to one Claude Code session, the orchestrator. It turns your backlog into tasks (`Tn`) and starts a worker (`Wn`) for each one in its own tab.

Each worker gets its own git worktree. A worktree is a second checkout of your repo, with its own branch and its own copy of the files. Workers can edit, build and run tests at the same time without touching each other's files or the checkout you're working in. Each task also owns a set of paths, and a task that shares paths with a running one waits its turn, unless it starts on top of that task's branch.

When a worker finishes, a separate reviewer reads the change and either approves it or sends it back. Foreman pushes approved branches and opens their PRs. It also opens a PR that adds accepted decisions to your ADR folder. You merge the PRs unless your [merging level](#check-ins) lets Foreman merge some.

Foreman saves its state as it goes, so it picks up where it left off after a restart.

### Guarantees

To give you confidence to hand Foreman autonomy, the plugin guarantees the following:

**Enforced in code**

- Worker edit tools are limited to owned paths and temp folders
- A running task only gets more paths when no other unfinished task owns them
- Orchestrator edit tools are limited to Foreman's state, excluding worktrees
- The reviewer is read-only and must approve before Foreman pushes or opens a task PR
- Merging follows your [merging level](#check-ins)
- No Foreman session can edit `.foreman/config.json`, so only you change your check-in levels and budgets. Bash checks cannot catch every program that writes to it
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

Run `foreman doctor` to check dependencies, terminal support and screenshot setup.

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

In your repo, run:

```sh
foreman up
```

This starts the orchestrator in your current pane, with the status pane beside it. Tell it your backlog and deadline. It asks about anything that changes the work, writes a plan and starts once you approve it.

`foreman up --new` starts a new conversation instead of carrying on the last one. `foreman up --no-status-pane` skips the status pane for that run.

Foreman also ships with an interview skill. Run it once per repo to set its config and align Foreman's autonomy with your risk appetite:

```sh
foreman interview
```

### Check on a run

| Command | What it shows |
| --- | --- |
| `foreman status` | What each task is doing |
| `foreman summary` | The PRs to review, in order, and what still needs you |
| `foreman timeline` | What happened when, and who waited |
| `foreman budget` | What each task has spent against its limit |
| `foreman pane` | Opens the status pane again beside this tab |

### Steer a run

| Command | What it does |
| --- | --- |
| `foreman workers 5` | Lets up to 5 workers run at once for this plan |
| `foreman budget <task> <usd>` | Changes one task's spend limit |
| `foreman note "<fact>"` | Tells every worker about a known problem, like a flaky test |
| `foreman resume <task>` | Reopens a stopped worker |
| `foreman restart <task>` | Closes a worker and reopens its session |

`foreman help` lists every command.

## :mag: Under the hood

### Starting the orchestrator

The orchestrator starts in the pane you ran `foreman up` from, the same as running `claude` there. The status pane opens beside it, or in its own tab in Orca, and worker tabs open in the same session. In Rex, Foreman renames that tab to "Foreman" and leaves your session's name alone. Outside a terminal Foreman supports, `foreman up` opens a new session named `foreman-<repo>` for the orchestrator instead.

The orchestrator resumes its last conversation in this repo. Use `foreman up --new` to start a new one. While an orchestrator is running for the repo, a second `foreman up` refuses to start another.

To keep its context small, the orchestrator starts with only the built-in tools it needs and with Foreman's MCP server, not your own. With Telegram pings on, it keeps your MCP servers so the Telegram plugin can run. Your skills and plugins still load.

### During a run

A plan with one task per backlog item, no cuts and no open decisions starts straight away. Any other plan waits for your approval.

Once the plan starts, your [decisions level](#decisions) says which calls the orchestrator asks you about. It makes every other call itself and carries on. Each PR's Decisions section lists the calls Foreman made for that task, so approving the PR agrees with them. To change one, comment on the PR. Four kinds of question wait for you at every level: spending more money, losing work, merging or closing a PR, and anything that would break one of your never rules. While a question waits, the task carries on with whatever it doesn't block.

Each task in the plan gets an ID like T1. IDs keep counting across plans in the same repo, so your second plan might start at T6. The worker on a task shows as W1, W2 and so on. When a task finishes, its worker number goes to the next task, so with three workers you only ever see W1 to W3. Decisions are numbered D-1, D-2 and so on, and questions Q-1, Q-2.

Tasks with one unmerged dependency can start on top of its approved, open PR, even when they share files. A task started this way can have its own dependents start on top of it in turn, so a chain of PRs grows one on top of the next. Each PR says which PR to merge first, and when one merges, Foreman asks the worker above it to rebase and moves its PR to the next branch down. Set `workers.stack` to `false` if you want them to wait for the merge.

### Watching a run

<img alt="foreman status" src="assets/README/foreman-status.png">

`foreman summary` writes `.foreman/summary.md` and displays it. [What you wake up to](#sunrise-what-you-wake-up-to) shows an example.

<img alt="foreman timeline" src="assets/README/foreman-timeline.png">

The timeline shows when each task started, when its worker went quiet and which tasks waited on it.

<img alt="foreman pane" src="assets/README/foreman-pane.png">

A pane beside the orchestrator shows the run's status. A worker that goes quiet turns yellow, then red. When the pane is too short for every planned task, "Up next" counts the ones it leaves out. When a worker's tab closes, its task keeps its status and shows "worker closed" beside it. A task that was still being built moves to Needs you as "working, worker closed", and the orchestrator asks you whether to resume the worker or tear the task down. A task whose worker reported done before closing stays where it was. `foreman status` and the run summary show the same note.

### Cost

<img alt="foreman budget" src="assets/README/foreman-budget.png">

The default budget is $5 per task and $40 for the plan. While the watcher runs, Foreman stops a worker that exceeds its task budget. Exceeding the plan budget stops all running workers. Only you raise a limit, so the orchestrator asks you when a task or the plan needs more.

Set `budget.overage` to let a task run past its limit before Foreman stops it, as a percentage such as `"25%"` or in dollars such as `"$5"`. With `"25%"` and a $20 limit, a task stops at $25. The plan's limit is always a hard stop. `foreman status` shows the overage in dollars.

| Command | What it does |
| --- | --- |
| `foreman budget` | Shows what each task has spent against its limit |
| `foreman budget <usd>` | Sets the limit for every task |
| `foreman budget <task> <usd>` | Sets the limit for one task |
| `foreman budget --plan <usd>` | Sets the limit for the whole plan |
| `foreman budget reset` | Starts the plan's count again at $0 |
| `foreman cost` | Splits spend into workers and reviews |

The plan's spend includes its tasks and the orchestrator, counted from when you approved the plan.

On a Claude subscription, the budget tracks work at list prices rather than your subscription bill. Budget limits still apply. When the account hits its usage limit, Foreman pauses running workers and holds new tasks and reviews until the reset. It then resumes the paused workers. `foreman status` shows the reset time, or the next retry time if Foreman couldn't read it.

### Permissions

Workers run in Claude Code's auto mode. A permission refusal or prompt can still interrupt a run. The reviewer and orchestrator can also be blocked.

The orchestrator names the session, the blocked call and the permission rule to add. Use `/permissions` in that session's tab, or tell the orchestrator to skip the step. `foreman status` and the status pane show open blocks under "Needs you". In the pane, a blocked worker shows as one `[Blocked]` line, and the orchestrator keeps the detail. A worker waiting at a permission prompt is not treated as hung.

Allowing `Bash(gh pr merge *)` cannot override Foreman's block on a worker's `gh pr merge 41` call. Lower the [merging level](#check-ins) or merge the PR yourself.

### Workers

This allows up to 5 workers for the current plan. The next plan uses `workers.max` from [Configuration](#gear-configuration).

Lowering the limit lets running workers finish; new tasks wait until there's room. After raising it, ask the orchestrator to start the waiting tasks. `foreman workers` on its own shows the limit and where it comes from.

### Check-ins

Check-ins are how much autonomy Foreman has. Merging covers which PRs Foreman merges without you. Decisions covers which calls the orchestrator asks you about before it makes them.

Each area has its own level from 0 to 3. At 0 the orchestrator never checks in with you, and at 3 it checks in on everything. `foreman status` and the status pane show each level with its meaning.

Run `foreman interview` to choose them by answering a few questions, or set them under `checkIns` in `.foreman/config.json`:

```json
{ "checkIns": { "merging": 2, "decisions": 1 } }
```

Only you change these levels. No Foreman session can edit `.foreman/config.json`, and the orchestrator never sets a level, even a stricter one. A value other than 0, 1, 2 or 3 shows as an error naming the setting in `foreman status`.

**Merging**

| Level | What Foreman merges |
| --- | --- |
| 0 | PRs up to high risk |
| 1 | PRs up to medium risk |
| 2 | Low-risk PRs |
| 3 | Nothing. You merge every PR. The default |

Foreman merges an approved task PR at or below your merging level's risk once its GitHub checks pass. Pending or failing checks hold the merge. The orchestrator sends failures back to the worker unless they also fail on the base branch.

You need to merge these PRs yourself. The orchestrator flags each one once. Each shows under "Ready to merge" in `foreman status` and the status pane, with a line saying why:

- A PR with no checks, unless `checkIns.allowNoChecks` is on
- A PR the reviewer rated riskier than your merging level allows
- A PR that changes a file matching `rules.protect`. Workers can still edit those files
- A PR the reviewer marked as a breaking change. See [Breaking changes](#breaking-changes)

Foreman only merges its own task PRs, from `foreman/<task>` branches. Release PRs, the decisions PR and your own PRs stay with you.

The reviewer is instructed to reject a PR covered by a `never` rule about merging, such as "Merge a PR that changes a migration". Protected paths, breaking changes and the never list hold at every level.

A PR built on another task's branch waits until that task merges. Foreman uses squash merges when the repo allows them.

**Decisions**

| Level | When the orchestrator asks you |
| --- | --- |
| 0 | Never. It lists its calls in the PR |
| 1 | Only when a call would make a breaking change or touch a protected path. The default |
| 2 | Also about reversing an accepted decision and anything that changes what a person sees or uses, such as CLI output, config, UI or an API |
| 3 | About every call |

When the orchestrator asks you something, the task carries on with whatever the question doesn't block. Spending more money, losing work, merging or closing a PR, and anything that would break one of your never rules wait for you at every level, 0 included. The orchestrator's session-start context and each worker's brief state the level in words.

**Breaking changes**

Every project draws the line differently, so `foreman interview` asks what a breaking change means in yours and what its public surface is, such as CLI commands and flags, config keys, MCP tool names or an HTTP API. It saves your answer under `rules.breaking` in `.foreman/config.json`, and `foreman status` shows it:

```json
{ "rules": { "breaking": { "means": "Any change to an API that isn't backwards compatible", "surface": ["CLI commands and flags", "config keys", "MCP tool names"] } } }
```

Without one, a change is breaking when your existing setup stops working or needs changing.

A change that keeps the old way working isn't breaking, such as one that still reads an old setting and prints a line pointing at the new one. The orchestrator takes that route whenever one exists and lists it in the PR. It asks you only when there's none. The reviewer says whether each PR is breaking against your definition, the PR says so on its own line under Risk, and Foreman never merges a breaking PR itself, at any merging level.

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
  "checkIns": { "merging": 3, "decisions": 1, "allowNoChecks": false },
  "budget": { "perTask": 5, "plan": 40, "tasks": { "T3": 15 }, "overage": "25%", "prices": {} },
  "tests": { "command": "bun install && bun test", "minutes": 15 },
  "decisions": { "record": "adr", "adr": { "dir": "docs/decisions" } },
  "screenshots": { "adapter": "web", "start": "npm run dev -- --port {port}", "url": "http://localhost:{port}", "inPRs": "local" },
  "telegram": { "when": "only when a question needs my answer, or the run is finished" }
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
| `checkIns.merging` | Which PRs Foreman merges, from 0 (up to high risk) to 3 (none). Defaults to 3. See [Check-ins](#check-ins) |
| `checkIns.decisions` | When the orchestrator asks you about a call, from 0 (never) to 3 (every call). Defaults to 1. See [Check-ins](#check-ins) |
| `checkIns.allowNoChecks` | `true` lets Foreman merge PRs that have no checks. Defaults to `false`. See [Merging](#merging) |
| `budget` | Spend limits in dollars: `perTask` for every task, `plan` for the whole plan and `tasks` for one task. `foreman budget` sets these for you. `overage` lets a task run past its limit, as `"25%"` or `"$5"`. No overage by default. See [Cost](#cost) |
| `budget.prices` | Prices for models Foreman doesn't know, in dollars per million tokens, such as `{ "my-model": { "input": 3, "output": 15, "cacheRead": 0.3 } }` |
| `tests.command` | Test command for the baseline and together checks. Include setup for a fresh checkout. The orchestrator works it out from the repo if it's missing |
| `tests.minutes` | How long one test run can take before Foreman stops it as hung. Defaults to 15 |
| `decisions.record` | Where decisions are recorded. `"adr"` writes them to the repo's ADR folder through a decisions PR. `"ledger"` keeps them only in Foreman's ledger under `.foreman/decisions`, with no ADR files and no decisions PR. `foreman interview` asks about it |
| `decisions.adr` | How the repo writes decisions down, when `record` is `"adr"`. The orchestrator fills it in from your ADR folder or starts a new one |
| `screenshots` | How to run your app for before and after screenshots |
| `screenshots.inPRs` | `"local"` lists screenshot paths in the PR. `"branch"` pushes them to a `foreman-screenshots` branch so they show on GitHub |
| `telegram` | Enables pings through Claude Code's Telegram plugin after you install and pair it. `when` tells the orchestrator when to ping you. Without `when`, it pings for questions and a finished run. See [setup instructions](docs/agents.md) |

Foreman reads settings only from these places. If your file still has a setting from an older Foreman, such as `maxWorkers` or `"adr": false`, `foreman doctor`, `foreman up` and `foreman status` print one line naming it and where it moved. Foreman never rewrites the file for you.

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
