import { join } from "node:path";
import type { AdrConvention, StatusStyle } from "./adr.ts";
import type { Price } from "./agent.ts";
import type { Repo } from "./paths.ts";
import type { MacShots, ShotsConfig, WebShots } from "./shots.ts";
import type { Budget } from "./cost.ts";
import { jsonStore } from "./store.ts";

const FILE = ".foreman/config.json";

export const MAX_RISKS = ["none", "low", "medium", "high"] as const;
export const ASK_ABOUT = ["none", "breaking", "visible", "all"] as const;
/** The riskiest PR Foreman merges by itself, where "none" leaves every PR to the user. */
export type MaxRisk = (typeof MAX_RISKS)[number];
/** Which calls the orchestrator asks the user about before making them. */
export type AskAbout = (typeof ASK_ABOUT)[number];
export type MergeLimits = { maxLines?: number; maxFiles?: number; maxRounds?: number; requireTests?: boolean; categories?: string[] };
export type Merging = { maxRisk?: MaxRisk; withoutChecks?: boolean; perRun?: number; cooldownMinutes?: number } & MergeLimits;
export type Autonomy = { merging?: Merging; decisions?: AskAbout };

export type Models = { orchestrator?: string; worker?: string; reviewer?: string };
export type Workers = { max?: number; stallMinutes?: number; stack?: boolean };
export type Rules = { never?: string[]; always?: string[]; protect?: string[]; breaking?: Breaking };
export type Tests = { command?: string; minutes?: number };
/** "ledger" keeps decisions only in Foreman's ledger, with no ADR folder or decisions PR. */
export type Decisions = { record?: "adr" | "ledger"; adr?: AdrConvention };

export type Config = {
  agent?: string;
  context?: string;
  statusPane?: boolean;
  models?: Models;
  workers?: Workers;
  rules?: Rules;
  autonomy?: Autonomy;
  budget?: Budget & { prices?: Record<string, Price> };
  tests?: Tests;
  decisions?: Decisions;
  screenshots?: ShotsConfig & { inPRs?: "branch" | "local" };
  telegram?: { when?: string };
};

/** What foreman doctor accepts for one setting in .foreman/config.json. */
export type Setting =
  | "text"
  | "texts"
  | "yesNo"
  | "aboveZero"
  | "countAboveZero"
  | "zeroOrMore"
  | "countZeroOrMore"
  | "overage"
  | { oneOf: readonly string[] }
  | { group: Record<string, Setting> }
  | { each: Setting }
  | { tag: string; variants: Record<string, Record<string, Setting>> };

// Every key of T must appear, so a setting added to a type without a check here fails typecheck.
type Shape<T> = { [K in keyof Required<T>]-?: Setting };
const group = <T>(shape: Shape<T>): Setting => ({ group: shape });
const variant = <T>(shape: Shape<T>): Record<string, Setting> => shape;

type InPRs = { inPRs?: "branch" | "local" };
const inPRs: Setting = { oneOf: ["branch", "local"] };
type Status<K extends StatusStyle["kind"]> = Extract<StatusStyle, { kind: K }>;

