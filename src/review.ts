import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ReviewLaunch } from "./agent.ts";
import { agent, agentName } from "./agents/index.ts";
import { alwaysRules, breakingRule, loadConfig, neverRules, type MaxRisk } from "./config.ts";
import { maxRisk } from "./automerge.ts";
import { indexPath, writeIndex } from "./decisions.ts";
import { lastDone } from "./events.ts";
import { must, run, type Result, type RunOptions } from "./exec.ts";
import { limitLine, loadLimit, saveLimit, waitForReset, type Sleep } from "./limits.ts";
import { pluginRoot, sharedPrompt, taskDir, worktreeDir, type Repo } from "./paths.ts";
import type { Terminal } from "./terminal.ts";
import { sendToTask } from "./send.ts";
import { capture, parseScreens, type Capture } from "./shots.ts";
import { checkModel } from "./brief.ts";
import { originalPath, taskLabel } from "./spawn.ts";
import { findTask, loadTasks, type Task } from "./state.ts";
import { diffBase } from "./base.ts";
import { transition } from "./lifecycle.ts";
import { budgetLeft } from "./cost.ts";
import { loadSkills, prSkill, PR_SKILL, skillFolders, type Skill } from "./skills.ts";
import { latest, roundDir, roundFiles, rounds, type Verdict } from "./rounds.ts";
import { startRefusal } from "./halt/state.ts";

export const MAX_REVISIONS = 2;

export type { Issue, PrDraft, Verdict } from "./rounds.ts";

export const VERDICT_SCHEMA = {
  type: "object",
  required: ["verdict", "summary", "issues", "risk", "risk_note", "breaking", "breaking_note", "decisions_touched"],
  properties: {
    verdict: { enum: ["approve", "changes"] },
    summary: { type: "string" },
    issues: {
      type: "array",
      items: {
        type: "object",
        required: ["where", "intent", "problem", "expected"],
        properties: {
          where: { type: "string" },
          screenshot: { type: "string" },
          intent: { type: "string" },
          problem: { type: "string" },
          expected: { type: "string" },
        },
      },
    },
    risk: { enum: ["low", "medium", "high"] },
    risk_note: { type: "string" },
    breaking: { type: "boolean" },
    breaking_note: { type: "string" },
    decisions_touched: { type: "array", items: { type: "string" } },
  },
};

export function verdictSchema(draftPr: boolean) {
  if (!draftPr) return VERDICT_SCHEMA;
  const pr = { type: "object", required: ["title", "description"], properties: { title: { type: "string" }, description: { type: "string" } } };
  return { ...VERDICT_SCHEMA, properties: { ...VERDICT_SCHEMA.properties, pr } };
}

export function startReview(repo: Repo, id: string, term: Terminal, session = term.currentSession()): void {
  const task = findTask(repo, id);
  const halted = startRefusal(repo, `review ${id}`);
  if (halted) throw new Error(halted);
  reviewerModel(repo);
  const target = session ?? task.tab?.session;
  if (!target) throw new Error(`review opens a tab, but this session isn't running inside ${term.name} and ${id} has no tab to open it beside`);
  term.open(target, `review ${taskLabel(task)}`, task.worktree, [join(pluginRoot, "bin", "foreman"), "review-run", id], false);
}

export type ReviewDeps = { reviewer?: (cmd: string[], opts: RunOptions) => Result; sleep?: Sleep; now?: () => number; say?: (line: string) => void };

