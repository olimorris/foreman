# ADR-0038: Foreman merges a PR only when one merge gate allows it, and a PR without passing required checks waits for the user, so nothing unchecked merges unattended

## Status

Superseded by ADR 41.

## Date

2026-12-02

## Context

ADR 35 let a repo with no CI merge an approved PR within `autonomy.merging.maxRisk` without any check, and ADR 17 before it let a repo opt in with a setting that is now `autonomy.merging.withoutChecks`. On such a repo the only gate was one reviewer's judgement. The user's trust roadmap asks Foreman to default to no, so this reverses both.

## Decision

Every merge Foreman makes, of a task PR or a decisions PR, goes through one gate in src/merging/. It returns allow, or hold with a list of named reasons. It holds when:

- the base branch has no required status checks on GitHub, in rulesets or branch protection
- a required check is missing from the PR
- any check is pending or failed
- GitHub's answer can't be read
- the baseline fails in a file the PR touches, or can't be read

`autonomy.merging.withoutChecks` stops having an effect. Foreman still reads it and prints a line saying so, so no config breaks. This also replaces ADR 37's clause that lets a decisions PR merge in a repo with no CI or with `withoutChecks` on.

## Alternatives Considered

### Keep withoutChecks as an opt-out

- Pros: A repo with no CI could still merge unattended.
- Cons: It leaves the hole open.
- Rejected: The user asked that a PR with no checks never merges unattended.

### Treat a workflow file or past checks as enough

- Pros: No GitHub settings to change.
- Cons: GitHub doesn't enforce them, so a check can go missing without anyone noticing.
- Rejected: Only a required check says what has to pass.

### Hold only in repos with CI

- Pros: Repos with no CI keep merging.
- Cons: It is what ADR 35 already does.
- Rejected: This is the behaviour being reversed.

## Consequences

- A repo with no required checks never merges a PR without the user. `foreman up` and `foreman status` say so when `autonomy.merging.maxRisk` isn't "none".
- Held PRs stay open under "Needs you" with their reasons.