export const SETTINGS: Shape<Config> = {
  agent: "text",
  context: "text",
  statusPane: "yesNo",
  models: group<Models>({ orchestrator: "text", worker: "text", reviewer: "text" }),
  workers: group<Workers>({ max: "countAboveZero", stallMinutes: "aboveZero", stack: "yesNo" }),
  rules: group<Rules>({ never: "texts", always: "texts", protect: "texts", breaking: group<Breaking>({ means: "text", surface: "texts" }) }),
  autonomy: group<Autonomy>({ merging: group<Merging>({ maxRisk: { oneOf: MAX_RISKS }, withoutChecks: "yesNo", maxLines: "countAboveZero", maxFiles: "countAboveZero", maxRounds: "countAboveZero", requireTests: "yesNo", categories: "texts", perRun: "countAboveZero", cooldownMinutes: "zeroOrMore" }), decisions: { oneOf: ASK_ABOUT } }),
  budget: group<NonNullable<Config["budget"]>>({
    perTask: "aboveZero",
    plan: "aboveZero",
    tasks: { each: "aboveZero" },
    overage: "overage",
    prices: { each: group<Price>({ input: "zeroOrMore", output: "zeroOrMore", cacheRead: "zeroOrMore" }) },
  }),
  tests: group<Tests>({ command: "text", minutes: "aboveZero" }),
  decisions: group<Decisions>({
    record: { oneOf: ["adr", "ledger"] },
    adr: group<AdrConvention>({
      dir: "text",
      pad: "countZeroOrMore",
      separator: "text",
      title: "text",
      status: {
        tag: "kind",
        variants: {
          none: variant<Status<"none">>({ kind: "text" }),
          line: variant<Status<"line">>({ kind: "text", label: "text", accepted: "text" }),
          section: variant<Status<"section">>({ kind: "text", heading: "text", accepted: "text" }),
          frontmatter: variant<Status<"frontmatter">>({ kind: "text", key: "text", accepted: "text" }),
        },
      },
      supersededDir: "text",
      supersededLine: "text",
      readme: "text",
      template: "text",
    }),
  }),
  screenshots: {
    tag: "adapter",
    variants: {
      web: variant<WebShots & InPRs>({ adapter: "text", install: "text", start: "text", url: "text", viewport: "text", readySeconds: "aboveZero", inPRs }),
      macos: variant<MacShots & InPRs>({ adapter: "text", prepare: "text", build: "text", app: "text", settleSeconds: "aboveZero", env: { each: "text" }, inPRs }),
    },
  },
  telegram: group<NonNullable<Config["telegram"]>>({ when: "text" }),
};

/** How the user defines a breaking change in this repo, in their words, and the parts of it other people rely on. */
export type Breaking = { means?: string; surface?: string[] };

// Blank entries would print as empty bullets under a heading that promises rules.
const rules = (list: string[] | undefined): string[] => (list ?? []).map((r) => r.trim()).filter(Boolean);

export const neverRules = (config: Config): string[] => rules(config.rules?.never);

export const alwaysRules = (config: Config): string[] => rules(config.rules?.always);

export const DEFAULT_BREAKING = "a user's existing setup stops working or needs changing";

export function breakingOf(config: Config): { means?: string; surface: string[] } {
  const set = config.rules?.breaking ?? {};
  const means = typeof set.means === "string" ? set.means.trim() : "";
  return { ...(means ? { means } : {}), surface: rules(Array.isArray(set.surface) ? set.surface : []) };
}

// Undefined when the user hasn't set one, so foreman status stays quiet about the default.
export function breakingLine(config: Config): string | undefined {
  const { means, surface } = breakingOf(config);
  if (!means && !surface.length) return undefined;
  return [`Breaking change: ${means ?? DEFAULT_BREAKING}`, ...(surface.length ? [`Public surface: ${surface.join(", ")}`] : [])].join(". ");
}

const definition = (config: Config): string => {
  const { means, surface } = breakingOf(config);
  return `A breaking change in this repo means ${means ? `what the user said: "${means}"` : DEFAULT_BREAKING}.${surface.length ? ` Its public surface is ${surface.join(", ")}.` : ""}`;
};

export const COMPATIBLE_ROUTE = "A change that keeps the old way working, such as still reading an old setting and printing a line that points at the new one, isn't breaking. Take that backwards-compatible route whenever one exists, and list it in the task's PR. Only a change with no such route counts as breaking.";

export const breakingRule = (config: Config): string[] => [definition(config), COMPATIBLE_ROUTE];

export const breakingBriefLine = (config: Config): string =>
  `- Breaking changes: ${definition(config)} Take a backwards-compatible route whenever one exists, such as still reading an old setting and printing a line that points at the new one, and list it in your done report's assumptions. When none exists, report needs-decision before you make the change. The reviewer marks a breaking PR, and Foreman never merges one itself`;

export const protectedGlobs = (config: Config): string[] => (config.rules?.protect ?? []).map((g) => g.trim()).filter(Boolean);

const configStore = (repo: Repo) => jsonStore<Config>(join(repo.foreman, "config.json"), () => ({}));

export const loadConfig = (repo: Repo): Config => configStore(repo).read();