export async function runReview(repo: Repo, id: string, deps: ReviewDeps = {}): Promise<string> {
  const { reviewer = run, now = () => Date.now(), say = console.log } = deps;
  const hold = { sleep: deps.sleep, now, onWait: (l: Parameters<typeof limitLine>[0]) => say(`${limitLine(l, now())}, so the review of ${id} starts then`) };
  let model: string | undefined;
  try {
    model = reviewerModel(repo);
  } catch (err) {
    const line = `failed before round ${(findTask(repo, id).reviews ?? 0) + 1}: ${(err as Error).message}`;
    transition(repo, id, { type: "reviewed", note: line });
    return line;
  }
  await waitForReset(repo, hold);
  // Read after the wait, since a halt during a usage-limit wait must still stop the review.
  const halted = startRefusal(repo, `review ${id}`);
  if (halted) {
    const line = `didn't start round ${(findTask(repo, id).reviews ?? 0) + 1}: ${halted}`;
    transition(repo, id, { type: "reviewed", note: line });
    return line;
  }
  const task = transition(repo, id, { type: "review-started" });
  const round = task.reviews!;
  const dir = roundDir(repo, id, round);
  const files = roundFiles(dir);
  mkdirSync(dir, { recursive: true });
  try {
    const left = budgetLeft(repo, loadTasks(repo), id);
    if (left.reason) throw new Error(left.reason);
    const shots = await screenshots(repo, task, dir);
    // The user's local base branch lags behind merged PRs, which would put other tasks' work in this diff.
    const base = diffBase(repo, task);
    const diff = files.diff;
    writeFileSync(diff, must(["git", "-C", task.worktree, "diff", `${base}...HEAD`]));
    const stat = must(["git", "-C", task.worktree, "diff", "--shortstat", `${base}...HEAD`]).trim();
    const dirty = must(["git", "-C", task.worktree, "status", "--porcelain"]).trim();
    const config = loadConfig(repo);
    const prompt = reviewPrompt({ task, against: against(task), round, diff, stat, dirty, shots, index: writeIndex(repo, task.base), previous: previousVerdict(repo, task, round), done: lastDone(repo, id), brief: join(taskDir(repo, id), "brief.md"), original: existsSync(originalPath(repo, id)) ? readFileSync(originalPath(repo, id), "utf8") : undefined, never: neverRules(config), always: alwaysRules(config), maxRisk: maxRisk(repo), breaking: breakingRule(config), skills: loadSkills(repo) });
    writeFileSync(files.prompt, prompt);

    const env = { FOREMAN_ROLE: "reviewer", FOREMAN_AGENT: agentName() };
    let r = reviewer(reviewerCommand(repo, id, left.usd, model), { cwd: task.worktree, stdin: prompt, env });
    // A review gives up at the usage limit instead of waiting, so the round waits for the reset and runs again.
    for (let hit = agent().readReview(r.stdout, r.stderr, now()).limit; hit; hit = agent().readReview(r.stdout, r.stderr, now()).limit) {
      if (!loadLimit(repo)) saveLimit(repo, { since: hit.at, resetsAt: hit.resetsAt, ...(hit.guessed ? { guessed: true } : {}), by: `${id}'s reviewer`, paused: [] });
      await waitForReset(repo, { ...hold, until: hit });
      const room = budgetLeft(repo, loadTasks(repo), id);
      if (room.reason) throw new Error(room.reason);
      r = reviewer(reviewerCommand(repo, id, room.usd, model), { cwd: task.worktree, stdin: prompt, env });
    }
    writeFileSync(files.reviewer, r.stdout || r.stderr);
    const verdict = parseVerdict(r.stdout);
    if (r.code !== 0 || !verdict) throw new Error(`the reviewer returned no verdict (exit ${r.code}); see ${files.reviewer}`);
    writeFileSync(files.verdict, JSON.stringify(verdict, null, 2) + "\n");
    writeFileSync(files.feedback, renderFeedback(verdict, round));
    const line = verdictLine(verdict, round, task.revisions ?? 0);
    transition(repo, id, { type: "reviewed", note: line });
    return line;
  } catch (err) {
    const line = `failed in round ${round}: ${err instanceof Error ? err.message : err}`;
    transition(repo, id, { type: "reviewed", note: line });
    return line;
  }
}

// Every review with a bad model would fail, each one counted as a round, so the check runs before a round starts.
export function reviewerModel(repo: Repo): string | undefined {
  const model = loadConfig(repo).models?.reviewer;
  try {
    if (model !== undefined) checkModel(model);
  } catch (err) {
    throw new Error(`models.reviewer in .foreman/config.json: ${(err as Error).message}`);
  }
  return model;
}

export function reviewLaunch(repo: Repo, id: string, budget?: number, model?: string): ReviewLaunch {
  return {
    prompt: sharedPrompt("reviewer"),
    schema: verdictSchema(!!prSkill(loadSkills(repo))),
    ...(model ? { model } : {}),
    ...(budget !== undefined ? { budget } : {}),
    grants: { allowShell: [], denyShell: [], readDirs: [taskDir(repo, id), join(repo.foreman, "decisions"), ...skillFolders(repo)] },
  };
}

export const reviewerCommand = (repo: Repo, id: string, budget?: number, model?: string): string[] => agent().reviewCommand(reviewLaunch(repo, id, budget, model));

