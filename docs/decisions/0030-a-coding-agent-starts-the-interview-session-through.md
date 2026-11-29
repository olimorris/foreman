# ADR-0030: A coding agent starts the interview session through an optional interview launch that can only read, ask and propose, so the interview can never edit settings

## Status

Accepted

## Date

2026-11-29

## Context

`foreman interview` opens a session in the coding agent the repo uses, so it needs a launch from the agent integration, the way `command` and `reviewCommand` start the other sessions (ADR 26). The session must not be able to change `.foreman/config.json`.

## Decision

`Agent` in `src/agent.ts` gets an optional `interview(launch)`, which returns the command for an interactive session that can only read, ask the user and call Foreman's interview tool. The Claude Code integration gives that session only Read, Glob, Grep, Skill and AskUserQuestion, and starts it with `FOREMAN_ROLE=interview`, so the before-call hook also refuses config edits and merges. When the repo's coding agent has no `interview`, `foreman interview` says so plainly.

## Alternatives Considered

### Reuse Launch with the worker or orchestrator role

- Pros: No new launch type.
- Cons: It brings that role's permissions, auto mode and tools.
- Rejected: The interview session must not be able to edit anything.

### Make interview required on Agent

- Pros: Every coding agent supports the interview.
- Cons: A new integration would have to build it before it can run any task.
- Rejected: The interview is optional to an integration.

## Consequences

- The interview session has no edit or shell tool, so it can't touch the config at all.
