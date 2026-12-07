# ADR-0041: Foreman merges a PR only when one merge gate allows it, and autonomy.merging.withoutChecks lets a repo with no required checks merge

## Status

Accepted

## Date

2026-12-07

## Context

ADR 38 made every PR in a repo with no required checks wait for the user and turned `autonomy.merging.withoutChecks` off. A repo with no CI, such as one whose GitHub Actions is off, then merged nothing, though the user had set `maxRisk` and `withoutChecks` to let Foreman merge. The user asked for the opt-out back.

## Decision

Every merge Foreman makes, of a task PR or a decisions PR, goes through one gate in src/merging/. It returns allow, or hold with a list of named reasons. It holds when:

- the base branch has no required status checks on GitHub, in rulesets or branch protection, unless `autonomy.merging.withoutChecks` is true
- a required check is missing from the PR
- any check is pending or failed
- GitHub's answer can't be read
- the baseline fails in a file the PR touches, or can't be read

`withoutChecks` defaults to false. It lifts only the hold for a base branch with no required checks. A failing check, an unreadable answer from GitHub, the baseline, risk above `maxRisk`, protected paths and breaking changes still hold the PR.

## Alternatives Considered

### Keep ADR 38 and require a check on GitHub

- Pros: Nothing merges without a check passing.
- Cons: A repo with no CI can't merge at all, whatever the user sets.
- Rejected: The user wants to choose this per repo.

### Default withoutChecks to true

- Pros: A repo with no CI merges without any setup.
- Cons: A repo that forgot to require its checks merges unchecked PRs without the user knowing.
- Rejected: The user opts in.

## Consequences

- A repo with `withoutChecks` true and no required checks merges approved PRs within `maxRisk`, with only the reviewer's judgement and the baseline as checks.
- `foreman up` and `foreman status` say nothing merges only when the base branch has no required checks and `withoutChecks` isn't true.
- An old `allowNoChecks` key points at `autonomy.merging.withoutChecks` again.
