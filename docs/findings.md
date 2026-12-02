# Findings

How Rex, git, gh, Homebrew and macOS behave, as checked on macOS with Rex 0.1.0-preview.19. What Foreman learned about Claude Code itself is in [src/agents/claude/README.md](../src/agents/claude/README.md).

## Rex

- `rex block call -b <block> process` returns `child: null` once the program has exited. With `--keep-open`, a closed worker stays readable and is still detected as exited.
- `rex block inspect BLOCK --json` works without `-s` and returns the block's session as a top-level `session_id`. `rex whoami --json` names no session outside a block, so it can't find one. Foreman uses the inspect call to find its session from `REX_BLOCK` when `REX_SESSION` is empty.
- `rex window new` uses the login shell's environment, not the caller's.
- Rex finds a block or window id only within the session given with `-s`, so every task records its session alongside its tab.
- Rex labels a pane "Exited" when the pane's own program ends and the pane was opened with `--keep-open`. A program started from a shell prompt never leaves that label, because the shell is still the pane's program, so an "Exited" orchestrator pane means `foreman up` or `claude` was the pane's own command.
- Rex's Program Resume brings Claude Code back through a shell, so quitting a resumed `claude` returns to the shell. Rex never saves a `claude` whose parent isn't a shell, such as the one `foreman up` runs under Bun.

## Processes

- `lsof -d cwd -F pn` lists the working directory of every process in about 0.15 seconds, so the watcher runs it once a pass for all the worktrees.
- A worker's claude process runs each Bash command as `/bin/zsh -c source <snapshot> && eval '<command>'`, so the command the worker typed is that shell's child. The claude process also starts `caffeinate` and LSP servers such as `sourcekit-lsp` in the worktree, and they sit at 0% CPU.
- macOS `ps -o time` prints CPU time as minutes and seconds, with the minutes running past 60, like `296:01.75`. The watcher compares this between passes, because `%cpu` is a decaying average that stays up after a build stops.
- `ps -o time` leaves out children that have exited. The man page says `-S` adds them to the parent, but on macOS 27.2 it adds nothing: a shell that had waited on a child using 2 seconds of CPU still showed `0:00.01` with and without `-S`. So a serial make whose compiler runs are short looks idle by CPU time, and the watcher counts a new process in the worktree as a sign of work instead.
- Claude Code restarts `caffeinate -i -t 300` under the worker every 5 minutes, so new processes whose parent is the worker's claude process don't count as work.
- On macOS a process whose parent exits moves to launchd, pid 1. Rex tabs run under `rex server`, so a worker's claude process always has a live parent.
- A hung `timeout 900 swift test -j 3` showed as `timeout`, `swift-test` and `swiftpm-testing-helper`, all at 0% CPU.
- Outside Rex, `bun` running the orchestrator's full command with inherited stdio and SIGINT ignored exits as soon as claude does, under zsh and fish, also after a resumed conversation prints "Resume this session with". No process is left behind and the shell gets the terminal back blocking, canonical and echoing. Nothing `foreman up` imports keeps Bun's event loop open.
- `await Bun.spawn(...).exited` gives 128 plus the signal number for a child killed by a signal, such as 130 for SIGINT.
- Bun can't replace itself with another program, so `foreman up` writes claude's command to a file and `bin/foreman` runs it with `exec` once Bun exits. `exec` keeps the process id, so claude is then the user's shell's own child, with the id the shell started `foreman up` under, and `env` in the command replaces itself the same way.

## Base branch

- The user's local `main` lags behind merged PRs. Spawns, reviews, delivery and teardown all compare against `origin/<base>` when it exists, or a stale checkout puts other tasks' merged work into a review's diff.

## GitHub checks

