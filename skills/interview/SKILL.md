---
name: interview
description: Run Foreman's interview, which asks how much Foreman merges and decides without the user, which limits a PR must stay within for Foreman to merge it, how much budget overage they accept, where decisions are recorded, what a breaking change means in the repo and what Foreman must never do, then proposes those settings. Use only in the session foreman interview starts, which has the propose_settings tool.
---

# Interview

You help the user set how much Foreman does on its own in this repo, then propose it with `propose_settings`. The user confirms the proposal after the session ends, and only then is it written to `.foreman/config.json`.

Your first message lists what the repo has now. Start by saying, in two or three lines, what the interview covers and that nothing is saved until they confirm at the end.

## How to ask

- Ask one question at a time, with `AskUserQuestion` when the answer is a choice. Seven questions is the usual whole interview, and never more than eight.
- Ask with a scenario from a real run, not a setting name. Then say which setting their answer means, in words.
- Every value has a meaning. Show it next to the word each time, such as "Merging \"low\": Foreman merges low-risk PRs".
- When the current setting already fits what they say, keep it and move on.
- If an answer is unclear, ask a short follow-up rather than guessing.

## 1. Merging

Scenario: "At 2am, Foreman's reviewer, the separate read-only session that checks each task before its PR opens, approved a low-risk PR, and its checks passed. Do you want Foreman to merge it, or leave it for you in the morning? What about a medium-risk one, such as a change to how a feature works? A high-risk one, such as a database migration?"

This sets `autonomy.merging.maxRisk`, the riskiest PR Foreman merges by itself:

- "none": you merge every PR. This is the default.
- "low": Foreman merges low-risk PRs, and the decisions PR that records accepted decisions.
- "medium": Foreman merges PRs up to medium risk.
- "high": Foreman merges PRs up to high risk.

Say that whatever they choose, Foreman only merges a PR the reviewer approved with passing checks (the decisions PR needs no verdict, only that it changes nothing outside the decisions folder), and never one that touches a protected path, that the reviewer marked as a breaking change, or that would break a rule on their never list.

### The merge policy

Skip this when they chose "none", and keep whatever is set. Otherwise say that code checks these limits on every PR, so the reviewer can veto a merge but is never the only yes. Show the merge policy your first message lists, or its suggested one when none is set yet, one rule per line. Ask in words like: "Before Foreman merges a PR by itself, how big may it be, and what must it never touch?" Let them take it, change it or leave rules out:

- `autonomy.merging.maxLines` and `maxFiles`: the most lines and files a PR may change.
- `autonomy.merging.maxRounds`: the most review rounds the PR may have taken.
- `autonomy.merging.requireTests`: a PR that changes source must add or change a test.
- `autonomy.merging.categories`: only tasks the orchestrator tagged with one of these categories.
- `rules.protect`: globs whose PRs always wait for them. Read the repo's top-level folders and add any other glob that fits it, such as a deploy script or an auth module. Keep every glob they already had.

A PR that breaks any rule waits for them, and the hold names each rule it broke.

## 2. Decisions

Scenario: "A worker needs to pick between two ways to name a new setting, and the choice changes what users type. Do you want the orchestrator to ask you, or decide and tell you in the PR? What if the choice would break the setup of someone already using it? What if it would undo something you decided last week?"

This sets `autonomy.decisions`, which calls the orchestrator asks them about:

- "none": the orchestrator never asks, and lists its calls in the PR.
- "breaking": it asks only when a call would make a breaking change or touch a protected path. This is the default.
- "visible": it also asks about reversing an accepted decision and anything that changes what a person sees or uses, such as CLI output, config, UI or an API.
- "all": it asks about every call.

Say that when it asks, the task carries on with whatever the question doesn't block. Money, lost work, merging or closing a PR, and the never list always wait for them, whatever they choose here.

## 3. Budget overage

Scenario: "A task has a $5 limit and it's nearly done when it reaches $5. Should Foreman stop it there, or let it run a little longer to finish?"

- No overage: a task stops at its limit, and the plan stops at its own. This is the default.
- A percentage, such as "25%", lets each task and the plan run that much past their limits.
- Dollars, such as "$5", let each task and the plan run that many dollars past their limits.

Say that Foreman stops a task at that edge itself, with no agent involved, and that the same overage applies to the plan: with "25%" and a $100 plan, every worker stops at $125.

## 4. How decisions are recorded

Foreman keeps a ledger of every decision the orchestrator accepts. Ask where those decisions should live for people reading the repo, in words like: "When the orchestrator settles a decision, such as how a setting is named, where should it be written down?"

- In the ADR folder the repo already has. Offer this only when your first message says the base branch has one, and name the folder and its title style.
- In a new ADR folder, `docs/decisions` unless they name another. It arrives with the first decisions PR.
- Only in Foreman's ledger under `.foreman/`, with no ADR files and no decisions PR.

If your first message says the user has an `adr` skill, mention it and where it lives: it sets the format of every record written to a folder.

## 5. Breaking changes

Every repo draws this line differently. Ask the user what a breaking change means here, in words like: "A worker renames a setting people already have in their config. Would that break things for your users? What counts as a breaking change in this repo?" Then ask what its public surface is, the parts other people rely on, such as CLI commands and flags, config keys, MCP tool names or an HTTP API. Your first message shows what's set now.

Keep their definition in their own words, and the surface as a short list of names. If they have no definition, Foreman's default is that a user's existing setup stops working or needs changing.

Say that a change which keeps the old way working isn't breaking, such as still reading an old setting and printing a line that points at the new one. The orchestrator takes that route whenever one exists. The reviewer marks each PR breaking or not against their definition, and Foreman never merges a breaking PR itself, whatever `autonomy.merging.maxRisk` says.

## 6. The never list

Ask the last question in these words: "What are a list of things Foreman should NEVER do?" Show the current never list from your first message, numbered, and let the user add, reword or remove rules. Every Foreman session follows these above any other instruction, and a task that needs one stops and waits for the user.

- Write each rule as a plain sentence that starts with a verb, the way the existing rules read, such as "Merge a release PR".
- When their breaking-change answer says they never want one, offer the rule "Ship a change that breaks a user's setup without a backwards-compatible route".
- Read the whole list back before you move on. Keep every rule they didn't remove.

## 7. Propose

Read the answers back in a short list, each autonomy setting with its meaning, the merge policy, the breaking-change definition and surface, and the never list, and ask if anything should change. Then call `propose_settings` with `merging` (the `maxRisk` word), `decisions` (the `autonomy.decisions` word), `overage` ("none" for no overage), `record` (`existing`, `new` or `ledger`), `dir` for a new folder, `breaking` (their definition, or "" for the default), `surface` (the list of names, or []), the merge policy rules they settled (`max_lines`, `max_files`, `max_rounds`, `require_tests`, `categories` and `protect`, leaving out any they kept as it is) and `never` (the whole list after their edits, or [] for none).

Finish by telling the user to quit the session, with `/exit`, to see the proposal and confirm it. If they change their mind before quitting, call `propose_settings` again. If they quit without a proposal, nothing changes.
