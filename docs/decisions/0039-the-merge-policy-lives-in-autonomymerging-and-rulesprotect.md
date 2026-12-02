# ADR-0039: The merge policy lives in autonomy.merging and rules.protect, and with any limit set one hold names every rule that fired, so each merging setting has one place

## Status

Accepted

## Date

2026-12-02

## Context

The user's trust roadmap asks for merge rules evaluated in code, and proposed a top-level `merge` block. ADRs 32 and 34 group settings so each has one obvious place, and `autonomy.merging.maxRisk` and `rules.protect` already cover two of the rules.

## Decision

`maxLines`, `maxFiles`, `maxRounds`, `requireTests` and `categories` join `maxRisk` in `autonomy.merging`. `rules.protect` stays the protected paths. The gate in src/merging/ (the decision that superseded ADR 35) checks them in code.

With none of the five set, a PR above `maxRisk`, on a protected path or marked breaking keeps its own line, as ADRs 21 and 31 say. With any set, those become gate reasons, and the watcher sends one held line that names every rule. Nothing that held before merges. A limit that can't be read counts as `maxRisk` "none". A task's category is one lowercase word, and a missing one holds when `categories` is set. The decisions PR has no task, so only ADR 37's checks, `rules.protect` and the gate's checks apply to it.

## Alternatives Considered

### A separate top-level merge block

- Pros: It matches the roadmap's sketch.
- Cons: A second place for merging settings.
- Rejected: ADRs 32 and 34 keep one place for each setting.

### Keep the separate lines with limits set

- Pros: The orchestrator's lines don't change.
- Cons: The watcher sends only the first, which hides the other rules.
- Rejected: A hold names every rule that fired.

### Move those rules into the gate for everyone

- Pros: One code path.
- Cons: A config with no limits would behave differently.
- Rejected: It must behave as it did before.

## Consequences

- A user can see every reason a PR waits in one place.
- `foreman up` and `foreman status` print the policy when any limit is set.
