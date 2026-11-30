# Roadmap

The README promises a run that finishes while you're away, work that arrives as PRs you can try in one command, a repo that stays inside your rules and a Foreman that gets better with every run. This is the work that makes each of those promises true.

## 0. Quick-wins

The first batch shipped on 29 November: the status pane switch (#124), Claude Code in its own folder (#125, #126), check-in levels (#128 to #130), `foreman interview` (#131), stacking at any depth (#133), breaking changes (#135) and the grouped config (#136).

- `deliver` stops copying `gh`'s "gh event listen" hint into PR bodies.
- A `title` passed to `deliver` renames a PR that's already open. Today it only sets the title of a new PR.
- An optional global config in `~/.config/foreman/config.json`, for settings a user wants in every repo, such as models.
- Rename `checkIns` to `autonomy`, since "check-ins" reads like checking code in. Flip the scale so a higher number means more autonomy. Keep reading `checkIns`, convert the old number and print a line naming the new key.

## 1. Foreman's MCP tasks say more and survive a restart

Today the watch, baseline and together tasks are silent timers: `/tasks` shows only that they run, and a restarted orchestrator waits five minutes on a task the new server has never heard of. The research is in `docs/research/mcp-tasks-and-features.md`.

### Small changes to the existing server

- Every task says what it's doing in `/tasks`, such as "run 3 of 5, 2 passed" for the baseline, merge and test progress for the together check, and what the watcher waits on. A hand test confirms the text shows, recorded in `docs/findings.md`.
- Claude Code polls tasks every second instead of every five, so the orchestrator reacts about four seconds sooner.
- Read-only tools, such as `status`, `cost` and `decisions`, are marked read-only, so they run at once when the orchestrator calls them together.
- Tidy the drift: `notifyOrchestrator` has no callers, `docs/findings.md` still describes waking the orchestrator through its socket, and `docs/mcp.md` leaves out the `own` tool.

### Answer old tasks after a restart

- First check that `foreman up` resuming the orchestrator gives Claude Code the same server, so it asks about the old task again.
- Foreman writes each task's id and tool under `.foreman`. A new server that's asked about an old watch task starts a fresh watcher under that id, so the orchestrator carries on watching. An old baseline or together check answers that the restart stopped it and asks to be called again.

### Questions as a dialog instead of a chat line

- Try the `ask` tool as a task that waits for input, for one kind of question first, such as a worker going over budget. The question opens as a dialog in the orchestrator's tab, and the user can answer later from `/tasks`.
- It has to settle three things: an answer over Telegram cancels the dialog, `questions.jsonl` stays the record, and the question comes back after a restart.
- If it holds up, it covers all four kinds of question that wait for the user, with an ADR.

### Wake the orchestrator without calling watch again

- Spend an hour on whether a plugin monitor that prints a line wakes an idle orchestrator. If it does, a streaming watcher could replace the call-watch-again loop and the Stop hook behind it (ADR 15). If not, record that in `docs/findings.md`.
- Check whether a run with Telegram pings puts Foreman's tools behind tool search, since that run drops strict MCP mode. If it does, mark them always loaded.

### Wait on Claude Code and the spec

- Look again at the MCP Events extension once Claude Code supports it, since it would end the call-watch-again loop.
- Keep up with Tasks moving into the core spec, which is mostly renames.

## 2. Overnight runs finish without you

Today the run stops when the orchestrator stops, and a few situations wait for you until morning.

### Keep the run going when the orchestrator exits

The watcher runs as a task inside the orchestrator's session. If that session exits, budgets, hang restarts and usage-limit resumes all stop, and nothing reopens the orchestrator.

- The status pane's process becomes a supervisor. It already runs beside the orchestrator for the whole run.
- When the orchestrator's session exits, the pane reopens it with `claude --resume` and tells it to load the recover skill.
- When tasks are in flight and no watch task has run for a few minutes, the pane wakes the orchestrator through its socket.
- The pane enforces budgets too, so they still hold while the orchestrator is down.
- Closing the pane ends this cover. A launchd agent would survive that, so it's the next step if the pane isn't enough.

### Keep the Mac awake

- Foreman holds `caffeinate -i` while a plan has tasks in flight.
- `foreman doctor` warns that closing the lid on battery still sleeps the Mac.

### Resume a worker whose session exits

- The watcher resumes an exited worker once, the same way it restarts a hung one.
- Only a second exit goes to the orchestrator.
- Resuming loses no work, so it doesn't need your say-so.

### Stop permission blocks waiting all night

- Before you approve a plan, intake lists the commands it will need, such as the test command, builds and the screenshot server. It asks you to allow them all at once.
- During the run, a block becomes a recorded question whose default call is to skip the step.
- After `answerMinutes`, the worker skips the step and its PR lists it under what still needs you.

### End every task with a PR or a reason

- When the reviewer sends work back twice and it still isn't approved, Foreman opens a draft PR labelled as not approved, with the reviewer's notes, instead of waiting for you.
- The summary gives a reason for every task that has no PR.

## 3. Reviewing the night's work faster

Today, trying a PR means switching branches, installing and starting the app by hand, every time.

### Try a PR with one command

Most of the parts already exist: worktrees, the `start` command and a port for each worktree.

- `foreman try 41` checks out the branch of PR 41 in a worktree.
- It installs the PR's dependencies and starts the app with the `install`, `start` and `url` from `screenshots` in `.foreman/config.json`.
- You can follow the worker's test steps right away, without touching your own checkout.

## 4. Rules that are actually checked

### A separate rules check for the never list

The reviewer judges whether a change meets its intent. Checking the never list is a different job, and the orchestrator shouldn't do it either.

- A separate read-only session checks each approved change against every rule in the never list.
- It answers each rule with pass or fail, and the evidence for a fail.
- Its report wakes the orchestrator, which sends a failure back to the worker or asks you when the worker can't fix it.
- `deliver` refuses to open a PR until the rules check passes, the same way it waits for the reviewer's approval.
- The PR lists each rule and its result.
- The reviewer stops checking the never list.

### Better flaky test detection

- The baseline runs the tests twice, so a test that fails one run in three is missed about half the time.
- After the two runs, the baseline reruns only the failing tests three more times.
- A PR check that fails and then passes on a rerun is noted as flaky.

## 5. Foreman gets better each run

### Learn from your edits

Foreman ships work, then you change it. Those changes show what your skills are missing.

- After you merge, Foreman compares what it shipped with what you changed before or after merging.
- It also reads what the reviewer kept sending back.
- Once a run finishes, it suggests changes to your skills, such as "you renamed three test files to the `*.spec.ts` pattern, so add that to your skill". Your skills live in `.foreman/skills` and `~/.config/foreman/skills`.
- You approve each suggestion the way you approve a decision, through the decision ledger. Nothing changes your skills until you do.

## 6. Costs that make sense

### Say what the budget measures

- Foreman detects whether the account runs on a subscription or an API key.
- On a subscription, `foreman status` and `foreman budget` show spend as a list-price estimate. The budget is a guard against a runaway task, not your bill.

### Warn before stopping

- At 80% of its budget, a worker is told to commit and report.
- The stop at 100% stays, but it no longer cuts a worker off mid-change.

### Estimate before you approve

- The plan shows each task's expected cost from its size and model.
- It warns when the total is over the plan budget.

### Review on Sonnet by default

- The reviewer runs on Sonnet unless `models.reviewer` in `.foreman/config.json` names another model. Today it falls back to Claude Code's default.
- The README's settings table says Sonnet is the default.
- Not decided yet: whether a change Sonnet rates medium or high risk, or one that touches `rules.protect` paths, also gets a second review on Opus.

## 7. Reach

### More terminals and Linux

Foreman supports Ghostty, Orca, Herdr and Rex, all on macOS.

- A tmux integration covers Linux, iTerm, Terminal.app and any other terminal in one go.
- Linux also needs `foreman doctor`, the process checks and the screenshot adapters to work there. macOS app screenshots stay macOS only.

### More coding agents

Claude Code now sits in `src/agents/claude`, behind `src/agent.ts`.

- Codex and OpenCode each get a folder beside it.
- Each needs its own version of the permissions Foreman sets up for Claude Code, so workers and the orchestrator can run unattended.

### GitLab

Foreman uses `gh` for every PR, check and merge. GitLab support means putting that behind an integration, the way terminals are.

## Still to verify

- Usage-limit detection matches text inferred from other API errors, because no transcript had hit a real limit. It needs testing against one.

