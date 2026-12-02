import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { defaultConvention, detectAdr, type AdrConvention } from "./adr.ts";
import type { InterviewLaunch } from "./agent.ts";
import { agent, agentName } from "./agents/index.ts";
import { baseRef } from "./base.ts";
import { adrConvention, ASK_ABOUT, autonomy, breakingOf, DEFAULT_BREAKING, decisionsMeaning, ledgerOnly, loadConfig, MAX_RISKS, mergeLimits, mergingMeaning, neverRules, protectedGlobs, saveConfig, type AskAbout, type Breaking, type Config, type Decisions, type MaxRisk, type MergeLimits, type Merging } from "./config.ts";
import { budgetOf, overageLine, parseOverage } from "./cost.ts";
import { run } from "./exec.ts";
import { toolServer } from "./mcp.ts";
import { limitWords, suggestedPolicy } from "./merging/policy.ts";
import { defaultBase, pluginRoot, type Repo } from "./paths.ts";
import { adrLayout, adrSkill, loadSkills, type Skill } from "./skills.ts";
import { snapshot } from "./snapshot.ts";

/** How the repo records accepted decisions: in the ADR folder it has, in a new one, or only in Foreman's ledger. */
export type Recording = { kind: "existing"; dir: string } | { kind: "new"; dir: string } | { kind: "ledger" };

/** What the interview session proposes. The CLI writes it only once the user confirms. An overage of "" means none, and an empty breaking means the default definition. */
export type Proposal = { merging: MaxRisk; decisions: AskAbout; overage: string; recording: Recording; breaking: Breaking; never: string[]; policy?: ProposedPolicy };

/** The merge policy rules the interview settled. null takes a rule out, and one left out stays as it is. */
export type ProposedPolicy = { [K in keyof MergeLimits]?: MergeLimits[K] | null } & { protect?: string[] | null };

export const NEW_ADR_DIR = "docs/decisions";

const proposalFile = (repo: Repo) => join(repo.foreman, "interview.json");

function word<T extends string>(value: unknown, allowed: readonly T[], name: string): T {
  if (allowed.includes(value as T)) return value as T;
  throw new Error(`${name} must be ${allowed.slice(0, -1).map((w) => `"${w}"`).join(", ")} or "${allowed.at(-1)}", not ${JSON.stringify(value)}`);
}

// The tool checks everything the CLI will write, so a mistake reaches the session, which can fix it with the user.
export function parseProposal(args: Record<string, unknown>, existing: string | undefined): Proposal {
  const overage = String(args.overage ?? "").trim();
  const none = !overage || /^(none|0%?|\$0)$/i.test(overage);
  if (!none) parseOverage(overage);
  const kind = String(args.record ?? "").trim();
  const dir = String(args.dir ?? "").trim().replace(/\/$/, "");
  let recording: Recording;
  if (kind === "existing") {
    if (!existing) throw new Error("this repo has no ADR folder on its base branch. Offer a new folder or Foreman's ledger instead");
    recording = { kind, dir: existing };
  } else if (kind === "new") {
    if (dir.startsWith("/") || dir.split("/").includes("..")) throw new Error("dir must be a folder inside the repo, such as docs/decisions");
    recording = { kind, dir: dir || NEW_ADR_DIR };
  } else if (kind === "ledger") recording = { kind };
  else throw new Error(`record must be existing, new or ledger, not ${JSON.stringify(kind)}`);
  const means = String(args.breaking ?? "").trim();
  const surface = list(args.surface, "surface");
  const breaking: Breaking = { ...(means ? { means } : {}), ...(surface.length ? { surface } : {}) };
  return { merging: word(args.merging, MAX_RISKS, "merging"), decisions: word(args.decisions, ASK_ABOUT, "decisions"), overage: none ? "" : overage, recording, breaking, never: list(args.never, "never"), ...policyArgs(args) };
}

function policyArgs(args: Record<string, unknown>): { policy?: ProposedPolicy } {
  const policy: ProposedPolicy = {};
  for (const [arg, key] of [["max_lines", "maxLines"], ["max_files", "maxFiles"], ["max_rounds", "maxRounds"]] as const) {
    const value = args[arg];
    if (value === undefined) continue;
    if (!Number.isInteger(value) || (value as number) < 0) throw new Error(`${arg} must be a whole number, or 0 for no limit, not ${JSON.stringify(value)}`);
    policy[key] = (value as number) || null;
  }
  if (args.require_tests !== undefined) {
    if (typeof args.require_tests !== "boolean") throw new Error(`require_tests must be true or false, not ${JSON.stringify(args.require_tests)}`);
    policy.requireTests = args.require_tests || null;
  }
  for (const key of ["categories", "protect"] as const) {
    if (args[key] === undefined) continue;
    const items = list(args[key], key);
    policy[key] = items.length ? items : null;
  }
  return Object.keys(policy).length ? { policy } : {};
}

