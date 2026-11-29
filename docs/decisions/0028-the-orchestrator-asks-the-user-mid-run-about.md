# ADR-0028: The orchestrator asks the user mid-run about the calls the decisions level names and decides the rest itself, so the user sets how much waits for them

## Status

Superseded by ADR 31.

## Date

2026-11-29

## Context

ADR 24 had the orchestrator decide every mid-run question itself, with only money, lost work, merging or closing a PR, and never rules waiting for the user. The decisions level from ADR 27 lets the user choose how much more waits for them.

## Decision

The orchestrator asks the user mid-run about the calls the repo's decisions level names, and decides the rest itself.

- 0: it never asks, and lists its calls in the PR.
- 1, the default: it asks only when a call would reverse an accepted decision or touch a protected path.
- 2: it also asks about anything that changes what a person sees or uses, such as CLI output, config, UI or an API.
- 3: it asks about every call.

Money, lost work, merging or closing a PR, and never rules still wait for the user at every level, 0 included. When the orchestrator asks, it records the question with `ask`, and the task carries on with whatever the question doesn't block. A question has no timeout. Every call made without asking shows in the task's PR under Decisions. The session-start context states the level and its rule in words, and each brief shows the level in force. No plan or brief field sets a level.

## Alternatives Considered

### Keep ADR 24 as it is

- Pros: No change to how the orchestrator works.
- Cons: Levels 2 and 3 would contradict it.
- Rejected: The level has to decide what waits.

### An answer timeout that falls back to the orchestrator's own call

- Pros: A run never waits long on the user.
- Cons: It brings back answerMinutes, which ADR 24 removed, and lets a level 3 question go through unattended.
- Rejected: The user chose level 3 so that wouldn't happen.

### Stop the task while its question waits

- Pros: Nothing is built on a call the user may change.
- Cons: Work stops that the question doesn't affect.
- Rejected: The user wants work to carry on with whatever the question doesn't block.

## Consequences

- At the default level, a call that reverses a decision or touches a protected path now waits for the user, where ADR 24 had the orchestrator make it.
- The four kinds of question that always waited still wait.