const isGroup = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

// Merges each group one level deep, so saving budget.perTask keeps budget.prices. A key set to undefined is dropped.
export function saveConfig(repo: Repo, patch: Partial<Config>): Config {
  return configStore(repo).update((config) => {
    const into = config as Record<string, unknown>;
    for (const [key, value] of Object.entries(patch)) into[key] = isGroup(value) && isGroup(into[key]) ? { ...into[key], ...value } : value;
    return config;
  });
}

export const ledgerOnly = (config: Config): boolean => config.decisions?.record === "ledger";

// A convention left behind under "ledger" is ignored, so it never sends a decisions PR the user turned off.
export const adrConvention = (config: Config): AdrConvention | undefined => (ledgerOnly(config) ? undefined : config.decisions?.adr);

const MOVED: Record<string, string> = {
  orchestratorModel: "models.orchestrator",
  workerModel: "models.worker",
  reviewerModel: "models.reviewer",
  maxWorkers: "workers.max",
  stallMinutes: "workers.stallMinutes",
  stackTasks: "workers.stack",
  never: "rules.never",
  always: "rules.always",
  protect: "rules.protect",
  breaking: "rules.breaking",
  prices: "budget.prices",
  test: "tests.command",
  testMinutes: "tests.minutes",
  prScreenshots: "screenshots.inPRs",
};

const OLD_MERGING: Record<number, MaxRisk> = { 0: "high", 1: "medium", 2: "low", 3: "none" };
const OLD_DECISIONS: Record<number, AskAbout> = { 0: "none", 1: "breaking", 2: "visible", 3: "all" };

const setTo = (place: string, word: string | undefined, allowed: readonly string[]) => `${place}, set to ${word ? `"${word}"` : words(allowed)}`;
const WITHOUT_CHECKS = "A PR without passing required checks always waits for you";
const maxRiskPlace = (word: unknown) => setTo("autonomy.merging.maxRisk", MAX_RISKS.includes(word as MaxRisk) ? (word as MaxRisk) : undefined, MAX_RISKS);

const moveTo = (place: string) => `Move it to ${place}`;
const REMOVE_ALLOW_NO_CHECKS = `Remove allowNoChecks. ${WITHOUT_CHECKS}`;

// checkIns gets a line per key, since each one moves to a different place under autonomy and its number becomes a word.
function checkInsPlaces(value: unknown): [string, string][] {
  if (!isGroup(value) || !Object.keys(value).length) return [["checkIns", moveTo("autonomy")]];
  return Object.entries(value).map(([key, old]): [string, string] => {
    const name = `checkIns.${key}`;
    if (key === "merging") return [name, moveTo(maxRiskPlace(OLD_MERGING[old as number]))];
    if (key === "decisions") return [name, moveTo(setTo("autonomy.decisions", OLD_DECISIONS[old as number], ASK_ABOUT))];
    if (key === "allowNoChecks") return [name, REMOVE_ALLOW_NO_CHECKS];
    return [name, moveTo("autonomy")];
  });
}

function whatToDo(key: string, value: unknown): [string, string][] {
  if (key === "checkIns") return checkInsPlaces(value);
  if (key === "adr") return [[key, moveTo(value === false ? 'decisions.record, set to "ledger"' : 'decisions.adr, with decisions.record set to "adr"')]];
  if (key === "automerge") {
    const old = isGroup(value) ? value : {};
    const steps = [
      ...(old.maxRisk !== undefined || old.allowNoChecks === undefined ? [moveTo(old.maxRisk !== undefined ? maxRiskPlace(old.maxRisk) : "autonomy.merging")] : []),
      ...(old.allowNoChecks !== undefined ? [REMOVE_ALLOW_NO_CHECKS] : []),
    ];
    return [[key, steps.join(". ")]];
  }
  return MOVED[key] ? [[key, moveTo(MOVED[key])]] : [];
}

export const isMovedKey = (key: string): boolean => key in MOVED || key === "adr" || key === "automerge" || key === "checkIns";

