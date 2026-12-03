import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ADR_DIRS, listAdrs } from "./adr.ts";
import { adrConvention, ledgerOnly, loadConfig } from "./config.ts";
import { decisionsDir, findDecision, loadDecisions, recordPath, sameId, updateDecision, type Decision } from "./ledger.ts";
import { defaultBase, type Repo } from "./paths.ts";
import type { Terminal } from "./terminal.ts";
import { sendToTask } from "./send.ts";
import { baseRef } from "./base.ts";
import { snapshot } from "./snapshot.ts";
import { inFlight, loadTasks, type Task } from "./state.ts";
import { openQuestions, settleQuestions } from "./questions.ts";

const staticPrefix = (glob: string) => glob.split(/[*?[{]/)[0]!;

export function overlaps(a: string[], b: string[]): boolean {
  return !a.length || !b.length || shared(a, b).length > 0;
}

export function shared(a: string[], b: string[]): string[] {
  return a.filter((x) => b.some((y) => {
    const px = staticPrefix(x);
    const py = staticPrefix(y);
    return px.startsWith(py) || py.startsWith(px);
  }));
}

export function recipients(tasks: Task[], d: Decision): Task[] {
  return inFlight(tasks).filter((t) => t.id === d.by || overlaps(d.paths, t.owns));
}

export type Broadcast = { decision: Decision; sent: string[]; failed: string[] };

// The user confirmed intake drafts and answered asked questions, so only the rest are Foreman's call, which they can still change from the PR.
const foremansCall = (repo: Repo, d: Decision): boolean => d.by !== "orchestrator" && !openQuestions(repo).some((q) => q.decision && sameId(q.decision, d.id));

export function accept(repo: Repo, given: string, edits: Partial<Pick<Decision, "title" | "body" | "paths" | "slug" | "supersedes">>, term: Terminal): Broadcast {
  const current = findDecision(repo, given);
  const id = current.id;
  if (current.status !== "proposed") throw new Error(`${id} is already ${current.status}`);
  const clean = Object.fromEntries(Object.entries(edits).filter(([, v]) => v !== undefined && !(Array.isArray(v) && !v.length)));
  const foremans = foremansCall(repo, current);
  const d = updateDecision(repo, id, { ...clean, status: "accepted", resolvedAt: new Date().toISOString(), ...(foremans ? { decidedBy: "foreman" as const } : {}) });
  settleQuestions(repo, id, `accepted ${id}`);
  writeIndex(repo);
  const file = recordPath(repo, id);
  return broadcast(repo, recipients(loadTasks(repo), d), term, (t) =>
    t.id === d.by
      ? `Your proposal ${id} was accepted: ${d.title}. Final text: ${file}. Carry on with it.`
      : `Decision ${id} was accepted and touches your owned paths: ${d.title}. Read ${file} and adjust your work to match it.`,
    d,
  );
}

export function reject(repo: Repo, given: string, reason: string, term: Terminal): Broadcast {
  if (!reason.trim()) throw new Error("rejecting needs a reason the worker can act on");
  const current = findDecision(repo, given);
  const id = current.id;
  const overrule = current.status === "accepted" && current.decidedBy === "foreman";
  if (current.status !== "proposed" && !overrule) throw new Error(`${id} is already ${current.status}`);
  if (overrule && current.adr) throw new Error(`${id} is already written as ${current.adr.file}. Propose a decision that supersedes it instead`);
  // An overruled decision is the user's answer now, so it's no longer Foreman's call.
  const decidedBy = !overrule && foremansCall(repo, current) ? ("foreman" as const) : undefined;
  const d = updateDecision(repo, id, { status: "rejected", reason, resolvedAt: new Date().toISOString(), decidedBy });
  if (!overrule) settleQuestions(repo, id, `rejected ${id}: ${reason}`);
  writeIndex(repo);
  if (!overrule) {
    const proposer = inFlight(loadTasks(repo)).filter((t) => t.id === d.by);
    return broadcast(repo, proposer, term, () => `Your proposal ${id} (${d.title}) was rejected: ${reason}. Carry on without it.`, d);
  }
  // Every worker told about the acceptance may have built on it, so each one hears it's gone.
  return broadcast(repo, recipients(loadTasks(repo), d), term, () => `The user overruled decision ${id} (${d.title}), which Foreman accepted during the run: ${reason}. Undo any work that follows it.`, d);
}

function broadcast(repo: Repo, tasks: Task[], term: Terminal, message: (t: Task) => string, decision: Decision): Broadcast {
  const sent: string[] = [];
  const failed: string[] = [];
  for (const t of tasks) {
    try {
      sendToTask(repo, t, message(t), term);
      sent.push(t.id);
    } catch {
      failed.push(t.id);
    }
  }
  return { decision, sent, failed };
}

export const indexPath = (repo: Repo) => join(decisionsDir(repo), "index.md");

export function writeIndex(repo: Repo, base = defaultBase(repo)): string {
  const config = loadConfig(repo);
  const head = [
    "# Decisions",
    "",
    "One line each. Open a full record only when your work touches it. Propose a new one with Foreman's `propose` tool.",
    ...(config.context ? ["", `Domain terms: ${config.context}`] : []),
    "",
  ];
  const line = (d: Decision) => `- ${d.id}: ${d.title} - ${recordPath(repo, d.id)}`;
  let lines: string[];
  if (ledgerOnly(config)) {
    const accepted = loadDecisions(repo).filter((d) => d.status === "accepted");
    lines = [...head, "## Accepted", "", ...(accepted.length ? accepted.map(line) : ["- none yet"]), ""];
  } else {
    const dir = adrConvention(config)?.dir;
    const snap = snapshot(repo, baseRef(repo, base), dir ? [dir] : ADR_DIRS);
    const adrDir = dir ?? ADR_DIRS.find((d) => existsSync(join(snap, d)));
    const adrs = adrDir ? listAdrs(snap, adrDir) : [];
    const inRepo = new Set(adrs.map((a) => a.file));
    const pending = loadDecisions(repo).filter((d) => d.status === "accepted" && !(d.adr && inRepo.has(d.adr.file)));
    lines = [
      ...head,
      `## In the repo${adrDir ? ` (${adrDir})` : ""}`,
      "",
      ...(adrs.length ? adrs.map((a) => `- ADR ${a.number}: ${a.title} - ${a.file}`) : ["- none yet"]),
      "",
      "## Accepted, not in the repo yet",
      "",
      ...(pending.length ? pending.map(line) : ["- none"]),
      "",
    ];
  }
  mkdirSync(decisionsDir(repo), { recursive: true });
  writeFileSync(indexPath(repo), lines.join("\n"));
  return indexPath(repo);
}

export function findContext(root: string): string | undefined {
  return ["CONTEXT.md", "docs/CONTEXT.md"].find((p) => existsSync(join(root, p)));
}
