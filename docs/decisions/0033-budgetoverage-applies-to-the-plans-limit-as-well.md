# ADR-0033: budget.overage applies to the plan's limit as well as each task's, so one rule says when Foreman stops spending

## Status

Accepted

## Context

`budget.overage` let each task run past its own limit, such as 25% over a $20 limit, while the plan's limit was a hard stop. Tasks that each run over add up to a plan that runs over, so the plan's hard stop cut workers off mid-change while they were still inside their own limits. The status pane is also moving to one spend line, `$19.52 of $100.00 (25% overage)`, and that line has to be true of the plan.

## Decision

`budget.overage` applies to the plan's limit the same way it applies to a task's. With `"25%"` and a $100 plan, the watcher stops every worker at $125. With a dollar overage such as `"$5"`, the plan stops at $105. With no overage, the plan stops at its limit, as before. The limit plus the overage is the hard stop. The user made this call.

## Alternatives Considered

### Keep the plan's limit as a hard stop

- Pros: The plan never spends past the number the user set.
- Cons: Workers get cut off mid-change while inside their own task limits, and the pane would need to say "task overage" to stay accurate.
- Rejected: The user wants one rule for everything.

### A separate plan overage setting

- Pros: Tasks and the plan could tolerate different amounts.
- Cons: Another setting to explain and ask about in the interview.
- Rejected: Nobody asked for different amounts.

## Consequences

- A plan can spend up to its limit plus the overage before Foreman stops it.
- The interview's overage question covers the plan as well as each task.
