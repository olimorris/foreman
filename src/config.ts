import { join } from "node:path";
import type { AdrConvention } from "./adr.ts";
import type { Price } from "./agent.ts";
import type { Repo } from "./paths.ts";
import type { ShotsConfig } from "./shots.ts";
import type { Budget } from "./cost.ts";
import { jsonStore } from "./store.ts";

export type Config = { agent?: string; adr?: AdrConvention; context?: string; screenshots?: ShotsConfig; maxWorkers?: number; prScreenshots?: "branch" | "local"; budget?: Budget; prices?: Record<string, Price>; stallMinutes?: number; stackTasks?: boolean; test?: string; testMinutes?: number; workerModel?: string; reviewerModel?: string; orchestratorModel?: string; statusPane?: boolean; never?: string[]; always?: string[]; protect?: string[]; telegram?: { when?: string }; checkIns?: CheckIns; automerge?: { allowNoChecks?: boolean; maxRisk?: "low" | "medium" | "high" } };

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

// Throws a line naming the setting, so a typo never quietly runs at another level.
export function checkIns(config: Config): Required<CheckIns> {
  const set = config.checkIns ?? {};
  if (typeof set !== "object" || Array.isArray(set)) throw new Error("checkIns in .foreman/config.json must be an object, such as { \"merging\": 3, \"decisions\": 1 }");
  const level = (area: CheckInArea): Level => {
    const value: unknown = set[area];
    if (value === undefined) return DEFAULT_CHECK_INS[area];
    if (value === 0 || value === 1 || value === 2 || value === 3) return value;
    throw new Error(`checkIns.${area} in .foreman/config.json must be 0, 1, 2 or 3, not ${JSON.stringify(value)}`);
  };
  return { merging: level("merging"), decisions: level("decisions") };
}

export const checkInLines = (levels: Required<CheckIns>): string[] =>
  (["merging", "decisions"] as const).map((area) => `${area[0]!.toUpperCase()}${area.slice(1)} ${levels[area]}: ${levelMeaning(area, levels[area])}`);
