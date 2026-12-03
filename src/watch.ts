import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { logRun, readEvents, readRunLog, type TaskEvent } from "./events.ts";
import { loadDecisions, type Decision } from "./ledger.ts";
import { run } from "./exec.ts";
import type { Repo } from "./paths.ts";
import type { Terminal } from "./terminal.ts";
import { sendToTask } from "./send.ts";
import { baseRef } from "./base.ts";
import { budgetOf, overBudget, planSpend, planStop, stopText, taskCost, taskStop, usd, type Budget, type TaskCost } from "./cost.ts";
import { history } from "./sessions.ts";
import { loadConfig } from "./config.ts";
import { loadPlan, readyTasks, maxWorkers, stackable } from "./plan.ts";
import { pauseForLimit, restartWorker, resume, stopWorker } from "./stop.ts";
import { clockAt, loadLimit, resetPhrase, resumeDue, saveLimit, type LimitHit, type UsageLimit } from "./limits.ts";
import { taskDir } from "./paths.ts";
import { inFlight, loadTasks, type Task } from "./state.ts";
import { next, tabOpen, transition, type Event } from "./lifecycle.ts";
import { checksOf, maxRisk, mergePr, repoMergeMethod, type Check, type Merge, type MergeMethod } from "./automerge.ts";
import { asJudged, checksComing, decisionsHoldLine, decisionsOutlook, gateLines, hasCi, outlook, tooRiskyText, type DecisionsOutlook, type Outlook, type Suite } from "./outlook.ts";
import { reasonText } from "./merging/gate.ts";
import { requiredChecks } from "./merging/required.ts";
import { blockLine, syncBlocks, type PermissionBlock } from "./permissions.ts";
import { busy, commandName, isWorker, pidAlive, processesIn, sample, tidy, unstoppableLine, type CpuSample, type Proc } from "./procs.ts";
import { andList, clip } from "./text.ts";
import { needsOrchestrator, sync } from "./sync.ts";
import { holder, take } from "./lock.ts";
import { mergeRefusal, startRefusal } from "./halt/state.ts";
import { paceRefusal, recordMerge } from "./merging/pace.ts";
import { clearance, holdComment, type Clearance } from "./merging/ready.ts";

export type PrState = { state: string; comments: number; base?: string; head?: string; sha?: string; draft?: boolean; checks?: Check[]; seenAt?: number; checksComing?: boolean; ci?: boolean; required?: string[]; gate?: string[]; userDraft?: boolean };
export type TrackedPr = { key: string; number: number; base?: string };
export type Stall = { since: number; nudged: boolean; escalated: boolean; cpu?: CpuSample; measuredAt?: number; busyAt?: number };
export type Cursor = { events: Record<string, number>; main?: string; prs?: Record<string, PrState>; budget?: Record<string, number>; stalls?: Record<string, Stall>; restarts?: Record<string, number>; unstoppable?: number[]; limit?: UsageLimit; limitEnded?: number; held?: string[]; reported?: Record<string, Reported>; refusedAt?: Record<string, number>; unmergeable?: Record<string, string>; tooRisky?: number[]; protected?: number[]; breaking?: number[]; blocks?: string[]; userSet?: Record<string, UserSet>; commented?: Record<string, string[]> };
// The draft state the user set a PR to by hand, at the head commit they set it on.
export type UserSet = { sha: string; draft: boolean };
// at is when it was reported, so a deliver after it makes the failure worth reporting again.
export type Reported = { reason: string; at: number };
export type Nudge = { id: string; text: string };

export type Probes = {
  events(id: string): TaskEvent[];
  mainSha(): string | undefined;
  alive(task: Task): boolean;
  pr?(number: number): PrState | undefined;
  suites?(sha: string): Suite[] | undefined;
  ci?(base: string): boolean | undefined;
  required?(base: string): string[] | undefined;
  lastActivity?(task: Task): number | undefined;
  processes?(task: Task): Proc[];
  limit?(task: Task): LimitHit | undefined;
  outlook?(task: Task, pr: PrState): Outlook;
  decisions?(pr: PrState, number: number): DecisionsOutlook;
  clearance?(task: Task, pr: PrState): Clearance;
  blocks?(): PermissionBlock[];
  spend?(tasks: Task[]): Spend;
  deliveredAt?(task: Task): number | undefined;
};

export type Spend = { costs: TaskCost[]; plan: number; budget: Budget };
export type Stop = { id: string; note: string };

export type ScanResult = { reasons: string[]; cursor: Cursor; closed: string[]; nudge: Nudge[]; restart: string[]; pause: string[]; resume: string[]; merge: Merge[]; flip: Flip[]; comment: HoldNote[]; stop: Stop[]; sync: boolean; notice?: string };
// ready true marks a task's draft PR ready for review, and false puts a ready one back to draft.
export type Flip = { id: string; number: number; ready: boolean };
export type HoldNote = { id: string; number: number; held: string[] };

export type Clock = { now: number; stallMs: number; waiting?: (id: string) => string[] };

export const STALL_MINUTES = 20;
export const MAX_RESTARTS = 2;
// A busy loop hangs too, so even a worker whose commands keep using CPU gets restarted once it has been silent this many stall periods.
export const BUSY_STALLS = 4;
// Passes come as often as files change, and CPU time measured over a second or two is mostly noise.
const MIN_SAMPLE_MS = 10_000;
// A refused merge usually needs something to change on GitHub, and trying every poll would spend a gh call on each one.
export const MERGE_RETRY_MS = 5 * 60_000;

