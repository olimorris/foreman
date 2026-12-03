import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { budgetOf, planSpending, usd } from "./cost.ts";
import { lastDone, type TaskEvent } from "./events.ts";
import { loadDecisions, type Decision } from "./ledger.ts";
import type { Repo } from "./paths.ts";
import { loadPlan, type Plan } from "./plan.ts";
import { outsideBrief } from "./merging/beyond.ts";
import { gateLines, outlook } from "./outlook.ts";
import { loadQuestions, type Question } from "./questions.ts";
import { latest, type Verdict } from "./rounds.ts";
import { loadTasks, type Task } from "./state.ts";
import { isFinished, isMerged } from "./lifecycle.ts";
import { run } from "./exec.ts";
import { loadTogether, renderTogether, staleness, type Together } from "./together.ts";
import { andList } from "./text.ts";
import { heldDecisions, seenPr, type HeldDecisions } from "./watch.ts";

export type Ready = { task: Task; title: string; verdict?: Verdict; done?: TaskEvent; blocks: string[]; gate?: string[]; quota?: boolean; outside?: string[] | "unreadable" };
export type Away = { question: Question } | { decision: Decision };
export type Unfinished = { id: string; title: string; reason: string };
export type SummaryInput = {
  title: string; ready: Ready[]; merged: string[]; unfinished: Unfinished[];
  calls: string[]; away: Away[]; asking: Question[]; cut: string[]; open: Decision[]; spent: number; limit?: number;
  heldDecisions?: HeldDecisions[];
  together?: { result: Together; stale: string[] };
};

const RISK = { high: 0, medium: 1, low: 2 } as const;
const riskRank = (r: Ready) => RISK[r.verdict?.risk ?? "medium"];

// PRs other tasks wait on come first, because nothing behind them can start until they merge. Then riskier work, while there's time to fix it.
// A stacked PR can only merge after the one it builds on, so it never comes before it.
export function reviewOrder(ready: Ready[]): Ready[] {
  const ranked = [...ready].sort((a, b) => b.blocks.length - a.blocks.length || riskRank(a) - riskRank(b));
  const out: Ready[] = [];
  const place = (r: Ready) => {
    if (out.includes(r)) return;
    const parent = ranked.find((p) => p.task.id === r.task.stackedOn);
    if (parent) place(parent);
    out.push(r);
  };
  ranked.forEach(place);
  return out;
}

function why(r: Ready, parent?: Ready): string {
  if (r.task.stackedOn) return ` - builds on ${parent?.task.pr ? `#${parent.task.pr} (${r.task.stackedOn})` : r.task.stackedOn}, so merge it after that`;
  if (r.blocks.length) return ` - ${andList(r.blocks)} ${r.blocks.length === 1 ? "waits" : "wait"} for this, so it goes first`;
  if (r.verdict && r.verdict.risk !== "low") return ` - risk ${r.verdict.risk}, so review it early`;
  return "";
}

