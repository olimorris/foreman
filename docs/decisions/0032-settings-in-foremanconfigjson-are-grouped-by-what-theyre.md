# ADR-0032: Settings in .foreman/config.json are grouped by what they're for, so each setting has one obvious place

## Status

Accepted

## Date

2026-11-29

## Context

`.foreman/config.json` had grown into a flat list of more than twenty keys, with rules, models, worker settings, tests and budget mixed together. The `adr` key mixed whether a repo records decisions in files with the format it writes them in. No one else uses Foreman yet.

## Decision

Settings in `.foreman/config.json` are grouped by what they're for:

- `models`: orchestrator, worker and reviewer, which were orchestratorModel, workerModel and reviewerModel.
- `workers`: max, stallMinutes and stack, which were maxWorkers, stallMinutes and stackTasks.
- `rules`: never, always, protect and breaking.
- `checkIns`: merging, decisions and allowNoChecks, which was automerge.allowNoChecks.
- `budget`: perTask, plan, overage and prices.
- `tests`: command and minutes, which were test and testMinutes.
- `decisions`: record, which is "adr" or "ledger", and adr, which holds the ADR convention only when record is "adr". "ledger" replaces `"adr": false` from ADR 29, with the same meaning.
- `screenshots`: inPRs, which was prScreenshots, beside the existing screenshot settings.

Old top-level keys aren't read. `foreman doctor`, `foreman up`, `foreman status` and the status pane print one line per old key, naming its new place. Saving a setting merges one level into its group, so one write never drops the group's other settings.

## Alternatives Considered

### Keep reading the old keys

- Pros: Existing configs keep working.
- Cons: Two places for every setting.
- Rejected: No one else uses Foreman yet, and the user said old keys don't need to keep working.

### Rewrite the file into the new shape automatically

- Pros: Nothing for the user to do.
- Cons: Foreman would edit a file only the user edits.
- Rejected: A line naming each old key's new place is enough.

### A different name than adr inside decisions

- Pros: Less jargon.
- Cons: ADR is the common name for these records.
- Rejected: record "adr" or "ledger" says plainly where decisions go.

## Consequences

- A config with old keys needs moving by hand, and Foreman names each one.