export function scan(tasks: Task[], cursor: Cursor, probes: Probes, prs: TrackedPr[] = [], clock?: Clock): ScanResult {
  const next: Cursor = { ...cursor, events: { ...cursor.events }, prs: { ...cursor.prs }, stalls: { ...cursor.stalls }, restarts: { ...cursor.restarts }, reported: { ...cursor.reported }, refusedAt: { ...cursor.refusedAt }, tooRisky: [...(cursor.tooRisky ?? [])], protected: [...(cursor.protected ?? [])], breaking: [...(cursor.breaking ?? [])], ...(cursor.limit ? { limit: { ...cursor.limit, paused: [...cursor.limit.paused] } } : {}) };
  // Older watchers skipped a PR until its head commit changed, which is what left PRs stuck, so their entries are dropped.
  delete next.unmergeable;
  const reasons: string[] = [];
  const closed: string[] = [];
  const nudge: Nudge[] = [];
  const restart: string[] = [];
  const working: string[] = [];
  const merge: Merge[] = [];
  const flip: Flip[] = [];
  const comment: HoldNote[] = [];
  const blocks = probes.blocks?.() ?? [];
  // A worker waiting at a permission prompt is silent until the user answers, which isn't a hang.
  const prompted = new Set(blocks.filter((b) => b.kind === "prompt" && b.role === "worker").map((b) => b.task));

  // A worker at the usage limit replies to nothing until the reset, so it must not look hung.
  for (const task of next.limit ? [] : tasks.filter((t) => t.tab && t.status === "running")) {
    const hit = probes.limit?.(task);
    if (hit && hit.at > (next.limitEnded ?? 0)) {
      next.limit = { since: hit.at, resetsAt: hit.resetsAt, ...(hit.guessed ? { guessed: true } : {}), by: task.id, paused: [] };
      break;
    }
  }

  for (const task of tasks) {
    const events = probes.events(task.id);
    for (const e of events.slice(next.events[task.id] ?? 0)) {
      if (settledRebase(task, e)) continue;
      reasons.push(e.note ? `${e.type} ${task.id}: ${clip(e.note, 100)}` : `${e.type} ${task.id}`);
    }
    next.events[task.id] = events.length;

    if (!tabOpen(task)) continue;
    const alive = probes.alive(task);
    if (!alive) closed.push(task.id);
    if (alive && task.status === "running") working.push(task.id);
    if (prompted.has(task.id)) delete next.stalls![task.id];
    else if (alive && clock && !next.limit) checkStall(task, probes, clock, next, reasons, nudge, restart);
  }
  for (const id of [...Object.keys(next.stalls!), ...Object.keys(next.restarts!)]) {
    if (!tasks.some((t) => t.id === id && t.status === "running")) delete next.stalls![id], delete next.restarts![id];
  }

  for (const { key, number, base } of prs) {
    const polled = probes.pr?.(number);
    if (!polled) continue;
    const seen = next.prs![`${number}`];
    // Kept in the cursor so a restarted watcher doesn't give a PR that has no checks a fresh wait for them.
    const seenAt = seen?.sha === polled.sha && seen?.seenAt !== undefined ? seen.seenAt : (clock?.now ?? Date.now());
    const task = tasks.find((t) => t.id === key);
    // Only a task PR with no checks asks, so PRs with checks cost no extra gh call.
    const bare = (!!task || key === "decisions") && !polled.checks?.length && !!polled.sha;
    const coming = bare ? checksComing(probes.suites?.(polled.sha!)) : undefined;
    const ci = bare && !coming ? (polled.base ?? task?.base) ? probes.ci?.((polled.base ?? task?.base)!) : undefined : undefined;
    const required = (task || key === "decisions") && polled.state === "OPEN" && polled.base ? probes.required?.(polled.base) : undefined;
    const now: PrState = { ...polled, seenAt, ...(coming === undefined ? {} : { checksComing: coming }), ...(ci === undefined ? {} : { ci }), ...(required ? { required } : {}) };
    if (seen && now.comments > seen.comments) reasons.push(`pr-comments ${key} #${number} (+${now.comments - seen.comments})`);
    if (now.state === "MERGED" && seen?.state !== "MERGED") reasons.push(base && now.base && now.base !== base ? `merged-early ${key} #${number} into ${now.base}` : `merged ${key} #${number}`);
    if (now.state === "CLOSED" && seen?.state !== "CLOSED") reasons.push(`closed ${key} #${number}${stackedOnto(tasks, key)}`);
    next.prs![`${number}`] = now;
    if (key === "decisions" && probes.decisions && now.sha) {
      const o = probes.decisions(now, number);
      // Kept for status, the pane and the summary, since telling what the decisions PR changes takes a gh call.
      const gate = gateLines(o);
      if (gate.length) now.gate = gate;
      decisionsPass(next, number, now, o, clock?.now ?? Date.now(), reasons, merge);
      continue;
    }
    if (!task || !now.sha) continue;
    forgetBefore(next, number, probes.deliveredAt?.(task));
    const usersCall = userChoice(next, number, seen, now);
    if (usersCall && now.draft) now.userDraft = true;
    const c = probes.clearance?.(task, now);
    const readying = !usersCall && c?.state === "ready" && !!now.draft;
    if (readying) flip.push({ id: key, number, ready: true });
    else if (!usersCall && c?.state === "draft" && !now.draft) flip.push({ id: key, number, ready: false });
    const commented = next.commented?.[`${number}`] ?? [];
    if (c?.state === "draft" && c.held?.some((h) => !commented.includes(h))) comment.push({ id: key, number, held: c.held });
    if (!probes.outlook) continue;
    const o = probes.outlook(task, asJudged(now));
    const at = clock?.now ?? Date.now();
    if (o.state === "merge") {
      // Green checks end what was reported, so the same failure or hold later is news again.
      if (/^(check-failed|held) /.test(next.reported![`${number}`]?.reason ?? "")) delete next.reported![`${number}`];
      const refused = next.refusedAt![`${number}`];
      // GitHub merges no draft, so a draft only merges in the pass that marks it ready.
      const mergeable = !now.draft || readying;
      if (mergeable && (refused === undefined || at - refused >= MERGE_RETRY_MS)) merge.push({ id: key, number, sha: now.sha });
    } else if (o.state === "failing") report(next, number, `check-failed ${key} #${number}: ${o.failing.join(", ")}`, at, reasons);
    else if (o.state === "user" && o.hold && "breaking" in o.hold) {
      // Once per PR, like protected, so a new round that still marks it breaking doesn't repeat it.
      if (!next.breaking!.includes(number)) reasons.push(`breaking ${key} #${number}: ${o.hold.breaking}`), next.breaking!.push(number);
    } else if (o.state === "user" && o.hold && "protected" in o.hold) {
      // Once per PR, so every poll doesn't repeat it, and a push that drops the protected files still merges.
      const files = o.hold.protected.length ? o.hold.protected.join(", ") : "couldn't list its changed files, so it waits";
      if (!next.protected!.includes(number)) reasons.push(`protected ${key} #${number}: ${files}`), next.protected!.push(number);
    } else if (o.state === "user" && o.hold && "tooRisky" in o.hold) {
      // Once per PR, so a push or a new round at the same risk doesn't repeat it.
      if (!next.tooRisky!.includes(number)) reasons.push(`too-risky ${key} #${number}: ${tooRiskyText(o.hold)}`), next.tooRisky!.push(number);
    } else if (o.state === "user" && o.gate) {
      // Not remembered by head, so a push held for the same reason doesn't tell the user again, and checks that show up later still merge.
      report(next, number, `held ${key} #${number}: ${andList(o.gate.map(reasonText))}`, at, reasons);
    }
  }

  // The orchestrator already knows about its own blocks, so only the crew's wake it, once each.
  const told = new Set(cursor.blocks ?? []);
  // A path the worker will be asked about was already in the result of the call that gave the task its paths.
  for (const b of blocks) if (b.role !== "orchestrator" && b.kind !== "will-ask" && b.kind !== "will-refuse" && !told.has(b.id)) reasons.push(`permission ${b.task}: ${blockLine(b)}`);
  next.blocks = blocks.map((b) => b.id);

  const sha = probes.mainSha();
  const moved = !!sha && !!next.main && sha !== next.main;
  // A merge arrives as its own line, and the orchestrator only ever called sync for any other move, so the watcher syncs itself.
  // During the usage limit the workers can't take a rebase request, so the line is held for the orchestrator instead.
  const syncNow = moved && !next.limit && !reasons.some((r) => r.startsWith("merged "));
  if (moved && !syncNow) reasons.push(`main-moved ${sha!.slice(0, 8)}`);
  if (sha) next.main = sha;

  const stop = checkBudget(probes.spend?.(tasks), next, reasons);
  const { pause, resume, notice } = waitOutLimit(tasks, next, working, reasons, clock?.now);
  return { reasons, cursor: next, closed, nudge, restart, pause, resume, merge, flip, comment, stop, sync: syncNow, notice };
}

