# ADR-0024: The orchestrator decides mid-run questions itself and lists its calls in the task's PR, so a run only waits on the user for money, lost work, merging and never rules

## Status

Superseded by ADR 28.

## Context

The user sets the goal and talks it through with the orchestrator during intake. Mid-run, the orchestrator still stopped to ask about decisions that affected several tasks: it recorded the question with ask, asked the user, and went ahead with its own call after answerMinutes (30 by default). Workers' blocked and needs-decision questions went the same way. The user wants a run that doesn't stop on questions Foreman can answer, and wants to see Foreman's calls in the PR they approve. Approving the PR is agreeing.

## Decision

The orchestrator decides every mid-run question itself. It accepts or rejects cross-cutting proposals right away, and answers a worker's blocked or needs-decision question with send, passing the call in send's call argument. Foreman records each call against the task, and deliver lists it in that PR's "Decisions" section. A user who disagrees comments on the PR, and the decide skill's PR-comment flow handles it.

Only four kinds of question still wait for the user: money, lost work, merging, and a proposal that would break one of the user's never rules (ADR-0008). ask records only those. Its call is optional and it never times out. answer records only the user's answer, and by_foreman goes away. answerMinutes, its default and the watcher's unanswered line are removed.

## Alternatives Considered

### Keep answerMinutes with a default of 0

- Pros: No change to config or the watcher.
- Cons: Dead config and dead watcher code for a timeout nobody uses.
- Rejected: Removing it says plainly that mid-run questions don't wait.

### A separate call tool

- Pros: Records calls apart from messages.
- Cons: Two steps the orchestrator could forget, when the call always goes to the worker anyway.
- Rejected: send's call argument does both in one step.

### Drop ask entirely

- Pros: One less tool.
- Cons: status and the run summary would lose the questions that really do wait on the user.
- Rejected: Those four kinds of question still need a record.

## Consequences

- A run never waits on the user except for money, lost work, merging and never-rule questions.
- Every call Foreman makes for a task shows in that task's PR, so the user reviews them all in one place.
- A decision Foreman accepted can still be overruled from the PR until it lands in the decisions PR.
- status lists waiting questions without a countdown, and the ledger's "Decided by" line no longer mentions a timeout.
