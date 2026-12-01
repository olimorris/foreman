import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DEFAULT_README, detectAdr, highestNumber, layoutReadme, renderAdr, supersede, withLayout, type AdrConvention, type AdrLayout } from "./adr.ts";
import { adrConvention, ledgerOnly, loadConfig } from "./config.ts";
import { writeIndex } from "./decisions.ts";
import { must, run } from "./exec.ts";
import { loadDecisions, updateDecision, type Decision } from "./ledger.ts";
import { worktreeDir, type Repo } from "./paths.ts";
import { adrLayout, loadSkills } from "./skills.ts";
import { baseRef } from "./base.ts";
import { snapshot } from "./snapshot.ts";

export type PlannedFile = { file: string; content: string; from?: string };
export type Recorded = Record<string, { number: number; file: string }>;
export type AdrPlan = { files: PlannedFile[]; recorded: Recorded };
export type AdrBatch = AdrPlan & { branch: string; pr?: number };

export type Chosen = { conv: AdrConvention; readme: string };

// A folder that already has records keeps its own convention. Only a new one takes the adr skill's layout.
export function chooseConvention(root: string, configured: AdrConvention | undefined, layout: AdrLayout | undefined): Chosen | undefined {
  const found = detectAdr(root);
  if (found) return { conv: found, readme: DEFAULT_README };
  if (!configured) return undefined;
  if (!layout) return { conv: configured, readme: DEFAULT_README };
  const conv = withLayout(configured, layout);
  return { conv, readme: layoutReadme(conv, layout) };
}

export function planAdrs(root: string, conv: AdrConvention, decisions: Decision[], reserved: number[] = [], readme = DEFAULT_README): AdrPlan {
  const files: PlannedFile[] = [];
  const recorded: Recorded = {};
  if (conv.readme && !existsSync(join(root, conv.readme))) files.push({ file: conv.readme, content: readme });
  let n = Math.max(highestNumber(root, conv), ...reserved);
  const replacedBy = new Map<number, number[]>();
  for (const d of decisions) {
    n += 1;
    const adr = renderAdr(conv, n, d.title, d.body, d.slug);
    files.push(adr);
    recorded[d.id] = { number: n, file: adr.file };
    for (const old of d.supersedes) replacedBy.set(old, [...(replacedBy.get(old) ?? []), n]);
  }
  const existing = existsSync(join(root, conv.dir)) ? readdirSync(join(root, conv.dir)) : [];
  for (const [old, by] of replacedBy) {
    const name = existing.find((f) => Number(f.match(/^(\d+)[-_]/)?.[1]) === old);
    if (!name) throw new Error(`ADR ${old} isn't in ${conv.dir}, so it can't be superseded`);
    const from = `${conv.dir}/${name}`;
    files.push({ ...supersede(conv, from, readFileSync(join(root, from), "utf8"), by), from });
  }
  return { files, recorded };
}

// Numbers on main can lag numbers already claimed by open PRs, and reusing one makes those PRs conflict.
export function numbersInOpenPrs(root: string, conv: AdrConvention): number[] {
  const r = run(["gh", "pr", "list", "--state", "open", "--limit", "100", "--json", "files"], { cwd: root });
  if (r.code !== 0) throw new Error(`couldn't list open PRs to avoid their ADR numbers: ${r.stderr.trim()}`);
  return parseOpenPrNumbers(JSON.parse(r.stdout), conv);
}

export function parseOpenPrNumbers(prs: { files?: { path: string }[] }[], conv: AdrConvention): number[] {
  const dirs = [conv.dir, ...(conv.supersededDir ? [conv.supersededDir] : [])];
  return prs.flatMap((pr) => (pr.files ?? []).flatMap((f) => {
    const m = f.path.match(/^(.*)\/(\d+)[-_][^/]+\.md$/);
    return m && dirs.includes(m[1]!) ? [Number(m[2])] : [];
  }));
}

export const LEDGER_ONLY = "the user keeps decisions only in Foreman's ledger (decisions.record is \"ledger\" in .foreman/config.json), so there are no ADR files and no decisions PR. Only the user changes that, with foreman interview";

export type WriteOptions = { dryRun: boolean; push: boolean; base: string; reserved?: number[] };