// The user moving a PR in or out of draft between two polls of one commit is their call, so Foreman keeps it until a new commit lands.
function userChoice(cursor: Cursor, number: number, seen: PrState | undefined, now: PrState): boolean {
  const key = `${number}`;
  const flipped = !!seen && seen.sha === now.sha && seen.draft !== undefined && now.draft !== undefined && seen.draft !== now.draft;
  const kept = cursor.userSet?.[key];
  if (flipped) cursor.userSet = { ...cursor.userSet, [key]: { sha: now.sha!, draft: now.draft! } };
  else if (kept && (kept.sha !== now.sha || kept.draft !== now.draft)) {
    const { [key]: _, ...rest } = cursor.userSet!;
    cursor.userSet = rest;
  }
  const set = cursor.userSet?.[key];
  return !!set && set.sha === now.sha && set.draft === now.draft;
}

// The decisions PR has no worker to send a failure back to, so anything that stops the merge goes to the orchestrator for the user.
function decisionsPass(cursor: Cursor, number: number, pr: PrState, o: DecisionsOutlook, at: number, reasons: string[], merge: Merge[]): void {
  if (o.state === "merge") {
    delete cursor.reported![`${number}`];
    const refused = cursor.refusedAt![`${number}`];
    if (refused === undefined || at - refused >= MERGE_RETRY_MS) merge.push({ id: "decisions", number, sha: pr.sha! });
  } else if (o.state === "user") report(cursor, number, `decisions-waits decisions #${number}: ${o.hold ? decisionsHoldLine(o.hold) : andList((o.gate ?? []).map(reasonText))}`, at, reasons);
  else if (o.state === "failing") report(cursor, number, `decisions-waits decisions #${number}: check ${o.failing.join(", ")} failed`, at, reasons);
}

// Each failure reaches the orchestrator once, however many polls see it, until its reason changes.
function report(cursor: Cursor, number: number, reason: string, at: number, reasons: string[]): void {
  if (cursor.reported![`${number}`]?.reason === reason) return;
  reasons.push(reason);
  cursor.reported![`${number}`] = { reason, at };
}

