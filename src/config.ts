import { join } from "node:path";
import type { AdrConvention, StatusStyle } from "./adr.ts";
import type { Price } from "./agent.ts";
import type { Repo } from "./paths.ts";
import type { MacShots, ShotsConfig, WebShots } from "./shots.ts";
import type { Budget } from "./cost.ts";
import { jsonStore } from "./store.ts";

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
  checkIns?: CheckIns & { allowNoChecks?: boolean };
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
  | "level"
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
  checkIns: group<NonNullable<Config["checkIns"]>>({ merging: "level", decisions: "level", allowNoChecks: "yesNo" }),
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

function newPlace(key: string, value: unknown): string | undefined {
  if (key === "adr") return value === false ? 'decisions.record, set to "ledger"' : 'decisions.adr, with decisions.record set to "adr"';
  if (key === "automerge") {
    const old = isGroup(value) ? value : {};
    return [
      ...(old.allowNoChecks !== undefined ? ["checkIns.allowNoChecks"] : []),
      ...(old.maxRisk !== undefined ? ["checkIns.merging, where 2 merges low-risk PRs, 1 up to medium and 0 up to high"] : []),
    ].join(", and its maxRisk to ") || "checkIns";
  }
  return MOVED[key];
}

export const isMovedKey = (key: string): boolean => key in MOVED || key === "adr" || key === "automerge";

/** One line for each top-level key Foreman no longer reads, naming where it moved. Foreman never rewrites the file itself. */
export function movedKeyLines(config: Config): string[] {
  return Object.entries(config as Record<string, unknown>).flatMap(([key, value]) => {
    const place = newPlace(key, value);
    return place ? [`.foreman/config.json still has "${key}", which Foreman no longer reads. Move it to ${place}`] : [];
  });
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
    1: "the orchestrator asks only when a call would make a breaking change or touch a protected path",
    2: "the orchestrator also asks about reversing an accepted decision and anything that changes what a person sees or uses",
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
  0: "Decide every call yourself, even one that makes a breaking change, reverses an accepted decision or touches a protected path, and list it in the task's PR.",
  1: "Ask the user before a call that would make a breaking change or touch a protected path. Decide everything else yourself, including a call that reverses an accepted decision, and list it in the task's PR.",
  2: "Ask the user before a call that would make a breaking change, reverse an accepted decision, touch a protected path, or change what a person sees or uses, such as CLI output, config, UI or an API. Decide everything else yourself and list it in the task's PR.",
  3: "Ask the user before every call, including accepting or rejecting a proposal and answering a worker's blocked or needs-decision question.",
};

export function decisionsRule(config: Config): string[] {
  const { level, error } = decisionsInForce(config);
  return [
    error ? `Decisions level: ${error}. Until the user fixes it, follow level 3: ${levelMeaning("decisions", 3)}.` : `Decisions level ${level}: ${levelMeaning("decisions", level)}.`,
    ASKS_ABOUT[level],
    ...breakingRule(config),
    "At every level, money, lost work, merging or closing a PR, and anything that would break a never rule wait for the user. Foreman never merges a PR the reviewer marked breaking, at any merging level.",
    "Record each question with ask, giving the task it holds up, and tell that task's worker to carry on with whatever the question doesn't block. It waits for the user's answer, with no timeout.",
    "Only the user changes this level, by editing checkIns.decisions in .foreman/config.json. Never set it, not even a stricter one for a plan or a task.",
  ];
}

export function decisionsBriefLine(config: Config): string {
  const { level, error } = decisionsInForce(config);
  const where = error ? `level 3, because ${error}, so ${levelMeaning("decisions", 3)}` : `level ${level}, where ${levelMeaning("decisions", level)}`;
  return `- Decisions level in force: ${where}. A question you report may wait for the user, so carry on with whatever it doesn't block`;
}
