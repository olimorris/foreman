import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "./exec.ts";
import type { Agent } from "./agent.ts";
import { agent, availableAgents } from "./agents/index.ts";
import { loadConfig, movedKeyLines, type Config } from "./config.ts";
import { configProblems } from "./configcheck.ts";
import { findRepo, pluginRoot, type Repo } from "./paths.ts";
import type { Style } from "./style.ts";
import { availableTerminals, terminal } from "./terminals/index.ts";
import type { Check, Terminal } from "./terminal.ts";

export type DoctorCheck = Check & { group: string };

export const GROUPS = {
  setup: "Terminal and coding agent",
  tools: "Tools",
  github: "GitHub",
  config: "This repo's config",
  screenshots: "Screenshots",
} as const;

const INSTALL: Record<string, string> = {
  bun: "brew install oven-sh/bun/bun",
  git: "xcode-select --install",
  gh: "brew install gh",
  jq: "brew install jq",
  fswatch: "brew install fswatch",
  nc: "brew install netcat",
};

export function binaryCheck(bin: string, found: boolean): Check {
  return found ? { name: bin, ok: true, detail: "found" } : { name: bin, ok: false, detail: "not found on your PATH", fix: INSTALL[bin] ?? `install ${bin} and put it on your PATH` };
}

export function doctor(): DoctorCheck[] {
  const has = (bin: string) => run(["sh", "-c", `command -v ${bin}`]).code === 0;
  const bins = (names: string[]) => names.map((bin) => binaryCheck(bin, has(bin)));
  const setup: Check[] = [];
  let term: Terminal | undefined;
  try {
    term = terminal();
    setup.push({ name: "terminal", ok: true, detail: `${term.name}. Set FOREMAN_TERMINAL to pick another of ${availableTerminals().join(", ")}` });
    setup.push(...bins(term.requires), ...(term.checks?.() ?? []));
  } catch (error) {
    setup.push({ name: "terminal", ok: false, detail: (error as Error).message });
  }
  const repo = currentRepo();
  const config = repoConfig(repo);
  let coder: Agent | undefined;
  try {
    coder = agent();
    const others = availableAgents().length > 1 ? `. Set FOREMAN_AGENT or "agent" in .foreman/config.json to pick another of ${availableAgents().join(", ")}` : "";
    setup.push({ name: "coding agent", ok: true, detail: `${coder.name}${others}` });
    setup.push(...bins(coder.requires), ...(coder.checks?.(config) ?? []));
  } catch (error) {
    setup.push({ name: "coding agent", ok: false, detail: (error as Error).message });
  }
  const github: Check[] = [binaryCheck("gh", has("gh"))];
  if (has("gh")) {
    const ok = run(["gh", "auth", "status"]).code === 0;
    github.push(ok ? { name: "gh auth", ok, detail: "logged in" } : { name: "gh auth", ok, detail: "not logged in", fix: "gh auth login" });
  }
  return [
    ...inGroup(GROUPS.setup, setup),
    ...inGroup(GROUPS.tools, bins(["bun", "git", "fswatch", "jq", "nc"])),
    ...inGroup(GROUPS.github, github),
    ...inGroup(GROUPS.config, repo ? configChecks(repo) : []),
    ...inGroup(GROUPS.screenshots, [screenCheck(), playwrightCheck()]),
  ];
}

const inGroup = (group: string, checks: Check[]): DoctorCheck[] => checks.map((c) => ({ ...c, group }));

function screenCheck(): Check {
  const granted = run(["swift", join(pluginRoot, "scripts", "windows.swift"), "check"]).stdout.trim() === "granted";
  return granted
    ? { name: "screen recording", ok: true, detail: "allowed, for macOS app screenshots", optional: true }
    : { name: "screen recording", ok: false, detail: "not allowed for this terminal app. Only macOS app screenshots need it", fix: "System Settings > Privacy & Security > Screen & System Audio Recording, then allow this terminal app", optional: true };
}

function playwrightCheck(): Check {
  const browsers = join(process.env.HOME ?? "", "Library", "Caches", "ms-playwright");
  const found = run(["bunx", "playwright", "--version"]).code === 0 && run(["sh", "-c", `ls -d "${browsers}"/chromium* >/dev/null 2>&1`]).code === 0;
  return found
    ? { name: "playwright", ok: true, detail: "Chromium installed, for web screenshots", optional: true }
    : { name: "playwright", ok: false, detail: "Chromium not installed. Only web screenshots need it", fix: "bunx playwright install chromium", optional: true };
}

function currentRepo(): Repo | undefined {
  try {
    return findRepo();
  } catch {
    return undefined;
  }
}

export function configChecks(repo: Repo): Check[] {
  const path = join(repo.foreman, "config.json");
  if (!existsSync(path)) return [{ name: "config", ok: true, detail: "no .foreman/config.json, so Foreman uses its defaults" }];
  const text = readFileSync(path, "utf8");
  const lines = [...movedKeyLines(repoConfig(repo)), ...configProblems(text)];
  if (!lines.length) return [{ name: "config", ok: true, detail: ".foreman/config.json has only settings Foreman reads, each with an allowed value" }];
  return lines.map((detail) => ({ name: "config", ok: false, detail }));
}

function repoConfig(repo: Repo | undefined): Config {
  try {
    return repo ? loadConfig(repo) : {};
  } catch {
    return {};
  }
}

export const doctorFailed = (checks: Check[]): boolean => checks.some((c) => !c.ok && !c.optional);

// Every name shares one column, so the details line up down the whole page.
export function doctorLines(checks: DoctorCheck[], style: Style): string[] {
  const width = Math.max(0, ...checks.map((c) => c.name.length));
  const groups = [...new Set(checks.map((c) => c.group))];
  const line = (c: DoctorCheck) => {
    const mark = c.ok ? style.green("✓") : c.optional ? style.yellow("!") : style.red("✗");
    const head = `  ${mark} ${style.bold(c.name.padEnd(width))}  ${c.ok ? style.dim(c.detail) : c.detail}`;
    return c.ok || !c.fix ? [head] : [head, `${" ".repeat(width + 6)}${style.cyan(c.fix)}`];
  };
  const body = groups.flatMap((g) => ["", style.heading(g), ...checks.filter((c) => c.group === g).flatMap(line)]);
  return [...body.slice(1), "", doctorSummary(checks, style)];
}

export function doctorSummary(checks: Check[], style: Style): string {
  const failed = checks.filter((c) => !c.ok && !c.optional).length;
  const missing = checks.filter((c) => !c.ok && c.optional).length;
  const optional = missing ? ` ${missing} optional ${missing === 1 ? "check isn't" : "checks aren't"} met, so some features won't work.` : "";
  if (failed) return style.red(`${failed} ${failed === 1 ? "issue" : "issues"} to fix before Foreman can run.`) + optional;
  return style.green("Foreman is ready.") + optional;
}
