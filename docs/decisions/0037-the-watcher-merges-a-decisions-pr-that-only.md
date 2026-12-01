# ADR-0037: The watcher merges a decisions PR that only adds ADRs when the user lets Foreman merge low-risk PRs, so decisions don't wait on the user by hand

## Status

Accepted

## Date

2026-12-01

## Context

ADR 22 has the orchestrator open the decisions PR without asking, but left merging it to the user: the watcher only merges PRs from `foreman/<id>` branches. In the Strata repo, `autonomy.merging.maxRisk` is "medium", so Foreman merges approved task PRs, yet every decisions PR waited for the user though it only adds ADR files. Its title was also the whole decision, over 200 characters, and that title becomes the squash commit on main. The user wouldn't merge it until it was renamed.

## Decision

The watcher merges a decisions PR when `autonomy.merging.maxRisk` is "low" or above, every changed file is inside the decisions folder, its README or its superseded folder, the PR targets the base branch, and every check passes, or the repo has no CI (ADR 35), or `autonomy.merging.withoutChecks` is true. It respects `rules.protect` and the never list like a task PR. When any of that doesn't hold, the PR waits for the user, and the watcher says why in one line. The user made this call.

The decisions PR's title is a conventional commit of 60 characters or fewer: `docs: record ADR 206 on the scrub update rate` for one decision, `docs: record ADRs 206 to 209` for several. The full titles go in the description.

The orchestrator still never merges a PR itself. The watcher merges from Foreman's own process, as for task PRs (ADR 18).

## Alternatives Considered

### Leave every decisions PR to the user

- Pros: The user reads every ADR before it lands.
- Cons: Every run ends with a PR the user must merge by hand, even when they let Foreman merge task PRs.
- Rejected: An ADR-only PR is lower risk than the task PRs Foreman already merges.

### Merge it at any maxRisk, including "none"

- Pros: Decisions always land.
- Cons: "none" means the user merges every PR.
- Rejected: The user's merging setting covers decisions PRs too.

## Consequences

- With maxRisk "low" or above, accepted decisions reach main without the user, and the user reviews them from the task PRs that recorded them.
- ADR 22's line that automerge never merges the decisions PR no longer holds.
