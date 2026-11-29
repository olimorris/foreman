import { expect, test } from "bun:test";
import { modelName, priceFor, usageCost } from "./models.ts";

test("usageCost matches what Claude Code reported for a real review", () => {
  const usage = { input_tokens: 6, output_tokens: 1024, cache_read_input_tokens: 1387674, cache_creation_input_tokens: 23758, cache_creation: { ephemeral_1h_input_tokens: 23758, ephemeral_5m_input_tokens: 0 } };
  expect(usageCost(usage, priceFor("claude-opus-5-5")!)).toBeCloseTo(0.4881028, 6);
});

test("priceFor prefers the longest matching id and takes overrides", () => {
  expect(priceFor("claude-opus-5-5")!.input).toBe(4);
  expect(priceFor("claude-opus-4-8")).toBeUndefined();
  expect(priceFor("claude-opus-4-8", { "claude-opus-4-8": { input: 5, output: 25, cacheRead: 0.5 } })!.input).toBe(5);
});

test("modelName turns model ids into the names people use", () => {
  expect(modelName("claude-opus-5-5")).toBe("Opus 5.5");
  expect(modelName("claude-sonnet-4-5-20250929")).toBe("Sonnet 4.5");
  expect(modelName("us.anthropic.claude-sonnet-5-5-v1:0")).toBe("Sonnet 5.5");
  expect(modelName("gpt-x")).toBe("gpt-x");
});
