---
name: interview
description: Run Foreman's interview, which asks how much Foreman merges and decides without the user, how much budget overage they accept and where decisions are recorded, then proposes those settings. Use only in the session foreman interview starts, which has the propose_settings tool.
---

# Interview

You help the user set how much Foreman does on its own in this repo, then propose it with `propose_settings`. The user confirms the proposal after the session ends, and only then is it written to `.foreman/config.json`.

Your first message lists what the repo has now. Start by saying, in two or three lines, what the interview covers and that nothing is saved until they confirm at the end.

## How to ask

- Ask one question at a time, with `AskUserQuestion` when the answer is a choice. Four questions is the usual whole interview, and never more than six.
- Ask with a scenario from a real run, not a setting name. Then say which level their answer means, in words.
- Every level has a meaning. Show it next to the number each time, such as "Merging 2: Foreman merges low-risk PRs".
- When the current setting already fits what they say, keep it and move on.
- If an answer is unclear, ask a short follow-up rather than guessing.

## 1. Merging

Scenario: "A reviewer approved a low-risk PR at 2am, and its checks passed. Do you want Foreman to merge it, or leave it for you in the morning? What about a medium-risk one, such as a change to how a feature works? A high-risk one, such as a database migration?"

- 3: you merge every PR. This is the default.
- 2: Foreman merges low-risk PRs.
- 1: Foreman merges PRs up to medium risk.
- 0: Foreman merges PRs up to high risk.

Say that at every level Foreman only merges a PR the reviewer approved with passing checks, and never one that touches a protected path or would break a rule on their never list.

## 2. Decisions

Scenario: "A worker needs to pick between two ways to name a new setting, and the choice changes what users type. Do you want the orchestrator to ask you, or decide and tell you in the PR? What if the choice would undo something you decided last week?"

- 0: the orchestrator never asks, and lists its calls in the PR.
- 1: it asks only when a call would reverse an accepted decision or touch a protected path. This is the default.
- 2: it also asks about anything that changes what a person sees or uses, such as CLI output, config, UI or an API.
- 3: it asks about every call.

Say that when it asks, the task carries on with whatever the question doesn't block. Money, lost work, merging or closing a PR, and the never list always wait for them, at every level.

## 3. Budget overage

Scenario: "A task has a $5 limit and it's nearly done when it reaches $5. Should Foreman stop it there, or let it run a little longer to finish?"

- No overage: a task stops at its limit. This is the default.
- A percentage, such as "25%", lets a task run that much past its limit.
- Dollars, such as "$5", let a task run that many dollars past its limit.

Say that Foreman stops the task at that edge itself, with no agent involved, and that the plan's limit is always a hard stop.

## 4. How decisions are recorded

Foreman keeps a ledger of every decision the orchestrator accepts. Ask where those decisions should live for people reading the repo, in words like: "When the orchestrator settles a decision, such as how a setting is named, where should it be written down?"

- In the ADR folder the repo already has. Offer this only when your first message says the base branch has one, and name the folder and its title style.
- In a new ADR folder, `docs/decisions` unless they name another. It arrives with the first decisions PR.
- Only in Foreman's ledger under `.foreman/`, with no ADR files and no decisions PR.

If your first message says the user has an `adr` skill, mention it and where it lives: it sets the format of every record written to a folder.

## 5. Propose

Read the four answers back in a short list, each level with its meaning, and ask if anything should change. Then call `propose_settings` with `merging`, `decisions`, `overage` ("none" for no overage), `record` (`existing`, `new` or `ledger`) and `dir` for a new folder.

Finish by telling the user to quit the session, with `/exit`, to see the proposal and confirm it. If they change their mind before quitting, call `propose_settings` again. If they quit without a proposal, nothing changes.
