# Foreman

Foreman runs a backlog of coding work overnight. One Claude Code session plans it, others build it in parallel, and a third kind reviews it, so you wake up to PRs ready to read.

## Language

### Who does the work

**Foreman**:
The whole tool: the CLI, the Claude Code plugin, the watcher and the hooks. Say "Foreman" for what happens in code whatever the agents decide.
_Avoid_: the system, the harness

**Orchestrator**:
The one Claude Code session you talk to. It plans the work, starts workers and answers their questions.
_Avoid_: foreman (for the session), lead, manager, main agent

**Worker**:
A Claude Code session that builds one task in its own worktree.
_Avoid_: agent, subagent, builder, coder

**Reviewer**:
A read-only Claude Code session that checks a worker's finished change before its PR opens.
_Avoid_: checker, critic, QA

**Coding agent**:
The tool a session runs in, such as Claude Code. One coding agent runs every session in a repo.
_Avoid_: agent (on its own), model, harness

**Worker number**:
The label a running worker shows, W1 to the worker limit. A finished task hands its number to the next one.
_Avoid_: worker ID, slot number

**Slot**:
Room for one more running worker under the worker limit.
_Avoid_: seat, lane

### The work

**Backlog**:
The list of work you hand the orchestrator, usually a Markdown file.
_Avoid_: todo list, issues, tickets

**Plan**:
The orchestrator's breakdown of a backlog into tasks, with their order, what's out of scope and the calls it made while planning.
_Avoid_: roadmap, schedule, run

**Task**:
One unit of work in a plan, built by one worker and delivered as one PR. Known by its ID, like T1.
_Avoid_: job, ticket, item, story

**Out of scope**:
A backlog item the plan leaves out, with the reason.
_Avoid_: cut, dropped item, descoped

**Brief**:
The instructions a worker starts with: its task, owned paths, rules, notes and accepted decisions.
_Avoid_: prompt, spec, ticket

**Owned paths**:
The files and folders a task may edit.
_Avoid_: scope, allowed files

**Stacked task**:
A task that starts on top of another task's approved, open PR instead of waiting for it to merge.
_Avoid_: dependent branch, chained task

**Note**:
A known problem about the repo's setup, like a test that hangs, that every worker is told about.
_Avoid_: gotcha, tip, learning

### Choices

**Question**:
Something a worker asks before it can carry on.
_Avoid_: query, blocker

**Call**:
The orchestrator's answer to a question, or a choice it made while planning.
_Avoid_: ruling, answer, judgment

**Decision**:
A lasting choice about how the repo works, proposed during a run and, once accepted, added to your ADR folder.
_Avoid_: call (for a lasting choice), ADR (before it's written)

**Rules**:
Your `never` and `always` lists, under `rules` in `.foreman/config.json`: plain sentences every session follows in this repo. `never` wins where they disagree.
_Avoid_: guardrails, policies, constraints

### Review and delivery

**Review round**:
One pass of the reviewer over a change. A change gets at most two rounds before the orchestrator asks you.
_Avoid_: iteration, attempt

**Verdict**:
The reviewer's result for a round: approve, or send back with issues.
_Avoid_: outcome, review result

**Risk**:
The reviewer's rating of what could go wrong if the PR merges: low, medium or high.
_Avoid_: severity, confidence

**Summary**:
The report you read in the morning: PRs in review order, test steps, risk, unfinished tasks and the calls Foreman made.
_Avoid_: report, digest, recap

**Review order**:
The order the summary lists PRs in, so you read the ones others depend on first.
_Avoid_: priority, merge order

**Baseline**:
A run of your tests on the base branch, to learn what already fails before any worker starts.
_Avoid_: health check, pre-check

**Together check**:
A run of your tests with every open task PR merged at once, to catch conflicts between them.
_Avoid_: integration test, merge test

**Autonomy level**:
How much Foreman does without asking you in one area, set in `autonomy`. For merging it's the riskiest PR Foreman merges itself, from "none" to "high". For decisions it's which calls the orchestrator asks you about, from "none" to "all". Only you set it. Not the same as the `decisions` group, which says where decisions are written down.
_Avoid_: check-in level, trust level, automerge (for merging)

**Automerge**:
Foreman merging approved task PRs itself, within `autonomy.merging.maxRisk`, once the merge gate allows it, away from protected paths and never a breaking change.
_Avoid_: auto-merge, autoland

**Merge gate**:
The check every PR passes before Foreman merges it. It allows the PR, or holds it with its reasons, such as a required check that hasn't run, a call Foreman made or a file outside the task's owned paths. A held PR waits for you.
_Avoid_: merge check

**Merge policy**:
Your limits on what the merge gate allows, under `autonomy.merging` and `rules.protect`: how risky, how big, which paths, how many review rounds, whether tests changed and which categories.
_Avoid_: merge rules, merge limits

**Category**:
The kind of change a task makes, as one word like docs or refactor. The orchestrator gives it in the plan, and your merge policy can limit merging to some.
_Avoid_: type, label, tag

**Required check**:
A status check GitHub requires on the base branch, in its rulesets or branch protection. A check that runs without being required isn't one.
_Avoid_: CI (for the check itself), mandatory check

**Overage**:
How far a task may run past its budget limit before Foreman stops it, as a percentage or in dollars. The plan's limit has none.
_Avoid_: grace, buffer, tolerance

**Protected path**:
A file pattern whose PRs Foreman always leaves to you to merge.
_Avoid_: locked path, guarded file

**Breaking change**:
A change that, by your project's own definition, stops a user's existing setup working or makes them change it, such as removing a CLI flag or renaming a config key with no fallback. A change that keeps the old way working isn't one. Foreman never merges a PR the reviewer marks breaking.
_Avoid_: incompatible change, regression

**Public surface**:
The parts of your project other people rely on, such as CLI commands and flags, config keys, MCP tool names or an HTTP API. A breaking change is judged against it.
_Avoid_: public API (when it covers more than an API), contract

### While it runs

**Watcher**:
The part of Foreman that keeps watch during a run: it enforces budgets, restarts hung workers and waits out usage limits.
_Avoid_: daemon, monitor

**Budget**:
A spend limit in dollars, per task or for the whole plan.
_Avoid_: cap, quota

**Usage limit**:
The Claude account's limit on use. Foreman pauses workers until it resets.
_Avoid_: rate limit, quota

**Hung worker**:
A worker with no reply and no activity for longer than the stall time. Foreman nudges it, then restarts it.
_Avoid_: stuck, frozen, stalled worker

**Blocked**:
A task whose worker can't carry on without something from you.
_Avoid_: stuck, waiting

**Permission block**:
A Claude Code permission prompt or refusal that stopped a session.
_Avoid_: permission error

**Halt**:
The user's off switch for a run, from `foreman halt`. It stops every session and keeps merging off until the user runs `foreman halt --off`, even after `foreman up`.
_Avoid_: kill switch, emergency stop, pause

**Status pane**:
The live view beside the orchestrator that shows what needs you, who's working and what's ready to merge.
_Avoid_: dashboard, sidebar, monitor
