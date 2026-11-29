# ADR-0029: "adr": false keeps a repo's decisions only in Foreman's ledger, with no ADR folder or decisions PR, so the user's answer in the interview holds

## Status

Superseded by ADR 32.

## Date

2026-11-29

## Context

`foreman interview` asks how the project records decisions, and one answer is "only in Foreman's own ledger, with no decisions PR". The answer goes into the `adr` setting in `.foreman/config.json`. Today that setting is either an ADR convention or missing, and missing means the user hasn't been asked yet, so the decide skill runs `adr detect` and offers to start a folder.

## Decision

`"adr": false` means the repo keeps its decisions only in Foreman's ledger under `.foreman/decisions`. It has no ADR folder and no decisions PR. While it's set, the `adr` tool's detect, init and write refuse, with a line saying the user keeps decisions in the ledger, so the orchestrator never overrides the choice. The decide skill skips setting up a folder and never opens a decisions PR.

## Alternatives Considered

### A separate key, such as decisionsRecord: "ledger"

- Pros: Says what it means in its name.
- Cons: Two keys could disagree.
- Rejected: The answer belongs in the `adr` setting.

### A placeholder convention with an empty folder

- Pros: Keeps `adr` an object.
- Cons: Every reader of `adr.dir` would need a special case.
- Rejected: `false` says "no ADR convention, on purpose" plainly.

## Consequences

- A missing `adr` setting still means the user hasn't been asked.
- Code that reads `adr` handles `false`.