export function writeAdrs(repo: Repo, opts: WriteOptions): AdrBatch {
  const decisions = loadDecisions(repo).filter((d) => d.status === "accepted" && !d.adr);
  if (!decisions.length) throw new Error("no accepted decisions are waiting to be recorded");
  const config = loadConfig(repo);
  if (ledgerOnly(config)) throw new Error(LEDGER_ONLY);
  const configured = adrConvention(config);
  const layout = adrLayout(loadSkills(repo));
  const stamp = new Date().toISOString().slice(0, 16).replace(/\D/g, "");
  const branch = `foreman/decisions-${stamp}`;

  if (opts.push) run(["git", "-C", repo.root, "fetch", "-q", "origin", opts.base]);
  const ref = baseRef(repo, opts.base);

  if (opts.dryRun) {
    const snap = snapshot(repo, ref, configured ? [configured.dir] : ["docs", "doc", "adr", "decisions", ".adr-dir"]);
    const chosen = chooseConvention(snap, configured, layout);
    if (!chosen) throw new Error("this repo has no ADR folder. Call adr with action init first");
    return { branch, ...planAdrs(snap, chosen.conv, decisions, opts.reserved ?? numbersInOpenPrs(repo.root, chosen.conv), chosen.readme) };
  }

  const wt = worktreeDir(repo, `decisions-${stamp}`);
  must(["git", "-C", repo.root, "worktree", "add", "-q", "-b", branch, wt, ref]);
  try {
    const chosen = chooseConvention(wt, configured, layout);
    if (!chosen) throw new Error("this repo has no ADR folder. Call adr with action init first");
    const reserved = opts.reserved ?? (opts.push ? numbersInOpenPrs(repo.root, chosen.conv) : []);
    const { files, recorded } = planAdrs(wt, chosen.conv, decisions, reserved, chosen.readme);
    for (const f of files) {
      if (f.from && f.from !== f.file) {
        mkdirSync(dirname(join(wt, f.file)), { recursive: true });
        must(["git", "-C", wt, "mv", f.from, f.file]);
      }
      mkdirSync(dirname(join(wt, f.file)), { recursive: true });
      writeFileSync(join(wt, f.file), f.content);
    }
    must(["git", "-C", wt, "add", "-A"]);
    const title = prTitle(decisions, recorded);
    must(["git", "-C", wt, "commit", "-q", "-m", title]);
    let pr: number | undefined;
    if (opts.push) {
      must(["git", "-C", wt, "push", "-q", "-u", "origin", branch]);
      const url = must(["gh", "pr", "create", "--base", opts.base, "--head", branch, "--title", title, "--body", prBody(decisions, recorded)], { cwd: wt }).trim();
      pr = Number(url.match(/\/pull\/(\d+)/)?.[1]) || undefined;
    }
    for (const d of decisions) updateDecision(repo, d.id, { adr: { ...recorded[d.id]!, pr } });
    writeIndex(repo, opts.base);
    return { branch, files, recorded, pr };
  } finally {
    run(["git", "-C", repo.root, "worktree", "remove", "--force", wt]);
  }
}

export const TITLE_LIMIT = 60;
// A leading "While" or "If" reads badly after "on", and the clause after it names the topic.
const LEADING = /^(while|when|if|since|because|although|whenever|once)\s+/i;
const TRAILING = new Set(["the", "a", "an", "of", "to", "and", "or", "but", "for", "in", "on", "with", "is", "are", "so", "that", "as", "at", "by", "from"]);

// Cuts a decision's title to a topic of at most `room` characters, at a word boundary and not on a dangling "the" or "of".
export function topicOf(title: string, room: number): string {
  let text = title.trim().replace(LEADING, "").split(/[,;:]/)[0]!.trim();
  if (/^[A-Z][a-z]*(\s|$)/.test(text)) text = text[0]!.toLowerCase() + text.slice(1);
  if (text.length > room) text = text.slice(0, room + 1).replace(/\s+\S*$/, "");
  const words = text.split(/\s+/).filter(Boolean);
  while (words.length > 1 && TRAILING.has(words.at(-1)!.toLowerCase())) words.pop();
  return words.join(" ").slice(0, room).replace(/[\s.,;:!?"'()-]+$/, "");
}

// Short, since the title becomes the squash commit on the base branch. The full titles go in the description.
export function prTitle(ds: Decision[], recorded: Recorded): string {
  const numbers = ds.map((d) => recorded[d.id]!.number);
  if (ds.length > 1) return `docs: record ADRs ${numbers[0]} to ${numbers.at(-1)}`;
  const head = `docs: record ADR ${numbers[0]}`;
  const topic = topicOf(ds[0]!.title, TITLE_LIMIT - head.length - " on ".length);
  return topic ? `${head} on ${topic}` : head;
}

function prBody(ds: Decision[], recorded: Recorded): string {
  return [
    "Docs only. Records decisions accepted while Foreman workers were running.",
    "",
    ...ds.map((d) => `- ADR ${recorded[d.id]!.number}: ${d.title} (${d.id}, proposed by ${d.by})`),
  ].join("\n");
}
