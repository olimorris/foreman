import { join } from "node:path";
import type { AdrConvention } from "./adr.ts";
import type { Price } from "./agent.ts";
import type { Repo } from "./paths.ts";
import type { ShotsConfig } from "./shots.ts";
import type { Budget } from "./cost.ts";
import { jsonStore } from "./store.ts";

export type Config = { agent?: string; adr?: AdrConvention; context?: string; screenshots?: ShotsConfig; maxWorkers?: number; prScreenshots?: "branch" | "local"; budget?: Budget; prices?: Record<string, Price>; stallMinutes?: number; stackTasks?: boolean; test?: string; testMinutes?: number; workerModel?: string; reviewerModel?: string; orchestratorModel?: string; statusPane?: boolean; never?: string[]; always?: string[]; protect?: string[]; telegram?: { when?: string }; automerge?: { allowNoChecks?: boolean; maxRisk?: "low" | "medium" | "high" } };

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
