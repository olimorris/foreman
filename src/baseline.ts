import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { must, run } from "./exec.ts";
import { loadConfig, saveConfig } from "./config.ts";
import { addNote, newNoteMessage, shareNote } from "./notes.ts";
import { ensureForeman, type Repo } from "./paths.ts";
import { baseRef } from "./base.ts";
import type { Terminal } from "./terminal.ts";
import { writeJson } from "./store.ts";
import { pidAlive } from "./procs.ts";
import { lockPid, take } from "./lock.ts";
import { killGroup, runTests, TEST_MINUTES } from "./testrun.ts";

export const BASELINE_RUNS = 2;
const TAIL_LINES = 40;
const MAX_NAMES = 10;

// files are where the failing tests live, missing when any of them couldn't be found or something other than a test failed.
export type TestRun = { code: number | null; signal?: string; timedOut: boolean; failures?: string[]; files?: string[]; tail: string };
export type BaselineResult = { base: string; sha: string; command: string; startedAt: string; finishedAt: string; runs: TestRun[]; notes: string[] };
export type BaselineOptions = { base: string; command: string; minutes: number; runs: number; term: Terminal; signal?: AbortSignal };

export const baselineDir = (repo: Repo) => join(repo.foreman, "baseline");
const resultFile = (repo: Repo) => join(baselineDir(repo), "result.json");

// The runners workers meet most often. Any other runner's failure is noted by exit code, with a pointer to its output.
const RUNNERS: [RegExp, (name: string) => string][] = [
  [/^\(fail\) (.+?)(?: \[[\d.]+m?s\])?$/, (n) => n], // bun test
  [/^● (.+)$/, (n) => n], // jest
  [/^FAIL\s+(\S.* > .+)$/, (n) => n], // vitest
  [/^Test Case '(?:-\[)?([^'\]]+)\]?' failed/, (n) => n.replace(" ", ".")], // XCTest
  [/^✘ Test (.+?) (?:failed|recorded an issue)/, (n) => n.replace(/^"(.*)"$/, "$1")], // Swift Testing
  [/^(?:FAILED|ERROR) (\S+::\S+)/, (n) => n], // pytest
  [/^--- FAIL: (\S+)/, (n) => n], // go test
];