// deliver pushing the PR again, even at the same commit, means someone acted on it, so it's tried and reported afresh.
function forgetBefore(cursor: Cursor, number: number, delivered: number | undefined): void {
  if (delivered === undefined) return;
  if ((cursor.reported![`${number}`]?.at ?? Infinity) < delivered) delete cursor.reported![`${number}`];
  if ((cursor.refusedAt![`${number}`] ?? Infinity) < delivered) delete cursor.refusedAt![`${number}`];
}

// Words a worker uses when a rebase didn't go cleanly. A false match only costs the orchestrator a look.
const UNSETTLED = /conflict|fail|error|broke|block|abort|skip|undone|unfinished|left|todo|still|pending|manual|warn|not (yet|done|run|finished)|couldn.?t|can.?t|cannot|didn.?t|won.?t/i;

// A clean rebase of a task with no PR leaves the orchestrator nothing to do. One with a PR needs deliver, and a stacked one may be what deliver is waiting on.
export function settledRebase(task: Task, e: TaskEvent): boolean {
  return e.type === "rebased" && !task.pr && !task.stackedOn && !UNSETTLED.test(e.note ?? "");
}

function checkBudget(spend: Spend | undefined, cursor: Cursor, reasons: string[]): Stop[] {
  if (!spend) return [];
  const over = overBudget(spend.costs, spend.plan, spend.budget, cursor.budget ?? {});
  reasons.push(...over.reasons);
  cursor.budget = over.alerted;
  return over.stop.map((id) => {
    const spent = spend.costs.find((c) => c.id === id)!.total;
    const edge = taskStop(spend.budget, id);
    if (edge && spent > edge.at) return { id, note: `over budget, ${usd(spent)} of ${edge.overage ? stopText(edge) : usd(edge.limit)}` };
    const plan = planStop(spend.budget);
    return { id, note: plan?.overage ? `the plan is over budget, ${usd(spend.plan)} of ${stopText(plan)}` : "the plan is over budget" };
  });
}

// What a pass does to the workers and PRs. The watcher's own adapter acts for real, and tests record the calls.
export type Effects = {
  // Records that the worker's tab closed, which wakes the orchestrator on the next pass.
  closed(task: Task): void;
  pause(task: Task, note: string): void;
  resume(task: Task): void;
  nudge(task: Task, text: string): void;
  restart(task: Task): void;
  // Returns why the merge failed, or undefined once it merged.
  merge(pr: Merge): string | undefined;
  // Each returns why it failed, or undefined once done.
  flip(pr: Flip): string | undefined;
  comment(pr: HoldNote): string | undefined;
  // Returns false when the worker's tab was already closed.
  stop(task: Task, note: string): boolean;
  // Returns what the sync found that needs the orchestrator, such as a task it marked merged.
  sync(): string[];
  // Read just before each merge and each worker start, so a foreman halt mid-pass stops the rest of the pass.
  halted?(): { merge?: string; start?: string };
  // Why the next merge must wait for the pace, read before each merge.
  paced?(): string | undefined;
};

// Carries out what a pass found, adding what the orchestrator should hear about it to the pass's reasons. Returns how many PRs merged.
export function applyPass(result: ScanResult, tasks: Task[], effects: Effects, now: number): number {
  const task = (id: string) => tasks.find((t) => t.id === id)!;
  const why = (err: unknown) => (err instanceof Error ? err.message : String(err));
  let merged = 0;
  for (const id of result.closed) {
    try {
      effects.closed(task(id));
    } catch {}
  }
  if (result.sync) {
    const moved = `main-moved ${result.cursor.main!.slice(0, 8)}`;
    try {
      const found = effects.sync();
      if (found.length) result.reasons.push(`${moved}, and the watcher's sync found: ${found.join("; ")}`);
    } catch (err) {
      result.reasons.push(`${moved}, and the watcher's sync failed, so call sync: ${clip(why(err), 100)}`);
    }
  }
  for (const id of result.pause) {
    try {
      effects.pause(task(id), `usage limit, resets ${clockAt(result.cursor.limit!.resetsAt, now)}`);
    } catch {}
  }
  for (const id of result.resume) {
    const halted = effects.halted?.().start;
    if (halted) {
      result.reasons.push(`not-resumed ${id}: ${halted}`);
      continue;
    }
    try {
      effects.resume(task(id));
    } catch (err) {
      result.reasons.push(`not-resumed ${id}: ${why(err)}`);
    }
  }
  for (const { id, text } of result.nudge) {
    try {
      effects.nudge(task(id), text);
    } catch {}
  }
  for (const id of result.restart) {
    const halted = effects.halted?.().start;
    if (halted) {
      result.reasons.push(`stuck ${id}: not restarted, ${halted}`);
      continue;
    }
    try {
      effects.restart(task(id));
    } catch (err) {
      result.reasons.push(`stuck ${id}: restarting its hung worker failed: ${why(err)}`);
    }
  }
  const cursor = result.cursor;
  cursor.reported ??= {};
  const stillDraft = new Set<number>();
  // Before the merges, since GitHub merges no draft.
  for (const f of result.flip) {
    const failed = effects.flip(f);
    const seen = cursor.prs?.[`${f.number}`];
    if (!failed) {
      // So the next poll doesn't take Foreman's own flip for the user's.
      if (seen) cursor.prs![`${f.number}`] = { ...seen, draft: !f.ready };
      continue;
    }
    if (f.ready) stillDraft.add(f.number);
    report(cursor, f.number, `${f.ready ? "not-ready" : "not-drafted"} ${f.id} #${f.number}: ${clip(failed, 100)}`, now, result.reasons);
  }
  // A failed comment is tried again on the next poll, since nothing marks it as posted.
  for (const c of result.comment) {
    if (effects.comment(c)) continue;
    const posted = cursor.commented?.[`${c.number}`] ?? [];
    cursor.commented = { ...cursor.commented, [`${c.number}`]: [...new Set([...posted, ...c.held])] };
  }
  for (const pr of result.merge) {
    cursor.refusedAt ??= {};
    if (stillDraft.has(pr.number)) continue;
    const halted = effects.halted?.().merge;
    if (halted) {
      report(cursor, pr.number, `not-merged ${pr.id} #${pr.number}: ${halted}`, now, result.reasons);
      continue;
    }
    // Left for the next poll, whose outlook names the quota or cooldown, so a pass with several ready PRs can't merge past it.
    if (pr.id !== "decisions" && effects.paced?.()) continue;
    const failed = effects.merge(pr);
    if (!failed) {
      merged++;
      delete cursor.reported[`${pr.number}`], delete cursor.refusedAt[`${pr.number}`];
    } else {
      cursor.refusedAt[`${pr.number}`] = now;
      report(cursor, pr.number, `not-merged ${pr.id} #${pr.number}: ${clip(failed, 100)}`, now, result.reasons);
    }
  }
  for (const { id, note } of result.stop) if (effects.stop(task(id), note)) result.reasons.push(`stopped ${id}`);
  return merged;
}

