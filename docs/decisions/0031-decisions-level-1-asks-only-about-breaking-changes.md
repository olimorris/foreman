# ADR-0031: Decisions level 1 asks only about breaking changes and protected paths, and Foreman never merges a breaking PR, so users' setups never break unattended

## Status

Accepted

## Date

2026-11-29

## Context

ADR 28 has decisions level 1 ask the user when a call would reverse an accepted decision or touch a protected path. The user is happy for Foreman to do everything as long as it doesn't break a user's setup or make them change a config. What counts as breaking varies by project: Foreman follows semantic versioning for its own API.

## Decision

Decisions level 1 asks the user only when a call would make a breaking change or touch a protected path. Foreman never merges a PR the reviewer marks breaking, at any merging level.

`foreman interview` asks how the project defines a breaking change and saves it as `breaking: { means, surface }` in `.foreman/config.json`, under the same guard as the rest of the file. Without one, a change is breaking when a user's existing setup stops working or needs changing. A change that keeps the old way working, such as still reading an old setting and printing a line that points at the new one, isn't breaking. The orchestrator takes that route whenever one exists and lists it in the PR, and asks only when none exists.

The reviewer's verdict gains `breaking` and `breaking_note`. The PR says under Risk whether it's breaking. Automerge holds a breaking PR at every merging level, as it does a protected path, and wakes the orchestrator once per PR with `breaking T1 #41: <reason>`. Levels 0, 2 and 3, and the four kinds of question that always wait, are as ADR 28 says.

## Alternatives Considered

### Keep reversals at level 1 alongside breaking changes

- Pros: More calls reach the user.
- Cons: The user said level 1 should be about breaking changes instead.
- Rejected: A reversal that keeps users' setups working is a call the orchestrator can make and list in the PR.

### One Foreman-wide definition of breaking

- Pros: Nothing to ask.
- Cons: Each repo defines breaking differently.
- Rejected: The interview asks each project.

### Treat a verdict with no breaking field as breaking

- Pros: Errs on the safe side.
- Cons: It would hold every PR approved before this change.
- Rejected: Such a PR says "not judged" in its packet instead.

## Consequences

- Reversing an accepted decision no longer waits for the user at level 1.
- A breaking PR always waits for the user to merge it.
