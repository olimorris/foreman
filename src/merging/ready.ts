import { maxRisk, type PrView } from "../automerge.ts";
import { decide, rulesFor, tooRiskyText, type Hold, type Outlook, type Rules } from "../outlook.ts";
import type { Repo } from "../paths.ts";
import type { Task } from "../state.ts";
import { reasonText } from "./gate.ts";

/**
 * Whether a task's PR has been cleared to leave draft. held lists why it waits for the user, for the PR comment.
 * Unjudged is a PR Foreman doesn't flip at all, such as a closed one or one on another branch.
 */
export type Clearance = { state: "ready" } | { state: "draft"; held?: string[] } | { state: "unjudged" };

/** Ready only once the reviewer approved and the merge gate passes, at any maxRisk, so no task PR is ready without a passing gate. */
export function clearance(repo: Repo, task: Task, pr: PrView): Clearance {
  if (!judged(task, pr)) return { state: "unjudged" };
  let rules: Rules;
  try {
    rules = rulesFor(repo, task, maxRisk(repo));
  } catch (err) {
    return { state: "draft", held: [`Foreman couldn't read its merge settings: ${err instanceof Error ? err.message : String(err)}`] };
  }
  return clear(task, pr, rules);
}

const judged = (task: Task, pr: PrView): boolean => pr.state === "OPEN" && !!pr.sha && pr.head === `foreman/${task.id}`;

// The pace and foreman halt only say when Foreman merges, not whether the PR passed, so neither keeps it in draft.
export function clear(task: Task, pr: PrView, rules: Rules): Clearance {
  if (!judged(task, pr)) return { state: "unjudged" };
  // At "none" the user merges every PR, so the risk rule has nothing to hold back, and every other rule still applies.
  const o = decide(task, { ...pr, draft: false }, { ...rules, maxRisk: rules.maxRisk === "none" ? "high" : rules.maxRisk, pace: undefined });
  if (o.state === "merge") return { state: "ready" };
  if (o.state === "user") return { state: "draft", held: heldLines(o) };
  return { state: "draft" };
}

function heldLines(o: Extract<Outlook, { state: "user" }>): string[] {
  return [...(o.hold ? [holdReason(o.hold)] : []), ...(o.gate ?? []).map(reasonText)];
}

function holdReason(hold: Hold): string {
  if ("breaking" in hold) return `it's a breaking change: ${hold.breaking}`;
  if ("tooRisky" in hold) return tooRiskyText(hold);
  if (!hold.protected.length) return "it may touch a protected path, as its changed files couldn't be listed";
  return `it touches protected paths ${hold.protected.join(", ")}`;
}

/** The PR comment for a hold, naming every reason so the latest comment is the whole story. */
export function holdComment(held: string[]): string {
  return [
    "Foreman keeps this PR in draft, because:",
    "",
    ...held.map((h) => `- ${h}`),
    "",
    "Foreman marks it ready for review once nothing holds it. To take it over yourself, mark it ready for review and merge it. Foreman leaves it ready until a new commit lands.",
  ].join("\n");
}