// Everything else the watcher finds during the wait is held for the resume line, since the orchestrator can't take a turn until the reset either.
function waitOutLimit(tasks: Task[], cursor: Cursor, working: string[], reasons: string[], now?: number): { pause: string[]; resume: string[]; notice?: string } {
  const limit = cursor.limit;
  if (!limit) return { pause: [], resume: [] };
  if (now !== undefined && resumeDue(limit, now)) {
    const resume = limit.paused.filter((id) => tasks.some((t) => t.id === id && t.status === "limited"));
    if (limit.announced) reasons.unshift(`usage-limit-reset: ${resume.length ? `resumed ${andList(resume)}` : "no workers were paused"}`);
    reasons.push(...(cursor.held ?? []));
    cursor.held = [];
    cursor.limit = undefined;
    cursor.limitEnded = now;
    return { pause: [], resume };
  }
  const pause = working.filter((id) => !limit.paused.includes(id));
  limit.paused.push(...pause);
  cursor.held = [...(cursor.held ?? []), ...reasons.splice(0)];
  if (limit.announced) return { pause, resume: [] };
  limit.announced = true;
  const paused = limit.paused.length ? `${andList(limit.paused)} ${limit.paused.length > 1 ? "are" : "is"} paused` : "No workers were running";
  return { pause, resume: [], notice: `usage-limit: ${limit.by} hit the usage limit, which resets at ${resetPhrase(limit, now ?? limit.since)}. ${paused} and reviews wait until then` };
}

// A worker idling on a hung background command never wakes by itself, so it's nudged, then restarted, and only a worker that keeps hanging reaches the orchestrator.
function checkStall(task: Task, probes: Probes, check: Clock, cursor: Cursor, reasons: string[], nudge: Nudge[], restart: string[]): void {
  const stalls = cursor.stalls!;
  const replied = task.status === "running" ? probes.lastActivity?.(task) : undefined;
  if (replied === undefined) return void delete stalls[task.id];
  // A resumed worker's last reply is from before the wait, so its silence counts from the resume.
  const last = Math.max(replied, cursor.limitEnded ?? 0);
  const prev = stalls[task.id];
  const s = prev?.since === last ? prev : (stalls[task.id] = { since: last, nudged: false, escalated: false, cpu: prev?.cpu, measuredAt: prev?.measuredAt, busyAt: prev?.busyAt });
  const all = probes.processes?.(task) ?? [];
  const procs = all.filter((p) => !isWorker(p, task));
  const before = s.cpu;
  if (!before || check.now - before.at >= MIN_SAMPLE_MS) {
    if (before && busy(before, all, check.now, task)) s.busyAt = check.now;
    if (before) s.measuredAt = check.now;
    s.cpu = sample(procs, check.now);
  }
  // A watcher armed after a long silence has nothing to compare yet, and would restart a busy build as if it had hung.
  if (procs.length && s.measuredAt === undefined) return;
  const silent = check.now - last;
  const idle = check.now - Math.max(last, s.busyAt ?? 0);
  const command = (busy: boolean) => commandName(all, task, before ?? s.cpu!, busy);
  if ((idle >= 2 * check.stallMs || silent >= BUSY_STALLS * check.stallMs) && !s.escalated) {
    s.escalated = true;
    const restarts = cursor.restarts![task.id] ?? 0;
    if (restarts < MAX_RESTARTS) {
      cursor.restarts![task.id] = restarts + 1;
      restart.push(task.id);
      return;
    }
    const waiting = check.waiting?.(task.id) ?? [];
    const blocks = waiting.length ? `, and ${waiting.join(", ")} ${waiting.length > 1 ? "wait" : "waits"} on it` : "";
    const named = command(idle < 2 * check.stallMs);
    const on = idle < 2 * check.stallMs ? `, though ${named ? `"${named}" is` : "its commands are"} still using CPU` : named ? `, waiting on "${named}", which uses no CPU` : "";
    reasons.push(`stuck ${task.id}: hung again after ${restarts} restarts${on}${blocks}`);
  } else if (idle >= check.stallMs && !s.nudged) {
    s.nudged = true;
    nudge.push({ id: task.id, text: nudgeText(command(false), Math.round(idle / 60_000)) });
  }
}

