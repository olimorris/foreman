import { join } from "node:path";
import type { AdrConvention } from "./adr.ts";
import type { Price } from "./agent.ts";
import type { Repo } from "./paths.ts";
import type { ShotsConfig } from "./shots.ts";
import type { Budget } from "./cost.ts";
import { jsonStore } from "./store.ts";

export type Config = { agent?: string; adr?: AdrConvention | false; context?: string; screenshots?: ShotsConfig; maxWorkers?: number; prScreenshots?: "branch" | "local"; budget?: Budget; prices?: Record<string, Price>; stallMinutes?: number; stackTasks?: boolean; test?: string; testMinutes?: number; workerModel?: string; reviewerModel?: string; orchestratorModel?: string; statusPane?: boolean; never?: string[]; always?: string[]; protect?: string[]; telegram?: { when?: string }; checkIns?: CheckIns; automerge?: { allowNoChecks?: boolean } };

// Blank entries would print as empty bullets under a heading that promises rules.
const rules = (list: string[] | undefined): string[] => (list ?? []).map((r) => r.trim()).filter(Boolean);

export const neverRules = (config: Config): string[] => rules(config.never);

export const alwaysRules = (config: Config): string[] => rules(config.always);

export const protectedGlobs = (config: Config): string[] => (config.protect ?? []).map((g) => g.trim()).filter(Boolean);

const configStore = (repo: Repo) => jsonStore<Config>(join(repo.foreman, "config.json"), () => ({}));

export const loadConfig = (repo: Repo): Config => configStore(repo).read();

export function saveConfig(repo: Repo, patch: Partial<Config>): Config {
  return configStore(repo).update((config) => Object.assign(config, patch));
}

const DEFAULT_WHEN = "when a question needs the user's answer, or the run is finished";

export const telegramWhen = (config: Config): string | undefined =>
  config.telegram ? config.telegram.when?.trim() || DEFAULT_WHEN : undefined;

export type Level = 0 | 1 | 2 | 3;
export type CheckIns = { merging?: Level; decisions?: Level };
export type CheckInArea = keyof CheckIns;

export const DEFAULT_CHECK_INS: Required<CheckIns> = { merging: 3, decisions: 1 };

const MEANINGS: Record<CheckInArea, Record<Level, string>> = {
  merging: {
    0: "Foreman merges PRs up to high risk",
    1: "Foreman merges PRs up to medium risk",
    2: "Foreman merges low-risk PRs",
    3: "you merge every PR",
  },
  decisions: {
    0: "the orchestrator never asks, and lists its calls in the PR",
    1: "the orchestrator asks only when a call would reverse an accepted decision or touch a protected path",
    2: "the orchestrator also asks about anything that changes what a person sees or uses",
    3: "the orchestrator asks about every call",
  },
};

export const levelMeaning = (area: CheckInArea, level: Level): string => MEANINGS[area][level];

const checkInsObject = (config: Config): CheckIns => {
  const set = config.checkIns ?? {};
  if (typeof set !== "object" || Array.isArray(set)) throw new Error("checkIns in .foreman/config.json must be an object, such as { \"merging\": 3, \"decisions\": 1 }");
  return set;
};

// Throws a line naming the setting, so a typo never quietly runs at another level.
export function checkInLevel(config: Config, area: CheckInArea): Level {
  const value: unknown = checkInsObject(config)[area];
  if (value === undefined) return DEFAULT_CHECK_INS[area];
  if (value === 0 || value === 1 || value === 2 || value === 3) return value;
  throw new Error(`checkIns.${area} in .foreman/config.json must be 0, 1, 2 or 3, not ${JSON.stringify(value)}`);
}

export const checkIns = (config: Config): Required<CheckIns> => ({ merging: checkInLevel(config, "merging"), decisions: checkInLevel(config, "decisions") });

export const checkInLines = (levels: Required<CheckIns>): string[] =>
  (["merging", "decisions"] as const).map((area) => `${area[0]!.toUpperCase()}${area.slice(1)} ${levels[area]}: ${levelMeaning(area, levels[area])}`);

// A level that can't be read runs as 3, the strictest, so a typo never lets the orchestrator decide more than the user meant.
export function decisionsInForce(config: Config): { level: Level; error?: string } {
  try {
    return { level: checkInLevel(config, "decisions") };
  } catch (e) {
    return { level: 3, error: (e as Error).message };
  }
}

const ASKS_ABOUT: Record<Level, string> = {
  0: "Decide every call yourself, even one that reverses an accepted decision or touches a protected path, and list it in the task's PR.",
  1: "Ask the user before a call that would reverse an accepted decision or touch a protected path. Decide everything else yourself and list it in the task's PR.",
  2: "Ask the user before a call that would reverse an accepted decision, touch a protected path, or change what a person sees or uses, such as CLI output, config, UI or an API. Decide everything else yourself and list it in the task's PR.",
  3: "Ask the user before every call, including accepting or rejecting a proposal and answering a worker's blocked or needs-decision question.",
};

export function decisionsRule(config: Config): string[] {
  const { level, error } = decisionsInForce(config);
  return [
    error ? `Decisions level: ${error}. Until the user fixes it, follow level 3: ${levelMeaning("decisions", 3)}.` : `Decisions level ${level}: ${levelMeaning("decisions", level)}.`,
    ASKS_ABOUT[level],
    "At every level, money, lost work, merging or closing a PR, and anything that would break a never rule wait for the user.",
    "Record each question with ask, giving the task it holds up, and tell that task's worker to carry on with whatever the question doesn't block. It waits for the user's answer, with no timeout.",
    "Only the user changes this level, by editing checkIns.decisions in .foreman/config.json. Never set it, not even a stricter one for a plan or a task.",
  ];
}

export function decisionsBriefLine(config: Config): string {
  const { level, error } = decisionsInForce(config);
  const where = error ? `level 3, because ${error}, so ${levelMeaning("decisions", 3)}` : `level ${level}, where ${levelMeaning("decisions", level)}`;
  return `- Decisions level in force: ${where}. A question you report may wait for the user, so carry on with whatever it doesn't block`;
}
