# ADR-0023: Every PR's AI Usage line says "AI made this PR.", so it never names the wrong person as the one who merges

## Status

Accepted

## Context

Every PR Foreman opens has an "AI Usage" section. Its first sentence said who merges the PR, worked out at delivery time from automerge, the risk level and the protected paths. That sentence could be wrong. With automerge on, in a repo with no CI, the PR said "Foreman merges it once its checks pass", but automerge waits on a PR with no checks (ADR-0017) and the user merges it. The user asked for a line that can't get this wrong.

## Decision

The AI Usage section's first sentence is always "AI made this PR." It doesn't say who merges. The rest of the section, the tools and models line and the review line, stays as it was.

## Alternatives Considered

### Keep the computed sentence and add more cases

- Pros: The PR tells the reader who merges it.
- Cons: Delivery would have to mirror every rule the watcher uses, such as missing checks and allowNoChecks, and would still miss cases it can't foresee at delivery time.
- Rejected: A sentence that names who merges can go stale. One that doesn't can't.

### A fixed line saying a person merges it (ADR-0004's rejected option)

- Pros: Short and fixed.
- Cons: False with automerge on.
- Rejected: "AI made this PR." makes no claim about who merges, so it stays true.

## Consequences

- Every PR's AI Usage section starts with "AI made this PR.", whatever automerge, risk or protected paths say.
- foremanMerges goes away, and delivery no longer gathers the risk level or changed files for that sentence.
- Who merges a PR shows in foreman status and the pane, through the merge outlook, rather than in the PR body.
