# Rex

[Rex](https://www.superlogical.com) is the default terminal. Foreman uses it when it's running inside Rex, and when it can't tell which terminal it's in. It needs no setting.

## Requirements

- macOS
- The `rex` command on your PATH
- Run `foreman up` from inside a Rex session, so Foreman can open tabs beside it

## Setup

1. Install Rex and check that `rex` runs in a shell.
2. Open Rex in your repo and run `foreman up`.
3. Run `foreman doctor` to confirm Foreman can find `rex`.

## How Foreman drives it

`rex.sh` in this folder wraps the `rex` CLI. Each worker is a Rex tab, and the status pane opens beside the orchestrator. Rex only resolves a window or block id within the session it belongs to, so every tab keeps its session. Foreman reads its own session from `REX_SESSION`. When that's empty, as in an MCP server started after a restart, it asks Rex which session holds `REX_BLOCK` with `rex block inspect`, and falls back to the block id if that fails. Foreman clears `REX_SESSION` and `REX_BLOCK` in a worker, so a user hook in the worker can't act on the orchestrator's session.

When you run `foreman up` in a Rex pane, Foreman renames that tab to "Foreman" and leaves your session's name alone. It finds the tab with `rex whoami --json`, which gives the `session_id` and `window_id` of the block in `REX_BLOCK`, and renames it with `rex window rename`. Without `REX_BLOCK`, `rex whoami` gives no window, so the rename fails and `foreman up` prints one line and carries on.

The orchestrator keeps `REX_SESSION` and `REX_BLOCK`, since its MCP server needs them to open worker tabs. A user hook that tells every Claude session to name its Rex session would make the orchestrator rename yours, so the orchestrator is told to ignore that instruction.

Rex sets `TERM_PROGRAM=rex` in every block, and Foreman reads that to see it's in Rex. Foreman doesn't detect Rex from `REX_SESSION`, since workers run without it.