export function parseVerdict(stdout: string): Verdict | undefined {
  for (const c of agent().readReview(stdout, "", Date.now()).answers) {
    try {
      const v = typeof c === "string" ? JSON.parse(c) : c;
      if (v && (v.verdict === "approve" || v.verdict === "changes") && typeof v.summary === "string" && Array.isArray(v.issues)) {
        return { risk: "medium", risk_note: "", decisions_touched: [], ...v };
      }
    } catch {}
  }
  return undefined;
}

function previousVerdict(repo: Repo, task: Task, before: number): string | undefined {
  const earlier = rounds(repo, task).filter((r) => r.n < before && r.verdict).at(-1);
  return earlier && roundFiles(earlier.dir).verdict;
}

export function verdictLine(v: Verdict, round: number, revisions: number): string {
  if (v.verdict === "approve") return `approve, round ${round}, risk ${v.risk}${v.breaking ? ", breaking" : ""}: ${v.summary}`;
  const limit = revisions >= MAX_REVISIONS ? " - revision limit reached, escalate to the user" : "";
  return `changes, round ${round}, ${v.issues.length} issue(s)${limit}: ${v.summary}`;
}

export function renderFeedback(v: Verdict, round: number): string {
  return [
    `Review round ${round} found ${v.issues.length} thing(s) to fix against your brief's intent:`,
    "",
    ...v.issues.flatMap((i, n) => [
      `${n + 1}. ${i.where}${i.screenshot ? ` (screenshot: ${i.screenshot})` : ""}`,
      `   Intent: ${i.intent}`,
      `   Problem: ${i.problem}`,
      `   Expected: ${i.expected}`,
      "",
    ]),
    "Fix these within your owned paths, commit, then report done again.",
    "",
  ].join("\n");
}

export function sendFeedback(repo: Repo, id: string, term: Terminal): string {
  const task = findTask(repo, id);
  const round = task.reviews ?? 0;
  const verdict = latest(repo, task)?.verdict;
  if (!verdict) throw new Error(`${id} has no finished review`);
  if (verdict.verdict === "approve") throw new Error(`round ${round} approved ${id}, so there's no feedback to send`);
  const revisions = task.revisions ?? 0;
  if (revisions >= MAX_REVISIONS) {
    throw new Error(`${id} has had ${revisions} revision rounds. Escalate to the user with the screenshots in ${roundDir(repo, id, round)} instead`);
  }
  if (task.workerClosed) throw new Error(`${id}'s worker has closed, so it can't take the feedback. Resume it first`);
  sendToTask(repo, task, renderFeedback(verdict, round), term);
  transition(repo, id, { type: "feedback" });
  return `sent round ${round} feedback to ${id} (revision ${revisions + 1} of ${MAX_REVISIONS})`;
}

async function screenshots(repo: Repo, task: Task, dir: string): Promise<Capture & { before?: string; after?: string; note?: string }> {
  const cfg = loadConfig(repo).screenshots;
  const screens = parseScreens(readFileSync(join(taskDir(repo, task.id), "brief.md"), "utf8"));
  if (!screens.length) return { files: [], errors: [], note: "the brief names no screens" };
  if (!cfg) return { files: [], errors: [], note: "screenshots aren't configured for this repo" };

  const sha = must(["git", "-C", repo.root, "rev-parse", "--short=10", diffBase(repo, task)]).trim();
  const cache = join(repo.foreman, "cache", "shots", sha);
  const missing = screens.filter((s) => !existsSync(join(cache, `${s.name}.png`)));
  const errors: string[] = [];
  if (missing.length) {
    const wt = worktreeDir(repo, `base-${sha}`);
    if (!existsSync(wt)) must(["git", "-C", repo.root, "worktree", "add", "-q", "--detach", wt, sha]);
    try {
      errors.push(...(await capture(repo, cfg, wt, `base-${sha}`, missing, cache)).errors.map((e) => `before: ${e}`));
    } finally {
      run(["git", "-C", repo.root, "worktree", "remove", "--force", wt]);
    }
  }
  const { before, after } = roundFiles(dir);
  mkdirSync(before, { recursive: true });
  for (const s of screens) if (existsSync(join(cache, `${s.name}.png`))) cpSync(join(cache, `${s.name}.png`), join(before, `${s.name}.png`));
  const shot = await capture(repo, cfg, task.worktree, task.id, screens, after);
  return { files: shot.files, errors: [...errors, ...shot.errors.map((e) => `after: ${e}`)], before, after };
}

