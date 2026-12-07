# ADR-0042: The merge gate holds a task's PR when it changes files outside its owned paths, and holds it for Foreman's own calls and its worker's proposals only with autonomy.merging.holdCalls

## Status

Accepted

## Date

2026-12-07

## Context

ADR 40 held every task PR that had a call Foreman made or a decision its worker proposed, with no setting to lift it. With `autonomy.decisions` at "none", the user has told Foreman to decide and list its calls in the PR, so nearly every PR waited for them. The user asked for that hold to sit behind its own setting, off by default.

## Decision

The merge gate holds a task's PR when:

- the PR changes a file outside the task's owned paths, including paths added with `own`
- its changed files can't be listed

With `autonomy.merging.holdCalls` true, it also holds the PR when:

- Foreman recorded a call on the task, including a proposal it accepted or rejected without the user's answer
- the task's worker proposed a decision, whoever settled it
- those records can't be read

`holdCalls` defaults to false, whatever `autonomy.decisions` says. Without it, the calls and proposals are still listed in the PR for the user to read.

## Alternatives Considered

### Lift the hold only when autonomy.decisions is "none"

- Pros: No new setting.
- Cons: It ties when Foreman asks to when it merges, and the other levels would still hold every PR with a call.
- Rejected: The user asked for a setting of its own.

### Keep ADR 40

- Pros: A person reads every call before it merges.
- Cons: With `decisions` at "none", Foreman's merging stops in practice.
- Rejected: The user reversed it.

## Consequences

- By default, a PR whose task had calls or proposals merges like any other, and its PR lists them.
- A user who wants to read those first sets `holdCalls` to true.