// The never list is required, so a session that forgets it can't wipe the user's rules by proposing nothing.
function list(value: unknown, name: string): string[] {
  if (value === undefined && name === "surface") return [];
  if (!Array.isArray(value) || value.some((v) => typeof v !== "string")) {
    throw new Error(name === "never" ? "never must be the whole never list as an array of rules, the current rules included, or [] for none" : `${name} must be an array of short names`);
  }
  return value.map((v: string) => v.trim().replace(/^[-*]\s+/, "")).filter(Boolean);
}

export function saveProposal(repo: Repo, proposal: Proposal): void {
  writeFileSync(proposalFile(repo), JSON.stringify(proposal, null, 2) + "\n");
}

// Read once and removed, so a proposal from an interview the user quit never comes back in the next one.
export function takeProposal(repo: Repo): Proposal | undefined {
  const file = proposalFile(repo);
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as Proposal;
  } catch {
    return undefined;
  } finally {
    rmSync(file, { force: true });
  }
}

export const clearProposal = (repo: Repo) => rmSync(proposalFile(repo), { force: true });

/** The ADR convention on the base branch, which is what adr detect saves, not the user's checkout. */
export function existingAdr(repo: Repo): AdrConvention | undefined {
  const snap = snapshot(repo, baseRef(repo, defaultBase(repo)), ["docs", "doc", "adr", "decisions", ".adr-dir"]);
  try {
    return detectAdr(snap);
  } finally {
    rmSync(snap, { recursive: true, force: true });
  }
}

export function recordingWords(recording: Recording): string {
  if (recording.kind === "existing") return `as ADRs in ${recording.dir}, the folder this repo already has, through a decisions PR`;
  if (recording.kind === "new") return `as ADRs in a new ${recording.dir} folder, which arrives with the first decisions PR`;
  return "only in Foreman's ledger under .foreman/decisions, with no ADR files and no decisions PR";
}

function currentRecording(config: Config): string {
  const adr = adrConvention(config);
  if (ledgerOnly(config)) return recordingWords({ kind: "ledger" });
  if (adr) return `as ADRs in ${adr.dir}`;
  return "not chosen yet";
}

/** The proposal in words, each line with what it changes, for the user to confirm. */
export function proposalLines(repo: Repo, proposal: Proposal): string[] {
  const config = loadConfig(repo);
  const now = safeLevels(config);
  const budget = budgetOf(repo);
  const was = (changed: boolean, before: string) => (changed ? ` (was ${before})` : "");
  return [
    `Merging "${proposal.merging}": ${mergingMeaning(proposal.merging)}${was(now?.maxRisk !== proposal.merging, now ? `"${now.maxRisk}"` : "unreadable")}`,
    `Asking "${proposal.decisions}": ${decisionsMeaning(proposal.decisions)}${was(now?.decisions !== proposal.decisions, now ? `"${now.decisions}"` : "unreadable")}`,
    `${proposal.overage ? overageLine({ perTask: budget.perTask, plan: budget.plan, overage: proposal.overage }, true) : "No overage: a task and the plan stop at their limits"}${was((budget.overage ?? "") !== proposal.overage, budget.overage || "none")}`,
    `Decisions are recorded ${recordingWords(proposal.recording)}`,
    ...breakingLines(config, proposal.breaking),
    ...policyChanges(config, proposal.policy),
    ...neverLines(config, proposal.never),
  ];
}

function policyChanges(config: Config, proposed: ProposedPolicy | undefined): string[] {
  if (!proposed) return [];
  const now = { ...safeLimits(config), protect: protectedGlobs(config) };
  const { protect, ...limits } = afterPolicy(now, proposed);
  const words = limitWords(limits, protect ?? []);
  const before = limitWords(now, now.protect);
  const same = words.join("\n") === before.join("\n");
  if (!words.length) return [same ? "Merge policy: no limits, unchanged" : `Merge policy: no limits (was ${before.join(", ")})`];
  return [`Merge policy${same ? ", unchanged" : ""}:`, ...words.map((w) => `  - ${w}${before.includes(w) ? "" : " (new)"}`), ...before.filter((w) => !words.includes(w)).map((w) => `  - no longer: ${w}`)];
}

