import { join } from "node:path";
import { run } from "./exec.ts";
import type { Agent } from "./agent.ts";
import { agent, availableAgents } from "./agents/index.ts";
import { loadConfig, movedKeyLines, type Config } from "./config.ts";
import { findRepo, pluginRoot } from "./paths.ts";
import { availableTerminals, terminal } from "./terminals/index.ts";
import type { Check, Terminal } from "./terminal.ts";

export function doctor(): Check[] {
  const has = (bin: string) => run(["sh", "-c", `command -v ${bin}`]).code === 0;
  const checks: Check[] = [];
  let terminalBins: string[] = [];
  let term: Terminal | undefined;
  try {
    term = terminal();
    terminalBins = term.requires;
    console.log(`Terminal: ${term.name}. Available: ${availableTerminals().join(", ")}. Set FOREMAN_TERMINAL to pick another.`);
  } catch (error) {
    checks.push({ name: "terminal", ok: false, detail: (error as Error).message });
  }
  let coder: Agent | undefined;
  try {
    coder = agent();
    console.log(`Coding agent: ${coder.name}. Available: ${availableAgents().join(", ")}. Set FOREMAN_AGENT or "agent" in .foreman/config.json to pick another.`);
  } catch (error) {
    checks.push({ name: "agent", ok: false, detail: (error as Error).message });
  }
  checks.push(...["bun", "git", ...terminalBins, ...(coder?.requires ?? []), "fswatch", "jq", "nc", "gh"].map((bin) => ({
    name: bin,
    ok: has(bin),
    detail: has(bin) ? "found" : `missing - install ${bin}`,
  })));
  checks.push(...(term?.checks?.() ?? []));
  if (has("gh")) {
    const ok = run(["gh", "auth", "status"]).code === 0;
    checks.push({ name: "gh auth", ok, detail: ok ? "logged in" : "run: gh auth login" });
  }
  const config = repoConfig();
  checks.push(...movedKeyLines(config).map((detail) => ({ name: "config", ok: false, detail })));
  checks.push(...(coder?.checks?.(config) ?? []));
  const capture = run(["swift", join(pluginRoot, "scripts", "windows.swift"), "check"]).stdout.trim();
  checks.push({
    name: "screen",
    ok: capture === "granted",
    detail: capture === "granted"
      ? "Screen Recording allowed (needed for macOS screenshots)"
      : "allow this terminal app in System Settings > Privacy & Security > Screen & System Audio Recording (only needed for macOS screenshots)",
  });
  const browsers = join(process.env.HOME ?? "", "Library", "Caches", "ms-playwright");
  const playwright = run(["bunx", "playwright", "--version"]).code === 0 && run(["sh", "-c", `ls -d "${browsers}"/chromium* >/dev/null 2>&1`]).code === 0;
  checks.push({ name: "playwright", ok: playwright, detail: playwright ? "found (web screenshots)" : "run: bunx playwright install chromium (only needed for web screenshots)" });
  return checks;
}

function repoConfig(): Config {
  try {
    return loadConfig(findRepo());
  } catch {
    return {};
  }
}