const handover = (id: string, done?: { test?: string[]; assumptions?: string[] }) => [
  `- How ${id}'s worker says the user should test it:`, ...(done?.test?.length ? done.test.map((s) => `  - ${s}`) : ["  - (no steps given)"]),
  `- Assumptions the worker made:`, ...(done?.assumptions?.length ? done.assumptions.map((s) => `  - ${s}`) : ["  - (none given)"]),
];

type PromptInput = {
  done?: { test?: string[]; assumptions?: string[] };
  task: Task; against: string; round: number; diff: string; stat: string; dirty: string; index: string; brief: string; original?: string; previous?: string; never: string[]; always: string[]; maxRisk?: MaxRisk; breaking: string[]; skills: Skill[];
  shots: Capture & { before?: string; after?: string; note?: string };
};

const against = (task: Task) => (task.stackedOn ? `${task.stackedOn}'s branch, which this task builds on` : task.base);

function reviewPrompt(p: PromptInput): string {
  const shots = p.shots.before
    ? [`- Screenshots: before (${p.against}) in ${p.shots.before}, after (this branch) in ${p.shots.after}, one PNG per screen named in the brief.`,
       ...p.shots.errors.map((e) => `  - Capture problem: ${e}`)]
    : [`- Screenshots: none, because ${p.shots.note}.`];
  return [
    `Review task ${p.task.id}, round ${p.round}.`,
    "",
    `- Brief: ${p.brief}. Its Intent section is the acceptance criteria.`,
    ...(p.original ? [`- Original request: the user's own words for this task, unedited, in the section below. Check the change against it as well as the brief. The item may be split across tasks or have parts the user left out of scope, so a part that isn't in the brief is not a conflict by itself. A conflict is where the brief contradicts, softens or adds to the part this task covers. That is an issue, with the clause of each in \`intent\`.`] : []),
    `- Decisions index: ${p.index}. Open a record only when the diff touches it.`,
    `- Diff against ${p.against}: ${p.diff} (${p.stat || "no committed changes"}).`,
    `- Uncommitted changes in the worktree: ${p.dirty ? `\n${p.dirty}` : "none"}`,
    ...shots,
    ...(p.previous ? [`- Previous review: ${p.previous}. Check each of its issues was fixed.`] : []),
    ...handover(p.task.id, p.done),
    `- Owned paths: ${p.task.owns.join(", ")}`,
    ...(p.never.length ? ["- This repo's never list. A change that breaks one of these is an issue:", ...p.never.map((r) => `  - ${r}`)] : []),
    ...(p.never.length && p.maxRisk !== undefined && p.maxRisk !== "none" ? [`- autonomy.merging.maxRisk is "${p.maxRisk}", so approving can mean Foreman merges this PR once its checks pass. A never rule about merging that this PR falls under is an issue.`] : []),
    ...(p.always.length ? ["- This repo's always list. A change that goes against one of these is an issue, unless a never rule forbids it:", ...p.always.map((r) => `  - ${r}`)] : []),
    `- Breaking: ${p.breaking.join(" ")} Set \`breaking\` against that, and Foreman won't merge a PR you mark breaking, whatever autonomy.merging.maxRisk says.`,
    ...skillsSection(p.skills),
    "",
    ...(p.original ? ["", "## Original request", "", p.original] : []),
    "",
    "Return the verdict.",
  ].join("\n");
}

function skillsSection(skills: Skill[]): string[] {
  if (!skills.length) return [];
  const draft = prSkill(skills)
    ? [`When you approve, draft the PR's title and description in \`pr\`, following the ${PR_SKILL} skill. Start from the intent and the worker's test steps. Foreman adds the intent, assumptions, decisions, screenshots, your verdict, the risk and whether it's breaking below your description, so leave those out of it.`, ""]
    : [];
  return [
    "",
    "## The user's skills",
    "",
    "Check the change against each skill below whose description fits reviewing code. A change that breaks one is an issue, with the skill's name and the rule it breaks in `intent`.",
    "",
    ...draft,
    ...skills.flatMap((s) => [`### ${s.name}`, "", `${s.description || "(no description)"} From ${s.path}.`, "", s.body, ""]),
  ];
}