type Policy = MergeLimits & { protect?: string[] };

function afterPolicy(now: Policy, proposed: ProposedPolicy): Policy {
  const merged = { ...now, ...proposed };
  return Object.fromEntries(Object.entries(merged).filter(([, value]) => value !== null));
}

function safeLimits(config: Config): MergeLimits | undefined {
  try {
    return mergeLimits(config);
  } catch {
    return undefined;
  }
}

function breakingLines(config: Config, proposed: Breaking): string[] {
  const now = breakingOf(config);
  const means = proposed.means ?? DEFAULT_BREAKING;
  const surface = proposed.surface ?? [];
  const was = (changed: boolean, before: string) => (changed ? ` (was ${before})` : "");
  return [
    `A breaking change means ${proposed.means ? `"${means}"` : means}${was((now.means ?? "") !== (proposed.means ?? ""), now.means ? `"${now.means}"` : "the default")}`,
    `Public surface: ${surface.length ? surface.join(", ") : "not named"}${was(now.surface.join("\n") !== surface.join("\n"), now.surface.length ? now.surface.join(", ") : "not named")}`,
  ];
}

function neverLines(config: Config, proposed: string[]): string[] {
  const now = neverRules(config);
  const same = now.join("\n") === proposed.join("\n");
  if (!proposed.length) return [same ? "Never list: empty, unchanged" : `Never list: empty (was ${now.length} rule${now.length === 1 ? "" : "s"})`];
  return [`Never list${same ? ", unchanged" : ""}:`, ...proposed.map((r) => `  - ${r}${now.includes(r) ? "" : " (new)"}`)];
}

function safeLevels(config: Config) {
  try {
    return autonomy(config);
  } catch {
    return undefined;
  }
}

/** Writes the proposal into .foreman/config.json, keeping every other setting. */
export function applyProposal(repo: Repo, proposal: Proposal, existing: () => AdrConvention | undefined = () => existingAdr(repo)): Config {
  const config = loadConfig(repo);
  // saveConfig merges one level deep, so autonomy.merging is rebuilt here to keep withoutChecks.
  const merging = config.autonomy?.merging && typeof config.autonomy.merging === "object" ? config.autonomy.merging : {};
  const { protect, ...limits } = proposal.policy ?? {};
  return saveConfig(repo, {
    autonomy: { merging: { ...(afterPolicy(merging, limits) as Merging), maxRisk: proposal.merging }, decisions: proposal.decisions },
    budget: { overage: proposal.overage || undefined },
    decisions: decisionsFor(repo, proposal.recording, config, existing),
    rules: {
      breaking: proposal.breaking.means || proposal.breaking.surface?.length ? proposal.breaking : undefined,
      never: proposal.never.length ? proposal.never : undefined,
      ...(protect === undefined ? {} : { protect: protect ?? undefined }),
    },
  });
}

// Ledger drops the convention, since decisions.adr only belongs beside "adr".
function decisionsFor(repo: Repo, recording: Recording, config: Config, existing: () => AdrConvention | undefined): Decisions {
  if (recording.kind === "ledger") return { record: "ledger", adr: undefined };
  return { record: "adr", adr: adrFor(repo, recording, config, existing) };
}

function adrFor(repo: Repo, recording: Exclude<Recording, { kind: "ledger" }>, config: Config, existing: () => AdrConvention | undefined): AdrConvention {
  // An answer that keeps the folder already saved keeps its convention, which adr detect may have tuned.
  const saved = config.decisions?.adr;
  if (saved && saved.dir === recording.dir) return saved;
  if (recording.kind === "existing") {
    const found = existing();
    if (!found) throw new Error(`there's no ADR folder at ${recording.dir} on the base branch anymore, so nothing was written`);
    return found;
  }
  return defaultConvention(recording.dir, adrLayout(loadSkills(repo)));
}

