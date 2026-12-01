# ADR-0036: Foreman checks a task's owned paths against its coding agent's own permission rules before the worker starts, so no worker sits at a prompt the user didn't expect

## Status

Accepted

## Date

2026-12-01

## Context

A coding agent can have its own permission rules that make a session ask before an edit, or refuse it outright, whatever Foreman allows. In the Strata repo, Claude Code's .claude/settings.local.json had `Edit(project.yml)` under `permissions.ask`. Workers in .foreman/worktrees/<id> load the same settings, so a worker given project.yml sat at a permission prompt for 40 minutes, and restarting it didn't help. In Claude Code, deny beats ask and ask beats allow, so Foreman can't grant its way past either rule. The user only found out when the worker was already stuck.

## Decision

When Foreman gives a task paths, through `spawn`, `next` or `own`, it asks the task's coding agent which of those paths a worker will be asked about or refused, and warns before the worker starts:

- A path matching an ask rule shows in the tool's result, naming the path, the rule and the file it came from. The orchestrator asks the user straight away, and the task shows under "Needs you" in `status` and the pane until it finishes or the user deals with it.
- A path matching a deny rule means the worker can never edit it, so the orchestrator gives that change to the user or drops it.
- Foreman never changes or suggests changes to the user's permission settings. Naming the rule is enough.

The check sits behind the coding-agent interface (ADR 26), because where the rules live and how paths match them differ for each agent. Claude Code's implementation lives in src/agents/claude/: it reads Edit and Write rules from ~/.claude/settings.json and the repo's .claude/settings.json and .claude/settings.local.json, and matches paths the way Claude Code does. Every coding agent Foreman adds, such as OpenCode or Codex, must implement the same check against its own permission rules, or say it has none.

## Alternatives Considered

### Keep the check in Foreman's core

- Pros: One place to read.
- Cons: It would read Claude Code's settings files directly, so other agents would silently get Claude Code's rules or none.
- Rejected: Permission rules belong to each coding agent.

### Grant the paths with an allow rule at launch

- Pros: Nothing for the user to answer.
- Cons: In Claude Code, ask and deny rules beat allow rules.
- Rejected: It doesn't work, and it would override the user's own choice.

### Only report the block once the worker hits the prompt

- Pros: No new check.
- Cons: The worker waits at a prompt until the user happens to notice.
- Rejected: That's what happened in Strata.

## Consequences

- Adding a coding agent means implementing its permission check, or saying it has none.
- Claude Code's matching rules are recorded in src/agents/claude/README.md, so the check can be kept in step with Claude Code.