export function nudgeText(command?: string, minutes?: number): string {
  const seen = command ? `"${command}" in your worktree has used no CPU for ${minutes} minutes, so it has most likely hung.` : "If you're waiting on a command, check it's still making progress: a test run that hasn't printed anything for minutes has usually hung.";
  return `You've done nothing for a while. ${seen} Kill it, then rerun it with a time limit, or report blocked with what you found. Never end your turn waiting on a command that has no time limit.`;
}

// The PR's branch is the start of each task stacked on it, so closing it leaves them with work that may never merge.
function stackedOnto(tasks: Task[], id: string): string {
  const ids = tasks.filter((t) => t.stackedOn === id).map((t) => t.id);
  return ids.length ? `, which ${ids.join(" and ")} ${ids.length > 1 ? "build" : "builds"} on` : "";
}

const POLL_MS = 30_000;
// gh calls cost rate limit, and PR changes are rarely urgent.
const GH_POLL_MS = 5 * 60_000;

export function trackedPrs(tasks: Task[], decisions: Decision[]): TrackedPr[] {
  const prs: TrackedPr[] = tasks.filter((t) => t.pr).map((t) => ({ key: t.id, number: t.pr!, base: t.base }));
  for (const n of new Set(decisions.flatMap((d) => (d.adr?.pr ? [d.adr.pr] : [])))) prs.push({ key: "decisions", number: n });
  return prs;
}

function ghPr(root: string, number: number): PrState | undefined {
  const r = run(["gh", "pr", "view", String(number), "--json", "state,comments,reviews,baseRefName,headRefName,headRefOid,isDraft,statusCheckRollup"], { cwd: root });
  if (r.code !== 0) return undefined;
  const pr = JSON.parse(r.stdout);
  return {
    state: pr.state, comments: pr.comments.length + pr.reviews.filter((x: { body: string }) => x.body).length, base: pr.baseRefName,
    head: pr.headRefName, sha: pr.headRefOid, draft: pr.isDraft, checks: checksOf(pr.statusCheckRollup ?? []),
  };
}

function ghFiles(root: string, number: number): string[] | undefined {
  const r = run(["gh", "pr", "view", String(number), "--json", "files"], { cwd: root });
  if (r.code !== 0) return undefined;
  try {
    const files = (JSON.parse(r.stdout) as { files?: { path: string }[] }).files ?? [];
    // gh lists at most 100 files, so a full list may be missing some.
    return files.length >= 100 ? undefined : files.map((f) => f.path);
  } catch {
    return undefined;
  }
}

function ghSuites(root: string, sha: string): Suite[] | undefined {
  const r = run(["gh", "api", `repos/{owner}/{repo}/commits/${sha}/check-suites?per_page=100`], { cwd: root });
  if (r.code !== 0) return undefined;
  try {
    const body = JSON.parse(r.stdout) as { check_suites?: { app?: { slug?: string }; status: string; latest_check_runs_count?: number }[] };
    return (body.check_suites ?? []).map((s) => ({ app: s.app?.slug ?? "", status: s.status, runs: s.latest_check_runs_count ?? 0 }));
  } catch {
    return undefined;
  }
}

// Cached per base commit, since only a merge into the base can change the answer, and the watcher asks on every poll of a PR with no checks.
export function repoCi(repo: Repo, base: string, cache: Map<string, boolean>, mergedHadChecks: (base: string) => boolean | undefined): boolean | undefined {
  const sha = run(["git", "-C", repo.root, "rev-parse", baseRef(repo, base)]).stdout.trim();
  if (!sha) return undefined;
  const key = `${base}@${sha}`;
  if (cache.has(key)) return cache.get(key);
  const ci = hasCi(workflowsAt(repo, sha), () => mergedHadChecks(base));
  if (ci !== undefined) cache.set(key, ci);
  return ci;
}

function workflowsAt(repo: Repo, sha: string): string[] {
  const files = run(["git", "-C", repo.root, "ls-tree", "--name-only", sha, ".github/workflows/"]).stdout.split("\n").filter((f) => /\.ya?ml$/.test(f));
  return files.map((f) => run(["git", "-C", repo.root, "show", `${sha}:${f}`]).stdout);
}

function ghMergedHadChecks(root: string, base: string): boolean | undefined {
  const r = run(["gh", "pr", "list", "--base", base, "--state", "merged", "--limit", "5", "--json", "statusCheckRollup"], { cwd: root });
  if (r.code !== 0) return undefined;
  try {
    return (JSON.parse(r.stdout) as { statusCheckRollup?: unknown[] }[]).some((pr) => !!pr.statusCheckRollup?.length);
  } catch {
    return undefined;
  }
}

// A closed or early-merged PR stays "pr-open" in the task's status, and foreman next must not start new work on its branch.
function recordPrs(repo: Repo, tasks: Task[], prs: TrackedPr[], seen: Record<string, PrState>): void {
  for (const { key, number } of prs) {
    const s = seen[`${number}`];
    const task = tasks.find((t) => t.id === key);
    if (!s || !task) continue;
    const event: Event = { type: "pr-seen", state: s.state, base: s.base };
    // Passes come every 30 seconds, and most see the same PR as the last one did.
    if (!Object.keys(next(task, event)).length) continue;
    try {
      transition(repo, key, event);
    } catch {}
  }
}

