import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readEvents } from "./events.ts";
import { findDecision, nextId, sameId } from "./ledger.ts";
import type { Repo } from "./paths.ts";
import { locked } from "./store.ts";

// A question waits for the user until they answer. A call is one Foreman made itself, recorded so it shows in the task's PR.
export type Question = {
  id: string;
  question: string;
  call?: string;
  task?: string;
  decision?: string;
  askedAt: string;
  answeredAt?: string;
  answer?: string;
  by?: "user" | "foreman";
};

const questionsPath = (repo: Repo) => join(repo.foreman, "questions.jsonl");

// Each line is a whole question as it stood then, so an answer is one appended line and the last line for an id wins.
export function loadQuestions(repo: Repo): Question[] {
  const path = questionsPath(repo);
  if (!existsSync(path)) return [];
  const byId = new Map<string, Question>();
  for (const line of readFileSync(path, "utf8").split("\n").filter(Boolean)) {
    try {
      const q = JSON.parse(line) as Question;
      byId.set(q.id, q);
    } catch {}
  }
  return [...byId.values()];
}

export const openQuestions = (repo: Repo) => loadQuestions(repo).filter((q) => !q.answeredAt);

export const callsFor = (repo: Repo, task: string) => loadQuestions(repo).filter((q) => q.by === "foreman" && q.task === task);

function withQuestions(repo: Repo, fn: (questions: Question[]) => Question): Question {
  return locked(questionsPath(repo), () => {
    const q = fn(loadQuestions(repo));
    appendFileSync(questionsPath(repo), JSON.stringify(q) + "\n");
    return q;
  });
}

const questionId = (questions: Question[]) => nextId("Q", questions.map((x) => x.id));

export function ask(repo: Repo, q: { question: string; call?: string; task?: string; decision?: string }, at = new Date()): Question {
  if (!q.question.trim()) throw new Error("ask needs the question you're putting to the user");
  const decision = q.decision ? findDecision(repo, q.decision) : undefined;
  if (decision && decision.status !== "proposed") throw new Error(`${decision.id} isn't waiting for a decision`);
  return withQuestions(repo, (questions) => ({ id: questionId(questions), ...q, ...(decision ? { decision: decision.id } : {}), call: q.call?.trim() || undefined, askedAt: at.toISOString() }));
}

export function answer(repo: Repo, id: string, given: string): Question {
  if (!given.trim()) throw new Error("answer needs the user's answer in their words");
  return withQuestions(repo, (questions) => {
    const q = questions.find((x) => sameId(x.id, id));
    if (!q) throw new Error(`no question ${id}`);
    if (q.answeredAt) throw new Error(`${q.id} is already answered`);
    return { ...q, answeredAt: new Date().toISOString(), answer: given.trim(), by: "user" };
  });
}

// The worker's question is whatever its last report asked, so the PR shows what the call answers.
function workerQuestion(repo: Repo, task: string): string {
  const last = readEvents(repo, task).at(-1);
  return last && (last.type === "blocked" || last.type === "needs-decision") ? last.note ?? "" : "";
}

export function recordCall(repo: Repo, task: string, call: string, at = new Date()): Question {
  if (!call.trim()) throw new Error("a call needs the decision you made, in one line");
  const question = workerQuestion(repo, task);
  return withQuestions(repo, (questions) => ({
    id: questionId(questions), question, call: call.trim(), task, askedAt: at.toISOString(), answeredAt: at.toISOString(), answer: call.trim(), by: "foreman",
  }));
}

export function settleQuestions(repo: Repo, decision: string, outcome: string): void {
  for (const q of openQuestions(repo).filter((x) => x.decision && sameId(x.decision, decision))) answer(repo, q.id, outcome);
}

export const questionTag = (q: Question) => {
  const about = [q.task, q.decision].filter(Boolean);
  return `${q.id}${about.length ? ` (${about.join(", ")})` : ""}`;
};

export function waitingLines(questions: Question[]): string[] {
  return questions.filter((q) => !q.answeredAt).map((q) => `${questionTag(q)}: ${q.question}${q.call ? ` Foreman suggests: ${q.call.replace(/\.$/, "")}.` : ""}`);
}
