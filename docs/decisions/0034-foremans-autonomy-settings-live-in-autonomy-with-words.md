# ADR-0034: Foreman's autonomy settings live in autonomy, with words for levels, so no one reads them as code check-ins or CI checks

## Status

Accepted

## Date

2026-11-30

## Context

ADR 27 put the limits on how much Foreman does without the user in `checkIns.merging` and `checkIns.decisions`, each a number from 0 to 3, and ADR 32 moved `automerge.allowNoChecks` into the same group as `checkIns.allowNoChecks`. Three things went wrong with that shape. "Check-in" reads like checking in code. It sat next to `allowNoChecks`, where "checks" means CI checks, so one group used "check" for two things. And `"merging": 2` means nothing until you look up what 2 is.

## Decision

The group is called `autonomy`, and its levels are words:

- `autonomy.merging.maxRisk` is the riskiest PR Foreman merges by itself: "none" (was 3, and the default, where the user merges every PR), "low" (was 2), "medium" (was 1) or "high" (was 0).
- `autonomy.merging.withoutChecks` replaces `checkIns.allowNoChecks`, with the same meaning and default, false.
- `autonomy.decisions` is what the orchestrator asks the user about: "none" (was 0), "breaking" (was 1, and the default: a breaking change or a protected path), "visible" (was 2: also reversing an accepted decision and anything that changes what a person sees or uses) or "all" (was 3: every call).

Every behaviour stays as ADR 27 describes it. This replaces the `checkIns` part of ADR 32. The top-level `decisions` group, which says where decisions are written down, keeps its name.

Old `checkIns` keys aren't read, as with ADR 32's other moved keys. `foreman doctor`, `foreman up`, `foreman status` and the status pane print a line for each one, naming the new key and the word for the old number. Foreman never rewrites the file.

## Alternatives Considered

### Keep the numbers and rename only the group

- Pros: A smaller change.
- Cons: `"merging": 2` still needs a lookup.
- Rejected: Words say what each level does.

### Keep reading checkIns

- Pros: Existing configs keep working.
- Cons: Two names for every setting.
- Rejected: Foreman is in alpha, and the user said old keys don't need to keep working.

## Consequences

- A config with `checkIns` needs moving by hand, and Foreman names each key's new place and value.
- "Autonomy level" becomes the glossary term, reversing the earlier call that kept it off.
