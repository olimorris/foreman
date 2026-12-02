import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Repo } from "./paths.ts";
import { jsonStore } from "./store.ts";

export type DecisionStatus = "proposed" | "accepted" | "rejected";

export type Decision = {
  id: string;
  title: string;
  body: string;
  paths: string[];
  supersedes: number[];
  slug?: string;
  status: DecisionStatus;
  by: string;
  createdAt: string;
  resolvedAt?: string;
  reason?: string;
  decidedBy?: "foreman";
  adr?: { number: number; file: string; pr?: number };
};

export type Proposal = { title: string; body: string; paths: string[]; supersedes: number[]; slug?: string; by: string };

// Ids were once written D-51 and Q-3, and those records and question lines are still on disk, so D-51 and D51 must find the same one.
export const idNumber = (id: string) => Number(id.trim().replace(/^[A-Za-z]+-?/, ""));
export const sameId = (a: string, b: string) => a.trim()[0]?.toUpperCase() === b.trim()[0]?.toUpperCase() && idNumber(a) === idNumber(b);
export const nextId = (prefix: string, ids: string[]) => `${prefix}${Math.max(0, ...ids.map(idNumber).filter(Number.isFinite)) + 1}`;

export const decisionsDir = (repo: Repo) => join(repo.foreman, "decisions");
export const recordPath = (repo: Repo, id: string) => join(decisionsDir(repo), `${id}.md`);
// Each decision's record is rewritten with the ledger, so the Markdown a worker opens always matches it.
const ledger = (repo: Repo) => jsonStore<{ decisions: Decision[] }>(join(decisionsDir(repo), "ledger.json"), () => ({ decisions: [] }), ({ decisions }) => {
  for (const d of decisions) writeFileSync(recordPath(repo, d.id), renderRecord(d));
});

export function loadDecisions(repo: Repo): Decision[] {
  return ledger(repo).read().decisions ?? [];
}

export function findDecision(repo: Repo, id: string): Decision {
  const d = loadDecisions(repo).find((x) => sameId(x.id, id));
  if (!d) throw new Error(`no decision ${id}`);
  return d;
}

function withDecisions<T>(repo: Repo, fn: (decisions: Decision[]) => T): T {
  return ledger(repo).update((saved) => fn((saved.decisions ??= [])));
}

export function propose(repo: Repo, p: Proposal): Decision {
  if (!p.title.trim() || !p.body.trim()) throw new Error("a proposal needs a title and a body");
  return withDecisions(repo, (decisions) => {
    const d: Decision = { id: nextId("D", decisions.map((x) => x.id)), ...p, status: "proposed", createdAt: new Date().toISOString() };
    decisions.push(d);
    return d;
  });
}

export function updateDecision(repo: Repo, id: string, patch: Partial<Decision>): Decision {
  return withDecisions(repo, (decisions) => {
    const d = decisions.find((x) => sameId(x.id, id));
    if (!d) throw new Error(`no decision ${id}`);
    return Object.assign(d, patch);
  });
}

function renderRecord(d: Decision): string {
  return [
    `# ${d.id}: ${d.title}`,
    "",
    `- Status: ${d.status}${d.reason ? ` (${d.reason})` : ""}`,
    `- Proposed by: ${d.by}`,
    ...(d.decidedBy ? [`- Decided by: Foreman during the run. ${d.status === "rejected" ? "The user can ask for it again" : "The user can overrule it"} from the task's PR.`] : []),
    `- Paths: ${d.paths.length ? d.paths.join(", ") : "whole repo"}`,
    ...(d.supersedes.length ? [`- Supersedes: ${d.supersedes.map((n) => `ADR ${n}`).join(", ")}`] : []),
    ...(d.adr ? [`- Recorded as: ${d.adr.file}${d.adr.pr ? ` (PR #${d.adr.pr})` : ""}`] : []),
    "",
    d.body.trim(),
    "",
  ].join("\n");
}