/** What the interview session is told about the repo before its first question. */
export function interviewMessage(repo: Repo, existing: AdrConvention | undefined, skills: Skill[]): string {
  const config = loadConfig(repo);
  const levels = safeLevels(config);
  const budget = budgetOf(repo);
  const skill = adrSkill(skills);
  const lines = [
    "Load the foreman:interview skill and run the interview it describes.",
    "",
    "What this repo has now:",
    levels ? `- autonomy.merging.maxRisk "${levels.maxRisk}": ${mergingMeaning(levels.maxRisk)}` : "- The autonomy settings in .foreman/config.json can't be read, so treat them as not set",
    levels ? `- autonomy.decisions "${levels.decisions}": ${decisionsMeaning(levels.decisions)}` : "",
    `- Budget: ${budget.perTask !== undefined ? `$${budget.perTask} per task` : "no per-task limit"}, ${budget.plan !== undefined ? `$${budget.plan} for the plan` : "no plan limit"}, ${safeOverage(budget.overage)}`,
    `- Decisions are recorded ${currentRecording(config)}`,
    existing ? `- The base branch has an ADR folder at ${existing.dir}, with titles like "${existing.title}"` : "- The base branch has no ADR folder",
    ...currentPolicy(config),
    ...suggested(repo),
    ...currentBreaking(config),
    ...currentNever(config),
    skill ? `- The user has an adr skill at ${displayPath(repo, skill.path)}, which sets the format of every record` : "- The user has no adr skill of their own",
  ];
  return lines.filter(Boolean).join("\n");
}

function currentPolicy(config: Config): string[] {
  const protect = protectedGlobs(config);
  try {
    const words = limitWords(mergeLimits(config) ?? {}, protect);
    return [words.length ? `- Merge policy: ${words.join(", ")}` : "- No merge policy yet"];
  } catch (err) {
    return [`- The merge policy can't be read: ${(err as Error).message}`];
  }
}

function suggested(repo: Repo): string[] {
  const listed = run(["git", "-C", repo.root, "ls-tree", "-r", "-z", "--name-only", baseRef(repo, defaultBase(repo))]);
  const { limits, protect } = suggestedPolicy(listed.code === 0 ? listed.stdout.split("\0").filter(Boolean) : []);
  return [`- Suggested merge policy for this repo: ${limitWords(limits, protect).join(", ")}`];
}

function currentBreaking(config: Config): string[] {
  const { means, surface } = breakingOf(config);
  return [
    means ? `- A breaking change means, in the user's words: "${means}"` : `- No breaking-change definition yet, so Foreman uses its default: ${DEFAULT_BREAKING}`,
    surface.length ? `- Public surface: ${surface.join(", ")}` : "- No public surface named yet",
  ];
}

function currentNever(config: Config): string[] {
  const rules = neverRules(config);
  return rules.length ? ["- The never list:", ...rules.map((r) => `  - ${r}`)] : ["- The never list is empty"];
}

function safeOverage(overage: string | undefined): string {
  try {
    return overage && parseOverage(overage) ? `overage ${overage}` : "no overage";
  } catch {
    return `an overage that can't be read (${JSON.stringify(overage)}), which counts as none`;
  }
}

const displayPath = (repo: Repo, path: string) => (path.startsWith(repo.root) ? relative(repo.root, path) : path.replace(process.env.HOME ?? "\0", "~"));

export function interviewLaunch(repo: Repo, existing: AdrConvention | undefined, model?: string): InterviewLaunch {
  const skills = loadSkills(repo);
  return {
    prompt: readFileSync(join(pluginRoot, "prompts", "interview.md"), "utf8"),
    message: interviewMessage(repo, existing, skills),
    ...(model ? { model } : {}),
    server: toolServer("interview"),
    skills,
    foreman: repo.foreman,
    env: { FOREMAN_ROLE: "interview", FOREMAN_AGENT: agentName() },
  };
}

export function interviewCommand(launch: InterviewLaunch): string[] {
  const coder = agent();
  if (!coder.interview) throw new Error(`${coder.name} can't run foreman interview yet. Set autonomy, budget.overage, decisions, rules.breaking, rules.never and rules.protect in .foreman/config.json by hand`);
  return coder.interview(launch);
}

/** Shows the user the proposal and writes it only on their yes. Returns the line to print after. */
export function settle(repo: Repo, proposal: Proposal | undefined, confirm: (shown: string[]) => boolean, existing?: () => AdrConvention | undefined): string {
  if (!proposal) return "The interview ended without a proposal, so .foreman/config.json is unchanged.";
  if (!confirm(["The interview proposes:", ...proposalLines(repo, proposal).map((l) => `  ${l}`)])) return "Nothing written. .foreman/config.json is unchanged. Run foreman interview again to start over.";
  applyProposal(repo, proposal, existing);
  return "Saved to .foreman/config.json. Only you change these, with foreman interview or by editing the file.";
}