const outputLines = (output: string) => output.replace(/\x1b\[[0-9;]*m/g, "").split("\n").map((l) => l.trim());

export function failingTests(output: string): string[] | undefined {
  const names = new Set<string>();
  for (const line of outputLines(output)) {
    for (const [pattern, tidy] of RUNNERS) {
      const name = line.match(pattern)?.[1]?.trim();
      if (name && name !== "Test suite failed to run") names.add(tidy(name));
    }
  }
  return names.size ? [...names] : undefined;
}

// What the runners print when something other than a named test fails.
const UNNAMED = [
  /^[1-9]\d* errors?$/, // bun test
  /^# Unhandled error/, // bun test
  /^● Test suite failed to run/, // jest
  /^Errors\s+[1-9]/, // vitest
  /Unhandled (Errors?|Rejection)/, // vitest
  /^ERROR\s+(?!\S*::)\S/, // pytest
  /ERROR collecting|errors? during collection|^INTERNALERROR/, // pytest
  /\[(build|setup) failed\]/, // go test
  /^panic:/, // go test
  /Exited with unexpected signal|^Fatal error:/i, // swift test
];

/** Whether a failed run also shows a failure that isn't a named test, such as a file that didn't load. */
export function hasUnnamedFailure(output: string): boolean {
  const lines = outputLines(output);
  if (lines.some((l) => UNNAMED.some((p) => p.test(l)))) return true;
  // jest names a FAIL file's tests below it and go names a FAIL package's above it, while vitest prints a FAIL file alone when it didn't load.
  let goNamed = false;
  let awaitingJest = false;
  for (const line of lines) {
    if (/^--- FAIL: /.test(line)) goNamed = true;
    if (/^● /.test(line)) awaitingJest = false;
    if (!/^(FAIL|PASS|ok)\s+\S/.test(line)) continue;
    if (awaitingJest) return true;
    const named = line.includes(" > ");
    const goPackage = /\s[\d.]+s$/.test(line);
    if (line.startsWith("FAIL") && !named) {
      if (goPackage && !goNamed) return true;
      awaitingJest = !goPackage;
    }
    goNamed = false;
  }
  return awaitingJest;
}

// What the code calls the test, since most runners print its name without its file.
function declaredName(name: string): string {
  if (/^Test\w*(\/|$)/.test(name)) return name.split("/")[0]!; // go test's subtests
  if (/^[\w.]+\.\w+$/.test(name)) return name.split(".").at(-1)!; // XCTest
  if (name.includes("::")) return name.split("::").at(-1)!.replace(/\[.*$/, ""); // pytest's parameters
  return name.split(/ [>›] /).at(-1)!.replace(/\(\)$/, "");
}

const declarations = (name: string): string[] => [`"${name}"`, `'${name}'`, `\`${name}\``, `func ${name}(`, `def ${name}(`];

// A path in the printed name is never trusted, since a bun describe can be named after any file or folder.
/** The files that declare the named tests, or undefined when one can't be found. */
export function testFiles(worktree: string, names: string[]): string[] | undefined {
  const files = new Set<string>();
  for (const name of names) {
    const found = run(["git", "-C", worktree, "grep", "-lF", ...declarations(declaredName(name)).flatMap((d) => ["-e", d]), "--", ":!*.md"]).stdout.split("\n").filter(Boolean);
    if (!found.length) return undefined;
    for (const f of found) files.add(f);
  }
  return [...files];
}

function failuresIn(worktree: string, output: string): Pick<TestRun, "failures" | "files"> {
  const failures = failingTests(output);
  const files = failures && !hasUnnamedFailure(output) ? testFiles(worktree, failures) : undefined;
  return { failures, ...(files ? { files } : {}) };
}

const tests = (names: string[]) => {
  const shown = names.slice(0, MAX_NAMES).map((n) => `\`${n}\``).join(", ");
  return names.length > MAX_NAMES ? `${shown} and ${names.length - MAX_NAMES} more` : shown;
};

// Note text leaves out which run it was, so the next baseline finding the same problem doesn't add it again.
export const hangNote = (base: string, command: string, minutes: number, dir: string) =>
  `On ${base}, \`${command}\` hung and was stopped after ${minutes} minutes. Its last output is in ${dir}`;

const outcome = (r: TestRun) => (r.signal ? `was killed by ${r.signal}` : `failed with exit code ${r.code}`);

export function failureNotes(base: string, command: string, runs: TestRun[], dir: string): string[] {
  const finished = runs.filter((r) => !r.timedOut);
  const failed = finished.filter((r) => r.code !== 0);
  if (!failed.length) return [];
  const unparsed = failed.filter((r) => !r.failures);
  if (unparsed.length) {
    const how = [...new Set(unparsed.map(outcome))].join(" or ");
    const when = failed.length === finished.length ? "every run" : "some runs";
    return [`On ${base}, \`${command}\` ${how} on ${when}, and Foreman couldn't tell which tests failed. The last ${TAIL_LINES} lines of each run are in ${dir}`];
  }
  const counts = new Map<string, number>();
  for (const r of failed) for (const name of r.failures!) counts.set(name, (counts.get(name) ?? 0) + 1);
  const always = [...counts].filter(([, n]) => n === finished.length).map(([name]) => name);
  const flaky = [...counts].filter(([, n]) => n < finished.length).map(([name]) => name);
  return [
    ...(always.length ? [`On ${base}, ${always.length > 1 ? "these tests fail" : "this test fails"} on every run of \`${command}\`: ${tests(always)}`] : []),
    ...(flaky.length ? [`On ${base}, ${flaky.length > 1 ? "these tests are" : "this test is"} flaky, passing on some runs of \`${command}\` and failing on others: ${tests(flaky)}`] : []),
  ];
}

export async function baseline(repo: Repo, opts: BaselineOptions): Promise<{ result: BaselineResult; line: string }> {
  const dir = baselineDir(repo);
  mkdirSync(dir, { recursive: true });
  const worktree = join(dir, "worktree");
  let group: number | undefined;
  const cleanUp = () => {
    if (group) killGroup(group);
    removeWorktree(repo, worktree);
  };
  const lock = take(repo, "baseline", cleanUp);
  if (typeof lock === "string") throw new Error(lock);
  // A result left from an earlier plan would make status say this run passed before it has finished.
  for (const f of readdirSync(dir)) if (f === "result.json" || /^run-\d+\./.test(f)) rmSync(join(dir, f), { force: true });
  const stopped = () => {
    if (opts.signal?.aborted) throw new Error("baseline: stopped before it finished");
  };

  const startedAt = new Date().toISOString();
  const notes: string[] = [];
  const told = new Set<string>();
  const note = (text: string) => {
    const added = addNote(repo, text, "baseline");
    if (!added) return;
    notes.push(text);
    for (const id of shareNote(repo, newNoteMessage(repo, added), "baseline", opts.term).sent) told.add(id);
  };

  const runs: TestRun[] = [];
  let result: BaselineResult;
  try {
    const sha = must(["git", "-C", repo.root, "rev-parse", baseRef(repo, opts.base)]).trim();
    removeWorktree(repo, worktree);
    must(["git", "-C", repo.root, "worktree", "add", "-q", "--detach", worktree, sha]);
    for (let i = 1; i <= opts.runs; i++) {
      stopped();
      const log = join(dir, `run-${i}.log`);
      const r = await runTests(opts.command, worktree, { minutes: opts.minutes, log, signal: opts.signal, onStart: (pid) => (group = pid) });
      group = undefined;
      // A run killed because the task was cancelled says nothing about the base branch.
      stopped();
      const tail = join(dir, `run-${i}.txt`);
      writeFileSync(tail, r.output.trimEnd().split("\n").slice(-TAIL_LINES).join("\n") + "\n");
      rmSync(log, { force: true });
      runs.push({ code: r.code, ...(r.signal ? { signal: r.signal } : {}), timedOut: r.timedOut, tail, ...(r.code ? failuresIn(worktree, r.output) : {}) });
      // Another run would hang the same way and keep the failure notes back by another full time limit.
      if (r.timedOut) {
        note(hangNote(opts.base, opts.command, opts.minutes, dir));
        break;
      }
    }
    for (const text of failureNotes(opts.base, opts.command, runs, dir)) note(text);
    result = { base: opts.base, sha, command: opts.command, startedAt, finishedAt: new Date().toISOString(), runs, notes };
    writeJson(resultFile(repo), result);
  } finally {
    cleanUp();
    lock.release();
  }

  return { result, line: baselineLine(result, [...told]) };
}

export type BaselineRequest = { base: string; term: Terminal; runs?: number; test?: string; signal?: AbortSignal };

// The first call saves the test command, so later baselines and the together check run the same one.
export async function runBaseline(repo: Repo, req: BaselineRequest): Promise<string> {
  const runs = req.runs ?? BASELINE_RUNS;
  if (!Number.isInteger(runs) || runs < 1) throw new Error("runs must be a whole number of at least 1");
  ensureForeman(repo);
  if (req.test?.trim()) saveConfig(repo, { tests: { command: req.test.trim() } });
  const { command, minutes = TEST_MINUTES } = loadConfig(repo).tests ?? {};
  if (!command) throw new Error("there's no test command at tests.command in .foreman/config.json. Call baseline again with test set to the command that runs the repo's tests");
  const r = await baseline(repo, { base: req.base, command, minutes, runs, term: req.term, signal: req.signal });
  return r.line;
}

function removeWorktree(repo: Repo, worktree: string): void {
  if (existsSync(worktree)) run(["git", "-C", repo.root, "worktree", "remove", "--force", worktree]);
  rmSync(worktree, { recursive: true, force: true });
  run(["git", "-C", repo.root, "worktree", "prune"]);
}

const ranLine = (r: BaselineResult) => `\`${r.command}\` passed ${r.runs.filter((x) => x.code === 0).length} of ${r.runs.length} runs on ${r.base}`;

export function baselineLine(r: BaselineResult, told: string[] = []): string {
  const passed = r.runs.filter((x) => x.code === 0).length;
  const ran = ranLine(r);
  if (!r.notes.length) return passed === r.runs.length ? ran : `${ran}, and the notes already cover what failed`;
  const sent = told.length ? ` and sent ${r.notes.length > 1 ? "them" : "it"} to ${told.join(", ")}` : "";
  return `${ran}. Added ${r.notes.length} ${r.notes.length > 1 ? "notes" : "note"}${sent}. Read them with foreman notes`;
}

export function loadBaseline(repo: Repo): BaselineResult | undefined {
  return existsSync(resultFile(repo)) ? JSON.parse(readFileSync(resultFile(repo), "utf8")) : undefined;
}

export type BaselineFailures = { files: string[]; unlocated: boolean };

/** Where the base branch's tests already fail, or undefined when no finished baseline of it can be read. */
export function baselineFailures(repo: Repo, base: string): BaselineFailures | undefined {
  try {
    const result = loadBaseline(repo);
    if (result?.base !== base || !result.runs.length) return undefined;
    const failed = result.runs.filter((r) => r.code !== 0 || r.timedOut);
    // A baseline from before files were recorded, a hang and an unknown runner all leave a failure with nowhere to point.
    return { files: [...new Set(failed.flatMap((r) => r.files ?? []))], unlocated: failed.some((r) => !r.files) };
  } catch {
    return undefined;
  }
}

export function baselineStatus(repo: Repo): string | undefined {
  const pid = lockPid(repo, "baseline");
  if (pid) return pidAlive(pid) ? "baseline: running" : "baseline: stopped before it finished";
  const r = loadBaseline(repo);
  if (!r) return undefined;
  const added = r.notes.length ? `, added ${r.notes.length} ${r.notes.length > 1 ? "notes" : "note"}` : "";
  return `baseline: ${ranLine(r)}${added} (${r.finishedAt.slice(0, 16).replace("T", " ")})`;
}
