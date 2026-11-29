# Coding agents

Foreman runs its orchestrator, workers and reviewer in a coding agent, such as Claude Code. A coding agent integration tells Foreman how to start those sessions, message them, read what they've done and answer their events. Each folder here is one integration, and one coding agent runs every session in a repo.

Foreman picks the agent from `FOREMAN_AGENT=<folder name>`, then `"agent"` in `.foreman/config.json`, then `claude`. There's nothing to detect, because Foreman starts the agent itself. Every session Foreman starts gets `FOREMAN_AGENT` in its environment, so its hooks and MCP server use the same agent.

## Adding a coding agent

1. Make a folder here named after the agent's binary, such as `codex/`. Foreman finds it by its folder, so there is no list to edit.
2. In its `index.ts`, export an object that implements `Agent` from `src/agent.ts`, either as the default export or as a named export called after the folder.
3. Add a `README.md` in the folder with the agent's requirements and setup, and what you learned about driving it. This is what `docs/findings.md` holds for the rest of Foreman.
4. Put the agent's own lines for each role in `prompts/<role>.md` in the folder. They're added after the shared prompt in `prompts/` at the repo root. Leave out a role that needs none.
5. Keep tests next to the code they test, as `claude/launch.test.ts` does.

## What the integration does

- Starts an orchestrator or worker session in a terminal tab from a `Launch`, and a reviewer round from a `ReviewLaunch`. Each carries the role's shared prompt, the model, a session to resume, Foreman's MCP server and the session's grants. The agent turns them into its own flags.
- Optionally starts the `foreman interview` session from an `InterviewLaunch`, in the user's own tab. It may only read files, ask the user and call Foreman's interview tool, so it has no way to edit `.foreman/config.json`. An agent without `interview` can't run the interview, and the CLI says so.
- Maps each role onto its own permission system:

  | Role | Built-in tools | A call no rule allows |
  | --- | --- | --- |
  | Orchestrator | read, search, edit, shell, web, ask the user, skills | the user is asked |
  | Worker | all | the agent's own safety check judges it |
  | Reviewer | read and search only | refused, since no one can be asked |

  On top of that, `Grants` lists shell command prefixes the session may run without asking or must never run, and folders outside its working directory it may read. Foreman's own tools are always allowed.
- Reads a reviewer round's output into the answers that may be its verdict, a usage limit, the calls it refused, what it cost and the models it used.
- Delivers a message into a running session, or says it can't, so Foreman types a pointer into the tab instead.
- Reads a session's own record for its replies priced in dollars, its last reply, what it's doing now, a usage limit it's waiting on and calls it refused.
- Turns the agent's events into Foreman's: a session starting, a call about to run, a permission prompt, a refused call and a turn ending. Foreman answers in its own terms, and the integration writes the answer back the way the agent reads it.

Foreman enforces two limits itself through the event before a call: a worker edits only its owned paths, and no session merges, approves or pushes. An agent with no event before a tool call can't give Foreman that, and would need another way to keep a worker inside its owned paths.
