import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "./config.ts";
import { lastDone } from "./events.ts";
import { must, run } from "./exec.ts";
import { loadDecisions, sameId, type Decision } from "./ledger.ts";
import { decisionStanding, outsideBrief } from "./merging/beyond.ts";
import { callsFor } from "./questions.ts";
import { taskDir, type Repo } from "./paths.ts";
import { CONVENTIONAL } from "./brief.ts";
import { loadPlan, stackable } from "./plan.ts";
import { latest, rounds, type PrDraft, type Shot, type Verdict } from "./rounds.ts";
import { findTask, inFlight, loadTasks, type Task } from "./state.ts";
import { diffBase } from "./base.ts";
import { isMerged as markedMerged, transition } from "./lifecycle.ts";
import { offParent } from "./sync.ts";
import { taskCost } from "./cost.ts";
import { history } from "./sessions.ts";
import { agent } from "./agents/index.ts";

export type { Shot } from "./rounds.ts";
export type PacketInput = {
  task: Task; intent: string; doneNote?: string; test?: string[]; assumptions?: string[]; stat: string; verdict: Verdict; round: number;
  decisions: string[]; calls?: string[]; outside?: string[] | "unreadable"; shots: Shot[]; shotsNote?: string; buildsOn?: Task; draft?: PrDraft;
};

