import type { Price } from "../../agent.ts";

export type Usage = {
  input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number;
  cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number };
};

// Dollars per million tokens at list price; other models go in config.json's budget.prices. Cache writes cost 1.25x input for 5 minutes and 2x for an hour.
export const PRICES: Record<string, Price> = {
  "claude-fable-5-2": { input: 8, output: 40, cacheRead: 0.2 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01 },
};

export function priceFor(model: string, overrides: Record<string, Price> = {}): Price | undefined {
  const key = Object.keys({ ...PRICES, ...overrides }).sort((a, b) => b.length - a.length).find((k) => model.startsWith(k));
  return key ? (overrides[key] ?? PRICES[key]) : undefined;
}

export function usageCost(u: Usage, p: Price): number {
  const hour = u.cache_creation?.ephemeral_1h_input_tokens ?? 0;
  const fiveMin = u.cache_creation?.ephemeral_5m_input_tokens ?? Math.max(0, (u.cache_creation_input_tokens ?? 0) - hour);
  const tokens = (u.input_tokens ?? 0) * p.input + (u.output_tokens ?? 0) * p.output + (u.cache_read_input_tokens ?? 0) * p.cacheRead
    + fiveMin * p.input * 1.25 + hour * p.input * 2;
  return tokens / 1_000_000;
}

const ALIASES = ["sonnet", "opus", "haiku", "fable", "opusplan", "default"];

// Claude Code only checks the name once the worker starts, and a misspelt "sonet" saved on the task would break every resume and restart after that.
export function checkModel(model: string): void {
  if (!model) throw new Error("the model is empty. Name one, like sonnet, opus or haiku");
  const alias = ALIASES.includes(model.replace(/\[1m\]$/, ""));
  const id = /^[A-Za-z0-9][\w.:@\/[\]-]*$/.test(model) && /^claude-|anthropic|^arn:/.test(model);
  if (!alias && !id) throw new Error(`"${model}" isn't a model name. Use sonnet, opus, haiku, fable, opusplan or default, or a full id like claude-sonnet-5-5`);
}

// Provider ids such as "us.anthropic.claude-opus-5-5-v1" carry the same name inside them.
export function modelName(id: string): string {
  const m = id.match(/claude-([a-z]+)-(\d+)-(\d+)/);
  return m ? `${m[1]![0]!.toUpperCase()}${m[1]!.slice(1)} ${m[2]}.${m[3]}` : id;
}
