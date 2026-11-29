import { expect, test } from "bun:test";
import { agent, agentName, pickAgent } from "./index.ts";

test("FOREMAN_AGENT wins, then the repo's config, then Claude Code", () => {
  expect(pickAgent({ FOREMAN_AGENT: "codex" }, () => "claude")).toBe("codex");
  expect(pickAgent({}, () => "opencode")).toBe("opencode");
  expect(pickAgent({}, () => undefined)).toBe("claude");
});

test("the agent is worked out once per process, so later calls run no git", () => {
  expect(agent()).toBe(agent());
  expect(agentName()).toBe(agentName());
  expect(() => agent("codex")).toThrow('there\'s no coding agent called "codex". Foreman has: claude');
});