export function section(md: string, heading: string): string {
  const parts = md.split(/^## /m);
  const hit = parts.find((p) => p.startsWith(`${heading}\n`) || p.trim() === heading);
  return hit ? hit.slice(heading.length).trim() : "";
}

const image = (src?: string) => (src ? (src.startsWith("http") ? `<img src="${src}" width="400">` : `\`${src}\``) : "none");

export type Models = { worker: string[]; reviewer: string[] };

const names = (ids: string[]) => [...new Set(ids.map((id) => agent().modelName(id)))].join(" and ") || "an unrecorded model";

function buildsOnNote(parent: Task, base: string): string {
  const name = parent.pr ? `#${parent.pr}` : parent.branch;
  const target = parent.pr ? `${name}'s branch` : parent.branch;
  return `This builds on ${name} and should merge after it. It targets ${target}, so the diff shows only this change. Foreman moves it to ${base} once ${name} merges.`;
}

const intentText = (p: PacketInput) => p.intent || "(the brief has no Intent section)";

// The user's pull-request skill writes the top of the PR, and Foreman's own sections follow it.
const opening = (p: PacketInput) => (p.draft
  ? [p.draft.description.trim(), "", "## Intent", "", intentText(p), ""]
  : [
    "## Description",
    "",
    ...(p.buildsOn ? [buildsOnNote(p.buildsOn, p.task.base), ""] : []),
    intentText(p),
    "",
    ...(p.doneNote ? [p.doneNote, ""] : []),
    p.stat ? "```\n" + p.stat + "\n```" : "No committed changes.",
    "",
    "## How to test",
    "",
    ...(p.test?.length ? p.test.map((s, i) => `${i + 1}. ${s}`) : ["The worker gave no steps."]),
    "",
  ]);

function decisionLines(decisions: string[], calls: string[]): string[] {
  const all = [...decisions, ...calls];
  if (!all.length) return ["None."];
  const note = calls.length ? ["", "Foreman made the calls marked as its own while it built this, without stopping to ask. Approving this PR agrees with them. To change one, comment on this PR."] : [];
  return [...all.map((d) => `- ${d}`), ...note];
}

function outsideLines(outside: string[] | "unreadable"): string[] {
  if (outside === "unreadable") return ["## Outside the brief", "", "Foreman couldn't list the changed files to check them against the task's owned paths, so it won't merge this PR.", ""];
  if (!outside.length) return [];
  return ["## Outside the brief", "", "These files are outside the task's owned paths, so Foreman won't merge this PR:", "", ...outside.map((f) => `- \`${f}\``), ""];
}

export function renderPacket(p: PacketInput & { models: Models; cost?: number }): string {
  const revisions = p.task.revisions ?? 0;
  return [
    ...(p.draft && p.buildsOn ? [buildsOnNote(p.buildsOn, p.task.base), ""] : []),
    ...opening(p),
    "## Assumptions",
    "",
    ...(p.assumptions?.length ? p.assumptions.map((s) => `- ${s}`) : ["None: the brief settled every choice."]),
    "",
    "## Decisions",
    "",
    ...decisionLines(p.decisions, p.calls ?? []),
    "",
    ...outsideLines(p.outside ?? []),
    "## AI Usage",
    "",
    "AI made this PR.",
    "",
    `**Tools and models used:** ${agent().name} with Foreman. Worker: ${names(p.models.worker)}. Reviewer: ${names(p.models.reviewer)}.${p.cost ? ` Cost: about $${p.cost.toFixed(2)} at list prices.` : ""}`,
    "",
    `**How the AI output was reviewed:** a separate reviewer session checked the diff${p.shots.length ? " and before and after screenshots" : ""} against the intent above. It approved in round ${p.round}${revisions ? ` after ${revisions} revision round(s)` : ""}: ${p.verdict.summary}`,
    "",
    "## Screenshots",
    "",
    ...(p.shots.length
      ? ["| Screen | Before | After |", "| --- | --- | --- |", ...p.shots.map((s) => `| ${s.name} | ${image(s.before)} | ${image(s.after)} |`)]
      : [p.shotsNote ?? "None: the brief names no screens."]),
    ...(p.shots.length && p.shotsNote ? ["", p.shotsNote] : []),
    "",
    "## Risk",
    "",
    `**${p.verdict.risk}**${p.verdict.risk_note ? `: ${p.verdict.risk_note}` : ""}`,
    "",
    breakingText(p.verdict),
    "",
  ].join("\n");
}

// A verdict from before the reviewer judged breaking changes says so, rather than claiming the change is safe.
export function breakingText(v: Pick<Verdict, "breaking" | "breaking_note">): string {
  if (v.breaking === undefined) return "**Breaking change:** not judged, as the reviewer's verdict predates the question.";
  if (!v.breaking) return "**Breaking change:** no.";
  const why = v.breaking_note?.trim().replace(/\.$/, "");
  return `**Breaking change:** yes.${why ? ` ${why[0]!.toUpperCase()}${why.slice(1)}.` : ""} Foreman won't merge it, so it waits for you.`;
}

function approvedRound(repo: Repo, task: Task): { verdict: Verdict; round: number; dir: string; shots: Shot[] } {
  const r = latest(repo, task);
  if (!r?.verdict) throw new Error(`${task.id} has no finished review. Call review for ${task.id} first`);
  if (r.verdict.verdict !== "approve") throw new Error(`${task.id}'s latest review (round ${r.n}) asked for changes, so there's nothing to deliver yet`);
  return { verdict: r.verdict, round: r.n, dir: r.dir, shots: r.shots };
}

// GitHub has no API for PR image uploads, so screenshots go to a side branch and the packet links them by commit.
export function uploadShots(repo: Repo, shots: Shot[], prefix: string, nwo: string): Shot[] {
  const git = (args: string[], env?: Record<string, string>) => must(["git", "-C", repo.root, ...args], { env }).trim();
  const branch = "foreman-screenshots";
  run(["git", "-C", repo.root, "fetch", "-q", "origin", `${branch}:refs/remotes/origin/${branch}`]);
  const parent = run(["git", "-C", repo.root, "rev-parse", "--verify", "-q", `refs/remotes/origin/${branch}`]).stdout.trim();
  const env = { GIT_INDEX_FILE: join(mkdtempSync(join(tmpdir(), "foreman-index-")), "index") };
  git(parent ? ["read-tree", parent] : ["read-tree", "--empty"], env);
  const path = (s: Shot, side: "before" | "after") => `${prefix}/${side}/${s.name}.png`;
  for (const s of shots) for (const side of ["before", "after"] as const) {
    if (s[side]) git(["update-index", "--add", "--cacheinfo", `100644,${git(["hash-object", "-w", s[side]!])},${path(s, side)}`], env);
  }
  const tree = git(["write-tree"], env);
  const commit = git(["commit-tree", tree, ...(parent ? ["-p", parent] : []), "-m", `Screenshots for ${prefix}`]);
  git(["push", "-q", "origin", `${commit}:refs/heads/${branch}`]);
  const url = (s: Shot, side: "before" | "after") => (s[side] ? `https://github.com/${nwo}/blob/${commit}/${path(s, side)}?raw=true` : undefined);
  return shots.map((s) => ({ name: s.name, before: url(s, "before"), after: url(s, "after") }));
}

// Sync marks the parent merged and asks the worker to rebase, and deliver can come before the next sync sees the rebase, when the parent's branch may already be gone.
export function parentOf(repo: Repo, task: Task, dryRun = false): { buildsOn?: Task; movedOff: boolean } {
  const parent = task.stackedOn ? findTask(repo, task.stackedOn) : undefined;
  if (!parent || !markedMerged(parent)) return { buildsOn: parent, movedOff: false };
  if (!offParent(repo, task, parent)) {
    throw new Error(`${parent.id} merged into ${task.base}, but ${task.id}'s branch still carries ${parent.id}'s commits. Call sync, wait for ${task.id}'s rebased line, then deliver again`);
  }
  if (!dryRun) transition(repo, task.id, { type: "unstacked" });
  return { movedOff: true };
}

// Only the watcher marks a task PR ready, once the merge gate passes, so a new commit must not land on a PR that's ready for an older one.
// Returns what to add to deliver's note when GitHub refuses, as it does in repos that allow no drafts, so the revision is still pushed.
function draftBeforePush(repo: Repo, pr: number, branch: string): string {
  const view = JSON.parse(must(["gh", "pr", "view", String(pr), "--json", "isDraft,headRefOid"], { cwd: repo.root })) as { isDraft?: boolean; headRefOid?: string };
  const head = must(["git", "-C", repo.root, "rev-parse", branch]).trim();
  if (view.isDraft || view.headRefOid === head) return "";
  const r = run(["gh", "pr", "ready", String(pr), "--undo"], { cwd: repo.root });
  if (r.code === 0) return "";
  const why = (r.stderr || r.stdout).trim().split("\n")[0] || `gh exited with ${r.code}`;
  return `. Foreman couldn't put PR #${pr} back to draft before pushing (${why}), so it shows as ready for review though the merge gate hasn't judged the new commit`;
}

// GitHub refuses drafts in private repos on some plans, and a task PR that can't open at all would stop the run.
function openPr(root: string, args: string[]): { url: string; draftNote: string } {
  const draft = run(["gh", "pr", "create", "--draft", ...args], { cwd: root });
  if (draft.code === 0) return { url: draft.stdout.trim().split("\n").at(-1)!, draftNote: "" };
  if (!/draft/i.test(draft.stderr + draft.stdout)) throw new Error(`gh pr create --draft failed (${draft.code}): ${(draft.stderr || draft.stdout).trim()}`);
  const url = must(["gh", "pr", "create", ...args], { cwd: root }).trim().split("\n").at(-1)!;
  return { url, draftNote: ". GitHub doesn't allow draft PRs in this repo, so it opened ready for review, and Foreman can't hold it in draft until the merge gate passes" };
}

export type Delivery = { packet: string; title: string; pr?: number; url?: string; note: string };

export function deliver(repo: Repo, id: string, opts: { dryRun?: boolean; title?: string } = {}): Delivery {
  const { verdict, round, dir, shots: local } = approvedRound(repo, findTask(repo, id));
  const { buildsOn, movedOff } = parentOf(repo, findTask(repo, id), !!opts.dryRun);
  const task = findTask(repo, id);
  const brief = readFileSync(join(taskDir(repo, id), "brief.md"), "utf8");
  const done = lastDone(repo, id);
  const doneNote = done?.note;
  const stat = run(["git", "-C", repo.root, "diff", "--stat", `${diffBase(repo, task)}...${task.branch}`]).stdout.trimEnd();
  const touched = loadDecisions(repo).filter((d) => d.by === id || verdict.decisions_touched.some((t) => (t.match(/\bD-?\d+\b/gi) ?? []).some((x) => sameId(x, d.id))));
  const line = (d: Decision) => `${d.id} ${d.title} (${decisionStanding(d)}${d.adr ? `, ADR ${d.adr.number}` : ""})`;
  const decisions = touched.filter((d) => !d.decidedBy).map(line);
  const calls = [
    ...touched.filter((d) => d.decidedBy).map(line),
    ...callsFor(repo, id).map((q) => `Foreman's call${q.question ? ` on "${q.question.replace(/\.$/, "")}"` : ""}: ${q.call}`),
  ];
  const planned = loadPlan(repo)?.tasks.find((t) => t.id === id)?.title ?? task.title ?? "";
  const drafted = verdict.pr?.title.trim();
  const useDraft = !opts.title && !!drafted && CONVENTIONAL.test(drafted);
  const title = opts.title ?? (useDraft ? drafted! : planned);
  const titleNote = !opts.title && drafted && !useDraft ? `. The pull-request skill's title "${drafted}" isn't a conventional commit, so the PR uses the task's title` : "";
  if (!CONVENTIONAL.test(title)) throw new Error(`PR titles must be conventional commits. Call deliver again with a title such as "feat: add tags to notes"`);

  const origin = run(["git", "-C", repo.root, "remote", "get-url", "origin"]).code === 0;
  const nwo = origin && !opts.dryRun ? run(["gh", "repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"], { cwd: repo.root }) : undefined;
  const github = nwo?.code === 0 ? nwo.stdout.trim() : undefined;

  let shots = local;
  let shotsNote: string | undefined = shots.length ? `Screenshots are on the machine that ran the review, in \`${dir}\`.` : undefined;
  if (shots.length && github && loadConfig(repo).screenshots?.inPRs === "branch") {
    shots = uploadShots(repo, shots, `${id}/round-${round}`, github);
    shotsNote = undefined;
  }
  const packet = join(taskDir(repo, id), "pr.md");
  writeFileSync(packet, renderPacket({ task, intent: section(brief, "Intent"), doneNote, test: done?.test, assumptions: done?.assumptions, stat, verdict, round, decisions, calls, outside: outsideBrief(repo, task) ?? "unreadable", shots, shotsNote, buildsOn, draft: verdict.pr?.description.trim() ? verdict.pr : undefined, models: { worker: history(repo, task).models(), reviewer: [...new Set(rounds(repo, task).flatMap((r) => r.models))] }, cost: taskCost(repo, task).total }));

  if (opts.dryRun) return { packet, title, note: `wrote the PR packet to ${packet}${titleNote}` };
  if (!origin) return { packet, title, note: `this repo has no origin remote, so nothing was pushed. The PR packet is at ${packet}${titleNote}` };
  const undraftedNote = task.pr && github ? draftBeforePush(repo, task.pr, task.branch) : "";
  must(["git", "-C", repo.root, "push", "-q", "--force-with-lease", "origin", `${task.branch}:refs/heads/${task.branch}`]);
  if (!github) return { packet, title, note: `pushed ${task.branch}, but gh can't see a GitHub repo for origin. Open the PR by hand with the body in ${packet}${titleNote}` };

  if (task.pr) {
    must(["gh", "pr", "edit", String(task.pr), "--body-file", packet, ...(useDraft ? ["--title", title] : []), ...(movedOff ? ["--base", task.base] : [])], { cwd: repo.root });
    transition(repo, id, { type: "pr-updated" });
    const stacked = inFlight(loadTasks(repo)).filter((t) => t.stackedOn === id).map((t) => t.id);
    const restack = stacked.length ? `. ${stacked.join(", ")} ${stacked.length > 1 ? "build" : "builds"} on this branch, so call sync to ask ${stacked.length > 1 ? "their workers" : "its worker"} to rebase` : "";
    return { packet, title, pr: task.pr, note: `pushed ${task.branch} and refreshed PR #${task.pr}${undraftedNote}${restack}${titleNote}` };
  }
  const { url, draftNote } = openPr(repo.root, ["--base", buildsOn?.branch ?? task.base, "--head", task.branch, "--title", title, "--body-file", packet]);
  const pr = Number(url.match(/\/pull\/(\d+)/)?.[1]);
  transition(repo, id, { type: "pr-opened", pr });
  const started = new Set(loadTasks(repo).map((t) => t.id));
  const next = stackable(repo) ? loadPlan(repo)?.tasks.filter((t) => t.deps.includes(id) && !started.has(t.id)).map((t) => t.id) ?? [] : [];
  return { packet, title, pr, url, note: `opened PR #${pr}: ${url}${draftNote}${next.length ? `. Call next, which can start ${next.join(", ")} on top of it` : ""}${titleNote}` };
}
