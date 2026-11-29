# ADR-0027: Check-in levels in .foreman/config.json decide how much Foreman does without the user, and no Foreman session can edit that file, so no agent raises its own autonomy or budget

## Status

Accepted

## Date

2026-11-29

## Context

Automerge was a per-plan switch the orchestrator turned on when the user said something like "feel free to merge" (ADR 7), with a risk limit in `automerge.maxRisk` (ADR 19). The orchestrator could also raise budgets with `set_budget`, and it could edit `.foreman/config.json`. The user wants the limits on Foreman's autonomy to be deterministic, so no agent can raise its own autonomy or budget.

## Decision

Check-in levels in `.foreman/config.json` decide how much Foreman does without the user. `checkIns.merging` and `checkIns.decisions` each run from 0 to 3, and default to 3 and 1.

At merging 3, the user merges every PR. At 2, 1 and 0, Foreman merges approved task PRs at or below low, medium and high risk. The other guards hold at every level: the reviewer's approval, passing checks or `allowNoChecks` (ADR 17), protected paths (ADR 21), the never list, and task branches only.

`budget.overage`, such as "25%" or "$5", lets a task run past its limit by that much. The plan's limit stays a hard stop.

Only the user changes these settings, with the foreman CLI or by editing the file. The before-call hook refuses any edit to `.foreman/config.json` from the orchestrator, a worker or the reviewer, whether by an edit tool or by a shell command that writes to it. The orchestrator has no `set_budget`, `automerge` or level tool. Settings the orchestrator used to write, like `testMinutes` and `screenshots`, become ones it asks the user to add. Foreman's own tools that save config in code, such as baseline's test command and `adr detect`, still work.

## Alternatives Considered

### Keep the automerge switch per plan

- Pros: Merging can be turned on for one run.
- Cons: The orchestrator turns it on from a chat phrase.
- Rejected: Merging must not depend on how an agent reads a sentence.

### Let the orchestrator set a stricter level for one plan or task

- Pros: Caution can vary by day or by feature.
- Cons: The orchestrator would write the levels.
- Rejected: The user ruled that no agent touches the levels.

### Guard only the check-in and budget keys

- Pros: The orchestrator could keep writing other settings.
- Cons: Telling which keys a shell write touches can't be done reliably.
- Rejected: The hook guards the whole file.

## Consequences

- A project with no check-ins behaves as before: the user merges, and the orchestrator asks only about calls that reverse a decision or touch a protected path.
- `foreman automerge` and `automerge.maxRisk` go away.
- The orchestrator asks the user to add settings it used to write itself.