/** One line for each top-level key Foreman no longer reads, naming where it moved. Foreman never rewrites the file itself. */
export function movedKeyLines(config: Config): string[] {
  return Object.entries(config as Record<string, unknown>).flatMap(([key, value]) =>
    whatToDo(key, value).map(([name, step]) => `${FILE} still has "${name}", which Foreman no longer reads. ${step}`),
  );
}


const DEFAULT_WHEN = "when a question needs the user's answer, or the run is finished";

export const telegramWhen = (config: Config): string | undefined =>
  config.telegram ? config.telegram.when?.trim() || DEFAULT_WHEN : undefined;

export const DEFAULT_AUTONOMY = { maxRisk: "none", decisions: "breaking" } as const satisfies { maxRisk: MaxRisk; decisions: AskAbout };

const MERGING_MEANS: Record<MaxRisk, string> = {
  none: "you merge every PR",
  low: "Foreman merges low-risk PRs",
  medium: "Foreman merges PRs up to medium risk",
  high: "Foreman merges PRs up to high risk",
};

const DECISIONS_MEAN: Record<AskAbout, string> = {
  none: "the orchestrator never asks, and lists its calls in the PR",
  breaking: "the orchestrator asks only when a call would make a breaking change or touch a protected path",
  visible: "the orchestrator also asks about reversing an accepted decision and anything that changes what a person sees or uses",
  all: "the orchestrator asks about every call",
};

export const mergingMeaning = (risk: MaxRisk): string => MERGING_MEANS[risk];
export const decisionsMeaning = (ask: AskAbout): string => DECISIONS_MEAN[ask];

const words = (list: readonly string[]): string => `${list.slice(0, -1).map((w) => `"${w}"`).join(", ")} or "${list.at(-1)}"`;

function objectAt(value: unknown, name: string, example: string): Record<string, unknown> {
  if (value === undefined) return {};
  if (isGroup(value)) return value;
  throw new Error(`${name} in ${FILE} must be an object, such as ${example}`);
}

const autonomyObject = (config: Config) => objectAt(config.autonomy, "autonomy", '{ "merging": { "maxRisk": "none" }, "decisions": "breaking" }');
const mergingObject = (config: Config) => objectAt(autonomyObject(config).merging, "autonomy.merging", '{ "maxRisk": "none" }');

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T, name: string): T {
  if (value === undefined) return fallback;
  if (allowed.includes(value as T)) return value as T;
  throw new Error(`${name} in ${FILE} must be ${words(allowed)}, not ${JSON.stringify(value)}`);
}

// Each throws a line naming the setting, so a typo never quietly runs with more autonomy than the user meant.
export const maxRiskOf = (config: Config): MaxRisk => oneOf(mergingObject(config).maxRisk, MAX_RISKS, DEFAULT_AUTONOMY.maxRisk, "autonomy.merging.maxRisk");
export const askAboutOf = (config: Config): AskAbout => oneOf(autonomyObject(config).decisions, ASK_ABOUT, DEFAULT_AUTONOMY.decisions, "autonomy.decisions");

export const DEFAULT_PER_RUN = 3;

/** How many PRs Foreman merges in a run, and how long it waits after one merge before the next. */
export type Pace = { perRun: number; cooldownMinutes: number };

/** The pace in force. A bad value throws, so a typo never merges more than the user meant. */
export function paceOf(config: Config): Pace {
  const set = mergingObject(config);
  const must = (key: string, allowed: string): never => {
    throw new Error(`autonomy.merging.${key} in ${FILE} must be ${allowed}, not ${JSON.stringify(set[key])}`);
  };
  const { perRun = DEFAULT_PER_RUN, cooldownMinutes = 0 } = set;
  if (!Number.isInteger(perRun) || (perRun as number) < 1) must("perRun", "a whole number above 0");
  if (typeof cooldownMinutes !== "number" || !Number.isFinite(cooldownMinutes) || cooldownMinutes < 0) must("cooldownMinutes", "a number, 0 or more");
  return { perRun: perRun as number, cooldownMinutes: cooldownMinutes as number };
}

const LIMITS = ["maxLines", "maxFiles", "maxRounds"] as const;