export function renderSummary(s: SummaryInput): string {
  const ordered = reviewOrder(s.ready);
  const held = s.ready.filter((r) => r.gate?.length).length;
  const gated = held ? ` ${held} held, so Foreman won't merge ${held > 1 ? "them" : "it"}.` : "";
  const quotaHeld = s.ready.filter((r) => r.quota).map((r) => `${r.task.pr ? `#${r.task.pr} ` : ""}${r.title} (${r.task.id})`);
  const stuck = s.unfinished.length ? ` ${s.unfinished.length} task(s) not finished.` : "";
  return [
    `# Run summary: ${s.title}`,
    "",
    `${s.ready.length} PR(s) ready, ${usd(s.spent)} spent${s.limit !== undefined ? ` of ${usd(s.limit)}` : ""}.${gated}${stuck}`,
    "",
    "## Review in this order",
    "",
    ...(ordered.length ? ordered.flatMap((r, i) => [
      `${i + 1}. **${r.task.pr ? `#${r.task.pr} ` : ""}${r.title}** (${r.task.id})${why(r, ordered.find((p) => p.task.id === r.task.stackedOn))}`,
      ...(r.done?.test?.length ? ["   - Test:", ...r.done.test.map((t) => `     - ${t}`)] : ["   - Test: the worker gave no steps"]),
      ...(r.done?.assumptions ?? []).map((a) => `   - Check: ${a}`),
      ...outsideLines(r),
      ...(r.gate ?? []).map((g) => `   - ${g.replace(/^held/, "Held")}`),
      `   - Risk: ${r.verdict?.risk ?? "not reviewed"}${r.verdict?.risk_note ? `. ${r.verdict.risk_note}` : ""}`,
    ]) : ["Nothing is ready yet."]),
    "",
    ...(s.together ? renderTogether(s.together.result, s.together.stale) : []),
    ...(quotaHeld.length ? ["## Held by the merge quota", "", `Foreman merged its limit of PRs in this run (perRun), so ${andList(quotaHeld)} wait${quotaHeld.length === 1 ? "s" : ""} for you to merge ${quotaHeld.length === 1 ? "it" : "them"}.`, ""] : []),
    ...(s.merged.length ? ["## Already merged", "", andList(s.merged), ""] : []),
    ...(s.unfinished.length ? ["## Not finished", "", ...s.unfinished.map((u) => `- **${u.title}** (${u.id}): ${u.reason}`), ""] : []),
    ...(s.calls.length ? ["## Calls Foreman made for you", "", ...s.calls.map((c) => `- ${c}`), ""] : []),
    ...(s.away.length ? ["## Calls Foreman made during the run", "", ...s.away.map(awayCall), ""] : []),
    ...(s.open.length || s.asking.length || s.cut.length || s.heldDecisions?.length
      ? [
        "## Still open", "",
        ...s.asking.map((q) => `- ${q.id}${q.task ? ` (${q.task})` : ""}: ${q.question} Waiting for your answer.`),
        ...(s.heldDecisions ?? []).map((d) => `- The decisions PR #${d.number} is ${d.gate.join(", and ")}`),
        ...s.open.map((d) => `- ${d.id}: ${d.title}. Proposed by ${d.by} and not decided yet.`),
        ...s.cut.map((c) => `- Out of scope: ${c}`), "",
      ]
      : []),
  ].join("\n");
}

function outsideLines({ outside }: Ready): string[] {
  if (outside === "unreadable") return ["   - Outside its owned paths: its changed files couldn't be listed"];
  return outside?.length ? [`   - Outside its owned paths: ${andList(outside)}`] : [];
}

function awayCall(a: Away): string {
  if ("decision" in a) {
    const d = a.decision;
    if (d.status === "rejected") return `- ${d.by}: Foreman rejected ${d.id}, ${d.title.replace(/\.$/, "")}${d.reason ? `: ${d.reason.replace(/\.$/, "")}` : ""}. To change it, comment on ${d.by}'s PR.`;
    return `- ${d.by}: Foreman accepted ${d.id}, ${d.title.replace(/\.$/, "")}. To undo it, comment on ${d.by}'s PR or tell Foreman to overrule ${d.id}.`;
  }
  const q = a.question;
  return `- ${q.task ? `${q.task}: ` : ""}${q.question ? `${q.question} ` : ""}Foreman's call: ${q.call!.replace(/\.$/, "")}.`;
}

const UNFINISHED: Record<string, string> = {
  running: "still being built",
  done: "finished and waiting for review",
  blocked: "blocked",
  "needs-decision": "waiting for a decision",
};

export function gather(repo: Repo, plan: Plan | undefined): SummaryInput {
  const tasks = loadTasks(repo);
  const titleOf = (id: string) => plan?.tasks.find((t) => t.id === id)?.title ?? lastDone(repo, id)?.note ?? id;
  const merged = tasks.filter(isMerged).map((t) => t.id);
  const ready: Ready[] = [];
  const unfinished: Unfinished[] = [];
  for (const task of tasks.filter((t) => !isFinished(t))) {
    const verdict = latest(repo, task)?.verdict;
    if (task.pr || (task.status === "done" && verdict?.verdict === "approve")) {
      const blocks = plan?.tasks.filter((p) => p.deps.includes(task.id) && !merged.includes(p.id)).map((p) => p.id) ?? [];
      const merging = task.pr ? outlook(repo, task, seenPr(repo, task.pr)) : undefined;
      const gate = merging ? gateLines(merging) : [];
      const held = merging && "gate" in merging && merging.gate?.some((r) => r.why === "out-of-scope" || r.why === "scope-unreadable");
      // The held line already names them.
      const outside = held ? [] : outsideBrief(repo, task) ?? "unreadable";
      const quota = merging && "gate" in merging && merging.gate?.some((r) => r.why === "quota-reached");
      ready.push({ task, title: titleOf(task.id), verdict, done: lastDone(repo, task.id), blocks, ...(gate.length ? { gate } : {}), ...(quota ? { quota } : {}), ...(outside.length ? { outside } : {}) });
    } else unfinished.push({ id: task.id, title: titleOf(task.id), reason: `${UNFINISHED[task.status] ?? task.status}${task.workerClosed ? ", worker closed" : ""}` });
  }
  for (const p of plan?.tasks ?? []) if (!tasks.some((t) => t.id === p.id)) unfinished.push({ id: p.id, title: p.title, reason: "not started" });
  const result = loadTogether(repo);
  const prs = tasks.filter(hasOpenPr)
    .map((t) => ({ id: t.id, pr: t.pr!, branch: t.branch, sha: run(["git", "-C", repo.root, "rev-parse", "--verify", "-q", t.branch]).stdout.trim() }));
  const decisions = loadDecisions(repo);
  const questions = loadQuestions(repo);
  const spent = planSpending(repo, tasks).usd;
  return {
    title: plan?.title ?? "Foreman tasks", ready, merged, unfinished, calls: plan?.calls ?? [], cut: plan?.cut ?? [],
    // A question about a decision already shows as that open decision.
    asking: questions.filter((q) => !q.answeredAt && !q.decision),
    // An overruled decision is the user's answer now, so it's no longer a call to check.
    away: [
      ...decisions.filter((d) => d.decidedBy).map((decision) => ({ decision })),
      ...questions.filter((q) => q.by === "foreman").map((question) => ({ question })),
    ],
    open: decisions.filter((d) => d.status === "proposed"), spent, limit: budgetOf(repo).plan, heldDecisions: heldDecisions(repo),
    ...(result && prs.length ? { together: { result, stale: staleness(result, prs) } } : {}),
  };
}

const ESC = (code: string) => (s: string) => `\x1b[${code}m${s}\x1b[0m`;
const BOLD = ESC("1");
const HEADING = ESC("1;33");
const CODE = ESC("36");

// The summary is written for GitHub-style Markdown, so the terminal copy turns its marks into colour instead of showing asterisks and hashes.
export function forTerminal(md: string): string {
  return md.split("\n").map((line) => {
    const heading = line.match(/^#{1,3} (.+)$/);
    if (heading) return HEADING(heading[1]!);
    return line.replace(/\*\*(.+?)\*\*/g, (_m, s) => BOLD(s)).replace(/`([^`]+)`/g, (_m, s) => CODE(s));
  }).join("\n");
}

// -F prints a short summary without opening the pager, -X leaves it on screen after q so its PR numbers can be copied, and -R lets the colour through.
export async function page(text: string): Promise<void> {
  // Ctrl-C reaches the pager too, and if Foreman exits first, less keeps the terminal with nothing behind it.
  const ignore = () => {};
  process.on("SIGINT", ignore);
  try {
    const proc = Bun.spawn(["sh", "-c", process.env.PAGER || "less"], {
      stdin: "pipe", stdout: "inherit", stderr: "inherit",
      env: { ...process.env, LESS: `${process.env.LESS ?? ""} -FRX`.trim() },
    });
    proc.stdin.write(text + "\n");
    await proc.stdin.end();
    if ((await proc.exited) !== 0) console.log(text);
  } finally {
    process.off("SIGINT", ignore);
  }
}

// A task keeps its PR open while its worker is blocked, over budget or fixing review feedback.
const hasOpenPr = (t: Task) => !!t.pr && !isFinished(t);

export function openPrs(repo: Repo): Task[] {
  return reviewOrder(gather(repo, loadPlan(repo)).ready).map((r) => r.task).filter(hasOpenPr);
}

export function writeSummary(repo: Repo): string {
  const path = join(repo.foreman, "summary.md");
  writeFileSync(path, renderSummary(gather(repo, loadPlan(repo))));
  return path;
}

export const summaryText = (repo: Repo) => `wrote ${writeSummary(repo)}`;
