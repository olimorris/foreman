# ADR-0040: The merge gate holds a task's PR when Foreman recorded a call on it, its worker proposed a decision or it changes files outside its owned paths, so a person reads those before they merge

## Status

Superseded by ADR 42.

## Date

2026-12-02

## Context

The user's trust roadmap asks that a PR with a call Foreman made for the user, a proposed decision or files outside its brief waits for a person. Foreman already records calls and proposals for each task, and each task has owned paths.

## Decision

The merge gate holds a task's PR when:

- Foreman recorded a call on the task, including a proposal it accepted or rejected without the user's answer
- the task's worker proposed a decision, whoever settled it
- the PR changes a file outside the task's owned paths

Anything that can't be read holds the PR. The holds apply to every task PR, with or without merge limits set, and no setting lifts them. The boundaries are the task's owned paths, including paths added with `own`. A rejection Foreman made itself is marked as decided by Foreman, as an acceptance already is.

## Alternatives Considered

### A setting to turn the holds off

- Pros: A user could let these PRs merge unattended.
- Cons: It removes the check the user asked for.
- Rejected: The request has no opt-out.

### New fields on the task

- Pros: One place to read.
- Cons: A second copy of what the ledgers already say.
- Rejected: The gate reads the existing records.

### Treat a task with no owned paths as unbounded

- Pros: Such a task's PR could merge.
- Cons: The worker hook already treats it as owning nothing.
- Rejected: Both should agree.

## Consequences

- A PR whose task involved any Foreman call or proposal always waits for the user, whatever `autonomy.merging.maxRisk` says.
- With `autonomy.decisions` at "none", Foreman makes more calls itself, so more PRs wait.