export type HeldDecisions = { number: number; gate: string[] };

/** The decisions PRs the merge gate held on the watcher's last poll. */
export function heldDecisions(repo: Repo): HeldDecisions[] {
  if (maxRisk(repo) === "none") return [];
  return trackedPrs([], loadDecisions(repo)).flatMap(({ number }) => {
    const pr = seenPr(repo, number);
    return pr?.state === "OPEN" && pr.gate?.length ? [{ number, gate: pr.gate }] : [];
  });
}

export type WaitForChange = (paths: string[], ms: number, signal?: AbortSignal) => Promise<void>;
export type Watching = { signal?: AbortSignal; notice?: (notice: string) => void; wait?: WaitForChange };

// Runs the watcher's passes until one finds something for the orchestrator, and returns that line.
export async function watchFor(repo: Repo, base: string, term: Terminal, { signal, notice, wait = waitForChange }: Watching = {}): Promise<string> {
  const lock = take(repo, "watcher");
  if (typeof lock === "string") return lock;
  mkdirSync(join(repo.foreman, "tasks"), { recursive: true });

  const cursorFile = join(repo.foreman, "watch.cursor");
  let cursor: Cursor = existsSync(cursorFile) ? JSON.parse(readFileSync(cursorFile, "utf8")) : { events: {} };
  const probes: Probes = {
    events: (id) => readEvents(repo, id),
    mainSha: () => run(["git", "-C", repo.root, "rev-parse", baseRef(repo, base)]).stdout.trim() || undefined,
    alive: (task) => (task.tab ? term.alive(task.tab) : true),
    lastActivity: (task) => history(repo, task).lastReply(),
    limit: (task) => history(repo, task).limit(),
    outlook: (task, pr) => outlook(repo, task, pr),
    clearance: (task, pr) => clearance(repo, task, pr),
    decisions: (pr, number) => decisionsOutlook(repo, base, pr, () => ghFiles(repo.root, number)),
    deliveredAt: (task) => lastDelivered(repo, task.id),
    spend: (tasks) => ({ costs: tasks.map((t) => taskCost(repo, t)), plan: planSpend(repo, loadTasks(repo)), budget: budgetOf(repo) }),
  };
  const stallMs = (loadConfig(repo).workers?.stallMinutes ?? STALL_MINUTES) * 60_000;
  const waiting = (id: string) => {
    const plan = loadPlan(repo);
    if (!plan?.approvedAt) return [];
    return readyTasks(plan, loadTasks(repo), maxWorkers(repo), stackable(repo)).waiting.filter((w) => new RegExp(`\\b${id}\\b`).test(w.reason)).map((w) => w.id);
  };
  let lastGh = 0;
  const ciCache = new Map<string, boolean>();
  let method: MergeMethod | undefined;
  const effects: Effects = {
    closed: (task) => void transition(repo, task.id, { type: "worker-closed" }),
    pause: (task, note) => pauseForLimit(repo, task, term, note),
    resume: (task) => void resume(repo, task.id, term, task.tab!.session, { prompt: resumePrompt(repo, task.id), note: "the usage limit reset" }),
    nudge: (task, text) => {
      sendToTask(repo, task, text, term);
      logRun(repo, task.id, "nudged", `no reply for ${stallMs / 60_000}m`);
    },
    restart: (task) => void restartWorker(repo, task, term, task.tab!.session, { note: `no reply for ${(2 * stallMs) / 60_000}m` }),
    merge: (pr) => {
      const failed = mergePr(repo.root, pr, (method ??= repoMergeMethod(repo.root)));
      // The decisions PR only adds records, so it neither counts toward the quota nor waits for the cooldown.
      if (!failed && pr.id !== "decisions") recordMerge(repo, pr);
      return failed;
    },
    paced: () => paceRefusal(repo),
    flip: ({ number, ready }) => ghFailure(run(["gh", "pr", "ready", String(number), ...(ready ? [] : ["--undo"])], { cwd: repo.root })),
    comment: ({ number, held }) => ghFailure(run(["gh", "pr", "comment", String(number), "--body", holdComment(held)], { cwd: repo.root })),
    stop: (task, note) => stopWorker(repo, task, term, "budget", note),
    sync: () => {
      const r = sync(repo, base, term);
      for (const id of r.retargeted) logRun(repo, id, "pr-updated", `moved to ${base} by the watcher's sync`);
      return needsOrchestrator(repo, base, r);
    },
    halted: () => ({ merge: mergeRefusal(repo), start: startRefusal(repo, "start a worker") }),
  };
  const watched = [join(repo.foreman, "tasks"), join(repo.root, ".git", "refs"), join(repo.root, ".git", "packed-refs")].filter(existsSync);
  const hasOrigin = run(["git", "-C", repo.root, "remote", "get-url", "origin"]).code === 0;

  try {
    for (;;) {
      if (signal?.aborted) return "watcher: stopped";
      const halted = startRefusal(repo, "watch the run");
      if (halted) return `halted: ${halted}`;
      // A reviewer that hits the limit records it itself, and the watcher pauses the workers on its next pass.
      const saved = cursor.limit ? undefined : loadLimit(repo);
      if (saved && saved.since > (cursor.limitEnded ?? 0)) cursor.limit = saved;
      const tasks = inFlight(loadTasks(repo));
      const ghDue = Date.now() - lastGh >= GH_POLL_MS;
      if (ghDue) lastGh = Date.now();
      // Merges happen on GitHub, so origin's base only moves here when it's fetched.
      if (ghDue && hasOrigin) run(["git", "-C", repo.root, "fetch", "-q", "origin", base]);
      const procs = new Map<string, Proc[]>();
      const live = tasks.filter((t) => existsSync(t.worktree));
      processesIn(live.map((t) => t.worktree)).forEach((list, i) => procs.set(live[i]!.id, list));
      const untidy = tidyAll(live, procs, cursor);
      let blocks: PermissionBlock[] = [];
      try {
        blocks = syncBlocks(repo, tasks);
      } catch {}
      const prs = trackedPrs(tasks, loadDecisions(repo)).filter((p) => !["MERGED", "CLOSED"].includes(cursor.prs?.[`${p.number}`]?.state ?? ""));
      // Asked once a pass, since every PR on the same base gets the same answer.
      const required = new Map<string, string[] | undefined>();
      // Read at every maxRisk, since a PR only leaves draft once its required checks pass.
      const requiredOn = (b: string) => (required.has(b) || required.set(b, requiredChecks(repo.root, b)), required.get(b));
      const result = scan(tasks, cursor, { ...probes, pr: ghDue ? (n) => ghPr(repo.root, n) : undefined, suites: (sha) => ghSuites(repo.root, sha), ci: (b) => repoCi(repo, b, ciCache, (b) => ghMergedHadChecks(repo.root, b)), required: requiredOn, processes: (t) => procs.get(t.id) ?? [], blocks: () => blocks }, prs, { now: Date.now(), stallMs, waiting });
      cursor = result.cursor;
      recordPrs(repo, tasks, prs, cursor.prs ?? {});
      result.reasons.unshift(...untidy);
      saveLimit(repo, cursor.limit);
      // The next pass polls GitHub straight away, so the usual merged line wakes the orchestrator.
      if (applyPass(result, tasks, effects, Date.now())) lastGh = 0;
      if (cursor.limit) cursor.held = [...(cursor.held ?? []), ...result.reasons.splice(0)];
      writeFileSync(cursorFile, JSON.stringify(cursor));
      if (result.notice) notice?.(result.notice);
      if (result.reasons.length) return result.reasons.join("; ");
      // A closed tab's line is in events.jsonl now, and waiting would hold it until the next file change or poll.
      if (lastGh && !result.closed.length) await wait(watched, POLL_MS, signal);
    }
  } finally {
    lock.release();
  }
}

