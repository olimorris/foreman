# ADR-0035: A repo with no CI merges approved PRs within maxRisk without waiting for checks, so autonomy.merging.maxRisk alone says whether Foreman merges

## Status

Superseded by ADR 38.

## Date

2026-11-30

## Context

ADR 17 made a task PR with no checks wait for the user unless the repo opted in, now with `autonomy.merging.withoutChecks`. `foreman interview` never asks about that setting and it defaults to false, so in a new repo with no CI, every approved PR waited for the user even though `autonomy.merging.maxRisk` said Foreman could merge it.

## Decision

In a repo with no CI, an approved task PR within `autonomy.merging.maxRisk` merges without waiting for checks. The user made this call: if they're comfortable with Foreman merging, it merges. `maxRisk` is the only setting that says whether Foreman merges. In a repo that has CI, a PR with no checks still waits unless `autonomy.merging.withoutChecks` is true, since there a missing check means CI didn't run.

Every other guard still holds: the reviewer's approval, `maxRisk`, protected paths, breaking changes, the never list, and task branches only.

## Alternatives Considered

### The interview asks about merging without checks

- Pros: The user chooses per repo.
- Cons: Another question, and the answer is already given by `maxRisk`.
- Rejected: The user said that being comfortable with merging is enough.

### Default withoutChecks to true everywhere

- Pros: One setting, no detection.
- Cons: A repo with CI whose checks failed to start would merge unchecked code.
- Rejected: Only repos with no CI should skip the wait.

## Consequences

- A PR in a repo with no CI merges on the reviewer's approval alone, so nothing else runs the tests before it reaches main.
- The no-checks hold only happens in repos that have CI.