- GitHub creates a check suite for each app on a commit as soon as it's pushed, before any check run exists, so `gh api repos/{owner}/{repo}/commits/{sha}/check-suites` shows checks on their way while `statusCheckRollup` is still empty.
- Some apps register a suite that stays `queued` forever and never starts a run. On PR #144 in this repo, the claude and mintlify suites stayed queued with `latest_check_runs_count` 0, while github-actions and greptile-apps completed. Only a github-actions suite, or one with at least one run, means checks are coming.
- Idle app suites register before Actions does. Right after a push, the claude and mintlify suites can be listed with no github-actions suite yet, so "no suite is coming" is true for a few seconds on a PR in a repo with CI. PRs #163 and #165 got a `no-checks` line this way, and their `test` check was pending moments later. In a repo with CI, only a head that has been seen for the grace period without any coming suite counts as having no checks.
- Having no Actions workflows doesn't mean a repo has no CI. olimorris/blog has none, yet its PRs get a `Cloudflare Pages` check run from Cloudflare's app. Having workflows doesn't mean PRs get checks either: a release workflow on `push` to `main` never runs on a PR. `gh api repos/{owner}/{repo}/actions/workflows` also lists every workflow by path and state without its triggers, so it can't tell the two apart.
- `gh pr list --state merged --json statusCheckRollup` shows the checks on each merged PR's last head commit, from any app, so a few recent merged PRs show whether the repo's CI runs on PRs at all.
- `gh api repos/{owner}/{repo}/rules/branches/<branch>` lists only the rules in force.
- `gh api repos/{owner}/{repo}/branches/<branch>` gives `protection.required_status_checks` without admin, while `/protection` answered 404 "Branch not protected" on this repo. `protected` is true for a branch covered only by rulesets, with `protection.enabled` false.

## macOS screenshots

- Launching the app's executable directly never makes its window key, so it doesn't steal focus. Accent-coloured controls render grey in these captures.

## Homebrew

Checked against Homebrew 7.0.16 and Claude Code 2.1.332, by installing a rendered formula from a local tap, then upgrading it to a second version and running `brew cleanup`.

- `bin.install_symlink libexec/"bin/foreman"` links `/opt/homebrew/bin/foreman` to the versioned folder, so `realpath` in `bin/foreman` lands in `/opt/homebrew/Cellar/foreman/<version>/libexec`. `brew cleanup` deletes that folder after an upgrade.
- `/opt/homebrew/opt/foreman` is a link Homebrew moves to the new version on upgrade. `pluginRoot` swaps a Cellar path for it, so `--plugin-dir` and the commands Foreman opens in tabs point at the link.
- Claude Code keeps a symlinked `--plugin-dir` as given. A `claude -p --debug-file` run with `--plugin-dir /opt/homebrew/opt/foreman/libexec` ran its hooks as `"/opt/homebrew/opt/foreman/libexec/bin/foreman" hook session-start`, not the Cellar path.
- After an upgrade, a running session's hooks run the new version's code, while its agents, skills and prompts stay as they were when it started.
- A formula can't depend on another tap's formula, like `oven-sh/bun/bun`. Homebrew refuses with "No available formula" unless the user has already added that tap, so depend on homebrew/core formulas, like `bun`. It also can't depend on a cask, so Claude Code is left to `foreman doctor` and the caveats.
- `brew audit --strict` and `brew test` pass on the formula. `libexec.install` skips dotfiles unless named, so `.claude-plugin` is listed by name.
- homebrew/core has its own `foreman` formula, the Procfile manager. So the install needs the full name, `brew install olimorris/tap/foreman`, or Homebrew installs the other tool. Once ours is installed, `brew upgrade foreman` and `brew uninstall foreman` find it. `Formulary.resolve` loads a short name from the installed keg, which records the tap it came from. The two can't be installed side by side, since both use `/opt/homebrew/Cellar/foreman` and `bin/foreman`.
- `brew audit` only checks for a clash with a core formula's name when the formula is in homebrew/core, so the tap's formula passes.
- The repo `olimorris/homebrew-tap` is what `brew tap olimorris/tap` clones, since Homebrew adds the `homebrew-` prefix itself.
- Release-please tags this repo `v0.2.0`, because `include-component-in-tag` is false and the `v` is on by default. The formula's url uses `v@VERSION@`, and the release job downloads `archive/refs/tags/$TAG.tar.gz` to hash it, so both name the same archive.
- The release job never names a branch. `git clone` checks out the tap's default branch, `main`, with `origin/main` as its upstream, so a plain `git push` lands there.
- The tap needs a first commit before the job runs. `git ls-remote --symref` on the empty GitHub repo returned no HEAD, so a clone of it falls back to the runner's own default branch name, and the job's push could create a branch other than `main`.
- The release job's clone, render and push ran against a local copy of the tap. The first run committed `Formula/foreman.rb` and the second found nothing new to commit, so rerunning the job is safe.
- The job pushes with the `HOMEBREW_TAP_TOKEN` secret, a fine-grained token limited to the tap with Contents read and write. Without the secret the job warns and passes. When the token expires, `git clone` fails with an authentication error instead, so the job goes red.