const ghFailure = (r: { code: number; stdout: string; stderr: string }): string | undefined => (r.code === 0 ? undefined : (r.stderr || r.stdout).trim().split("\n")[0] || `gh exited with ${r.code}`);

// deliver logs pr-opened or pr-updated, and the run log outlives the watcher's cursor, which only the watcher writes.
function lastDelivered(repo: Repo, id: string): number | undefined {
  const entry = readRunLog(repo).findLast((e) => e.task === id && (e.what === "pr-opened" || e.what === "pr-updated"));
  return entry ? Date.parse(entry.at) : undefined;
}

export const resumePrompt = (repo: Repo, id: string) =>
  `Foreman paused you while the account waited for its usage limit to reset, and it has reset now. Run git status to see where you left off, then carry on with your brief at ${join(taskDir(repo, id), "brief.md")}.`;

// Stops what each worktree's old runs left behind, and drops it from the pass's process lists so it can't make a worker look busy.
function tidyAll(tasks: Task[], procs: Map<string, Proc[]>, cursor: Cursor): string[] {
  const reasons: string[] = [];
  const unstoppable = new Set(cursor.unstoppable ?? []);
  for (const task of tasks) {
    const r = tidy(task, procs.get(task.id)!);
    const gone = new Set(r.stopped.map((p) => p.pid));
    procs.set(task.id, procs.get(task.id)!.filter((p) => !gone.has(p.pid)));
    // Reporting a process Foreman can't stop on every pass would wake the orchestrator every 30 seconds.
    const fresh = r.failed.filter((p) => !unstoppable.has(p.pid));
    if (fresh.length) reasons.push(`leftover ${task.id}: ${unstoppableLine(fresh)}`);
    for (const p of r.failed) unstoppable.add(p.pid);
  }
  cursor.unstoppable = [...unstoppable].filter(pidAlive);
  return reasons;
}

const waitForChange: WaitForChange = async (paths, ms, signal) => {
  if (signal?.aborted) return;
  const proc = Bun.spawn(["fswatch", "-1", "-r", "-l", "0.5", ...paths], { stdout: "ignore", stderr: "ignore" });
  let timer: Timer | undefined;
  let onAbort = () => {};
  const stopped = new Promise<void>((r) => signal?.addEventListener("abort", (onAbort = () => r()), { once: true }));
  await Promise.race([proc.exited, stopped, new Promise((r) => (timer = setTimeout(r, ms)))]);
  signal?.removeEventListener("abort", onAbort);
  clearTimeout(timer);
  proc.kill();
};

export const watcherArmed = (repo: Repo) => holder(repo, "watcher") !== undefined;

// What GitHub said about a PR on the watcher's last poll, so status and the pane can tell a PR with no checks from one whose checks haven't run.
export function seenPr(repo: Repo, number: number): PrState | undefined {
  try {
    const cursor: Cursor = JSON.parse(readFileSync(join(repo.foreman, "watch.cursor"), "utf8"));
    return cursor.prs?.[`${number}`];
  } catch {
    return undefined;
  }
}
