import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "./exec.ts";
import { GITHUB_TOKENS, type Agent } from "./agent.ts";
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
  bun: "brew install bun",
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
  if (coder && term) github.push(...workerChecks(coder, term));
  return [
    ...inGroup(GROUPS.setup, setup),
    ...inGroup(GROUPS.tools, bins(["bun", "git", "fswatch", "jq", "nc"])),
    ...inGroup(GROUPS.github, github),
    ...inGroup(GROUPS.config, repo ? configChecks(repo) : []),
    ...inGroup(GROUPS.screenshots, [screenCheck(), playwrightCheck()]),
  ];
}

// The variables the agent's own launch command sets and unsets, up to the agent itself.
function launchEnv(coder: Agent, term: Terminal): string[] {
  const cmd = coder.command({ role: "worker", label: "", prompt: "", socket: "", server: { name: "foreman", command: "", args: [], env: {}, tools: [] }, grants: { allowShell: [], denyShell: [], readDirs: [] }, skills: [], foreman: "", env: {}, unsetEnv: term.sessionEnv });
  if (cmd[0] !== "env") return ["env"];
  let end = 1;
  while (cmd[end] === "-u" || cmd[end]?.includes("=")) end += cmd[end] === "-u" ? 2 : 1;
  return cmd.slice(0, end);
}

/** Whether a GitHub token reaches a worker through the command Foreman starts it with, and what a worker can still do with gh's own login. */
export function workerChecks(coder: Agent, term: Terminal, probe = run): Check[] {
  const env = launchEnv(coder, term);
  return [workerTokenCheck(env, probe), ghLoginCheck(env, probe)];
}

function workerTokenCheck(env: string[], probe: typeof run): Check {
  const name = "worker tokens";
  // Every token is set first, so a launch that doesn't clear one fails even when the user has none today.
  const set = { env: Object.fromEntries(GITHUB_TOKENS.map((t) => [t, "foreman-doctor-probe"])) };
  const reaching = (stdout: string) => GITHUB_TOKENS.filter((t) => new RegExp(`^${t}=.`, "m").test(stdout));
  const launched = probe([...env, "env"], set);
  if (launched.code !== 0) return { name, ok: false, detail: `couldn't check the environment workers start with: ${launched.stderr.trim()}`, fix: "foreman update, then run foreman doctor again" };
  const direct = reaching(launched.stdout);
  if (direct.length) return { name, ok: false, detail: `workers start with ${direct.join(", ")}`, fix: "foreman update, then run foreman doctor again" };
  // A worker's shell commands run in a new shell, whose startup files can set a token again.
  for (const shell of ["zsh", "bash", "sh"]) {
    const started = probe([...env, shell, "-c", "env"], set);
    if (started.code === 127) continue;
    if (started.code !== 0) return { name, ok: false, detail: `couldn't check what ${shell} gives a worker: ${started.stderr.trim()}`, fix: `fix ${shell}'s startup files and run foreman doctor again` };
    const again = reaching(started.stdout);
    if (again.length) return { name, ok: false, detail: `${shell}'s startup files give workers ${again.join(", ")}`, fix: `move ${again.join(" and ")} out of the files ${shell} reads for every command, such as ~/.zshenv or $BASH_ENV, into one only your own terminals read, such as ~/.zprofile` };
  }
  return { name, ok: true, detail: `${GITHUB_TOKENS.join(", ")} don't reach workers` };
}

function ghLoginCheck(env: string[], probe: typeof run): Check {
  const name = "worker gh login";
  const status = probe([...env, "gh", "auth", "status"]);
  const said = status.stdout + status.stderr;
  const accounts = [...said.matchAll(/Logged in to (\S+) account (\S+)/g)].map((m) => `${m[2]} on ${m[1]}`);
  if (!accounts.length) return { name, ok: true, detail: "workers can't reach a gh login" };
  const scopes = [...new Set([...said.matchAll(/Token scopes: (.+)/g)].flatMap((m) => m[1]!.split(",").map((s) => s.trim().replace(/'/g, ""))))];
  return { name, ok: true, detail: `workers can still use gh's own login as ${accounts.join(" and ")}, which can print its token${scopes.length ? `, with scopes ${scopes.join(", ")}` : ""}` };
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