/** The user's limits on what the merge gate allows, or undefined when none is set. A bad value throws, so a typo never merges more than the user meant. */
export function mergeLimits(config: Config): MergeLimits | undefined {
  // Checked here too, since every caller that guards against a bad merge setting already calls this.
  paceOf(config);
  const set = mergingObject(config);
  const must = (key: string, allowed: string): never => {
    throw new Error(`autonomy.merging.${key} in ${FILE} must be ${allowed}, not ${JSON.stringify(set[key])}`);
  };
  const limits: MergeLimits = {};
  for (const key of LIMITS) {
    const value = set[key];
    if (value === undefined) continue;
    if (!Number.isInteger(value) || (value as number) < 1) must(key, "a whole number above 0");
    limits[key] = value as number;
  }
  if (set.requireTests !== undefined && typeof set.requireTests !== "boolean") must("requireTests", "true or false");
  if (set.requireTests) limits.requireTests = true;
  if (set.categories !== undefined) {
    if (!Array.isArray(set.categories) || set.categories.some((c) => typeof c !== "string")) must("categories", 'a list of strings, like ["docs", "tests"]');
    limits.categories = rules(set.categories as string[]).map((c) => c.toLowerCase());
  }
  return Object.keys(limits).length ? limits : undefined;
}

// Only true ever changed anything, so a config that spells out the old default stays quiet.
export function withoutChecksLines(config: Config): string[] {
  const merging = isGroup(config.autonomy) ? config.autonomy.merging : undefined;
  if (!isGroup(merging) || merging.withoutChecks !== true) return [];
  return [`autonomy.merging.withoutChecks in ${FILE} no longer has any effect. ${WITHOUT_CHECKS}, so you can remove it`];
}

export const autonomy = (config: Config): { maxRisk: MaxRisk; decisions: AskAbout } => ({ maxRisk: maxRiskOf(config), decisions: askAboutOf(config) });

// A setting that can't be read runs as "all", the strictest, so a typo never lets the orchestrator decide more than the user meant.
export function decisionsInForce(config: Config): { ask: AskAbout; error?: string } {
  try {
    return { ask: askAboutOf(config) };
  } catch (e) {
    return { ask: "all", error: (e as Error).message };
  }
}

const ASKS_ABOUT: Record<AskAbout, string> = {
  none: "Decide every call yourself, even one that makes a breaking change, reverses an accepted decision or touches a protected path, and list it in the task's PR.",
  breaking: "Ask the user before a call that would make a breaking change or touch a protected path. Decide everything else yourself, including a call that reverses an accepted decision, and list it in the task's PR.",
  visible: "Ask the user before a call that would make a breaking change, reverse an accepted decision, touch a protected path, or change what a person sees or uses, such as CLI output, config, UI or an API. Decide everything else yourself and list it in the task's PR.",
  all: "Ask the user before every call, including accepting or rejecting a proposal and answering a worker's blocked or needs-decision question.",
};

export function decisionsRule(config: Config): string[] {
  const { ask, error } = decisionsInForce(config);
  return [
    error ? `When to ask: ${error}. Until the user fixes it, follow "all": ${decisionsMeaning("all")}.` : `When to ask: autonomy.decisions is "${ask}", where ${decisionsMeaning(ask)}.`,
    ASKS_ABOUT[ask],
    ...breakingRule(config),
    "Whatever autonomy.decisions says, money, lost work, merging or closing a PR, and anything that would break a never rule wait for the user. Foreman never merges a PR the reviewer marked breaking, whatever autonomy.merging.maxRisk says.",
    "Record each question with ask, giving the task it holds up, and tell that task's worker to carry on with whatever the question doesn't block. It waits for the user's answer, with no timeout.",
    "Only the user changes autonomy.decisions, by editing .foreman/config.json. Never set it, not even to a stricter value for a plan or a task.",
  ];
}

export function decisionsBriefLine(config: Config): string {
  const { ask, error } = decisionsInForce(config);
  const where = error ? `"all", because ${error}, so ${decisionsMeaning("all")}` : `autonomy.decisions "${ask}", where ${decisionsMeaning(ask)}`;
  return `- When the orchestrator asks the user: ${where}. A question you report may wait for the user, so carry on with whatever it doesn't block`;
}
