# ADR-0025: The user's always rules live in .foreman/config.json next to the never list, so every session follows them without committing them to the repo

## Status

Accepted

## Context

The user wants standing rules for a repo, such as "always fix a broken test, but get another worker to do it", that hold in every session of a run and stay out of the repo. Foreman already has the never list in .foreman/config.json (ADR-0008) for things it must never do. Asked where such a rule should live, the user said: "This is a rule so config.json".

## Decision

The user's rules for what Foreman always does in a repo live in an always list in .foreman/config.json, one plain sentence each. They reach the orchestrator's session-start context, every brief and the reviewer the same way the never list does. Where an always rule and a never rule disagree, the never rule wins.

## Alternatives Considered

### A skill in .foreman/skills

- Pros: No code change, and it's already gitignored.
- Cons: A skill only loads when its description matches what the session is doing.
- Rejected: A rule has to be in front of every session all the time.

### Notes

- Pros: Already reach every worker.
- Cons: Notes record facts about the setup, not rules, and the orchestrator doesn't get them at start.
- Rejected: Mixing rules into notes blurs both.

### One list with never and always prefixes

- Pros: One key in the config.
- Cons: The never list's meaning, stop rather than act, gets harder to read.
- Rejected: Two lists keep each meaning plain.

## Consequences

- Every session in a run follows the user's always rules, and the repo doesn't hold them.
- An always rule that collides with a never rule doesn't run.
