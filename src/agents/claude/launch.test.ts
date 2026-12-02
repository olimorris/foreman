import { describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GITHUB_TOKENS, type Launch, type ReviewLaunch } from "../../agent.ts";
import { toolServer } from "../../mcp.ts";
import { loadSkills, skillsDir } from "../../skills.ts";
import { tempRepo } from "../../../test/helpers.ts";
import { command, mcpArgs, pluginArgs, reviewCommand, rolePrompt, SKILLS_PLUGIN, skillsPluginArgs, skillsPluginDir } from "./launch.ts";
import { pingContext, telegramChecks, telegramPlugins, telegramSetup } from "./telegram.ts";

const flag = (cmd: string[], name: string) => (cmd.includes(name) ? cmd[cmd.indexOf(name) + 1] : undefined);
const pluginDirs = (cmd: string[]) => cmd.flatMap((a, i) => (a === "--plugin-dir" ? [cmd[i + 1]] : []));
const grants = { allowShell: [], denyShell: ["foreman"], readDirs: [] };

const orchestrator = (extra: Partial<Launch> = {}): Launch => ({
  role: "orchestrator", label: "foreman", prompt: "You are the orchestrator.", socket: "/s.sock", server: toolServer("orchestrator", undefined, "/plugin"),
  grants, skills: [], foreman: "/r/.foreman", env: { FOREMAN_ROLE: "orchestrator" }, unsetEnv: [], ...extra,
});

const worker = (extra: Partial<Launch> = {}): Launch => ({
  role: "worker", label: "foreman T1", prompt: "You are a worker.", message: "go", socket: "/s/T1.sock", server: toolServer("worker", "T1", "/plugin"),
  grants: { allowShell: ["git add", "git commit", "git rebase"], denyShell: ["foreman"], readDirs: [] },
  skills: [], foreman: "/r/.foreman", env: { FOREMAN_ROLE: "worker", FOREMAN_TASK: "T1" }, unsetEnv: ["REX_SESSION"], ...extra,
});

describe("the orchestrator's command", () => {
  test("has no --model without one, and passes the model to claude", () => {
    expect(command(orchestrator(), [])).not.toContain("--model");
    expect(flag(command(orchestrator({ model: "opus" }), []), "--model")).toBe("opus");
  });

  test("can't run the foreman CLI, and allows only Foreman's own tools", () => {
    const cmd = command(orchestrator(), []);
    expect(cmd[cmd.indexOf("--disallowedTools") + 1]).toBe("Bash(foreman *)");
    const allowed = cmd.slice(cmd.indexOf("--allowedTools") + 1, cmd.indexOf("--disallowedTools"));
    expect(allowed.length).toBeGreaterThan(0);
    expect(allowed.every((a) => a.startsWith("mcp__foreman__"))).toBe(true);
  });

  test("carries on a recorded conversation with --resume", () => {
    const cmd = command(orchestrator({ resume: "second" }), []);
    expect(flag(cmd, "--resume")).toBe("second");
    expect(cmd).not.toContain("--continue");
    expect(command(orchestrator(), [])).not.toContain("--resume");
  });

  test("loads the role's prompt as an inline agent, with Claude Code's own lines after the shared ones", () => {
    const cmd = command(orchestrator(), []);
    const agents = JSON.parse(flag(cmd, "--agents")!);
    expect(flag(cmd, "--agent")).toBe("foreman-orchestrator");
    expect(agents["foreman-orchestrator"].prompt).toStartWith("You are the orchestrator.\n\n## Claude Code");
    expect(agents["foreman-orchestrator"].prompt).toContain("mcp__foreman__status");
  });

  test("gets only the built-in tools it uses and only Foreman's MCP server", () => {
    const cmd = command(orchestrator(), []);
    expect(flag(cmd, "--tools")).toBe("Bash");
    expect(cmd).toContain("--strict-mcp-config");
  });

  test("sets the session's variables and nothing else", () => {
    expect(command(orchestrator(), []).slice(0, 3)).toEqual(["env", "FOREMAN_ROLE=orchestrator", "claude"]);
  });
});

describe("Telegram pings", () => {
  test("without them, the orchestrator starts with no channel and no settings", () => {
    const cmd = command(orchestrator(), ["telegram@claude-plugins-official"]);
    expect(cmd).not.toContain("--channels");
    expect(cmd).not.toContain("--settings");
  });

  test("with them, the orchestrator keeps the user's MCP servers so the plugin's server still starts", () => {
    const cmd = command(orchestrator({ pings: true }), ["telegram@claude-plugins-official"]);
    expect(cmd).toContain("--tools");
    expect(cmd).not.toContain("--strict-mcp-config");
  });

  test("with them, the orchestrator loads the installed plugin as a channel", () => {
    const cmd = command(orchestrator({ pings: true }), ["telegram@anthropic-plugin-directory"]);
    expect(flag(cmd, "--channels")).toBe("plugin:telegram@anthropic-plugin-directory");
    expect(JSON.parse(flag(cmd, "--settings")!)).toEqual({ enabledPlugins: { "telegram@anthropic-plugin-directory": true } });
    expect(cmd.slice(-2)).toEqual(["-n", "foreman"]);
  });

  test("with two copies installed, the orchestrator loads the official one and turns the other off", () => {
    const cmd = command(orchestrator({ pings: true }), ["telegram@anthropic-plugin-directory", "telegram@claude-plugins-official"]);
    expect(flag(cmd, "--channels")).toBe("plugin:telegram@claude-plugins-official");
    expect(JSON.parse(flag(cmd, "--settings")!).enabledPlugins).toEqual({ "telegram@anthropic-plugin-directory": false, "telegram@claude-plugins-official": true });
  });

  test("with no plugin installed, the orchestrator still asks for the official one", () => {
    expect(flag(command(orchestrator({ pings: true }), []), "--channels")).toBe("plugin:telegram@claude-plugins-official");
  });

  test("a worker starts with every installed Telegram plugin turned off, so it can't take the bot from the orchestrator", () => {
    const settings = (telegram: string[]) => JSON.parse(flag(command(worker(), telegram), "--settings")!);
    expect(settings(["telegram@anthropic-plugin-directory", "telegram@claude-plugins-official"]).enabledPlugins).toEqual({ "telegram@anthropic-plugin-directory": false, "telegram@claude-plugins-official": false });
    expect(settings([])).not.toHaveProperty("enabledPlugins");
    expect(command(worker(), ["telegram@x"])).not.toContain("--channels");
  });

  test("the installed plugins come from Claude Code's plugin list", () => {
    const dir = mkdtempSync(join(tmpdir(), "foreman-claude-"));
    expect(telegramPlugins(dir)).toEqual([]);
    mkdirSync(join(dir, "plugins"));
    writeFileSync(join(dir, "plugins", "installed_plugins.json"), JSON.stringify({ version: 2, plugins: { "telegram@anthropic-plugin-directory": [], "slack@claude-plugins-official": [] } }));
    expect(telegramPlugins(dir)).toEqual(["telegram@anthropic-plugin-directory"]);
  });

  test("the setup reads the plugin's token and allowlist", () => {
    const dir = mkdtempSync(join(tmpdir(), "foreman-telegram-"));
    const saved = process.env.TELEGRAM_BOT_TOKEN;
    delete process.env.TELEGRAM_BOT_TOKEN;
    try {
      expect(telegramSetup(dir)).toEqual({ token: false, chats: [], access: join(dir, "access.json") });
      writeFileSync(join(dir, ".env"), "TELEGRAM_BOT_TOKEN=123:abc\n");
      writeFileSync(join(dir, "access.json"), JSON.stringify({ dmPolicy: "allowlist", allowFrom: ["412587349"] }));
      expect(telegramSetup(dir)).toEqual({ token: true, chats: ["412587349"], access: join(dir, "access.json") });
    } finally {
      if (saved !== undefined) process.env.TELEGRAM_BOT_TOKEN = saved;
    }
  });

  test("foreman doctor checks the plugin only when the setting is on", () => {
    const paired = () => ({ token: true, chats: ["1"], access: "" });
    const on = { telegram: { when: "the run is finished" } };
    expect(telegramChecks({}, [], paired)).toEqual([]);
    expect(telegramChecks(on, [], paired)[0]).toMatchObject({ ok: false, fix: "/plugin install telegram@claude-plugins-official" });
    expect(telegramChecks(on, ["telegram@x"], () => ({ token: false, chats: [], access: "" }))[0]).toMatchObject({ ok: false, fix: expect.stringContaining("/telegram:configure") });
    expect(telegramChecks(on, ["telegram@x"], () => ({ token: true, chats: [], access: "" }))[0]).toMatchObject({ ok: false, fix: expect.stringContaining("/telegram:access pair") });
    expect(telegramChecks(on, ["telegram@x"], paired)[0]).toMatchObject({ ok: true });
  });

  test("the orchestrator gets the user's words for when to ping, and the chat to send to", () => {
    const text = pingContext("only when a question has waited 10 minutes, or the run is finished", () => ({ token: true, chats: ["412587349"], access: "/state/access.json" })).join("\n");
    expect(text).toContain("Telegram pings are on. Ping the user with the Telegram plugin's reply tool, chat_id 412587349, when this holds, in their words: only when a question has waited 10 minutes, or the run is finished");
  });

  test("before pairing, the orchestrator learns where to find the chat once the user pairs in its tab", () => {
    const text = pingContext("always", () => ({ token: true, chats: [], access: "/state/access.json" })).join("\n");
    expect(text).toContain("isn't paired with the user yet");
    expect(text).toContain("the chat_id is the first entry in allowFrom in /state/access.json");
    expect(text).toContain("your words for when to ping are: always");
  });
});

describe("a worker's command", () => {
  test("starts Foreman's MCP server as a worker on its own task", () => {
    const config = JSON.parse(flag(command(worker(), []), "--mcp-config")!);
    expect(config.mcpServers.foreman.env).toMatchObject({ FOREMAN_ROLE: "worker", FOREMAN_TASK: "T1" });
  });

  test("runs in auto mode with its grants as allow and deny rules", () => {
    const cmd = command(worker(), []);
    expect(flag(cmd, "--permission-mode")).toBe("auto");
    expect(cmd.slice(cmd.indexOf("--allowedTools") + 1, cmd.indexOf("--allowedTools") + 4)).toEqual(["Bash(git add *)", "Bash(git commit *)", "Bash(git rebase *)"]);
    expect(flag(cmd, "--disallowedTools")).toBe("Bash(foreman *)");
    expect(flag(cmd, "--agent")).toBe("foreman-worker");
  });

  test("drops the terminal's session variables and ends with its first message", () => {
    const cmd = command(worker({ resume: "s-1" }), []);
    expect(cmd.slice(0, cmd.indexOf("claude"))).toEqual(["env", "-u", "REX_SESSION", ...GITHUB_TOKENS.flatMap((t) => ["-u", t]), "FOREMAN_ROLE=worker", "FOREMAN_TASK=T1"]);
    expect(cmd.slice(-4)).toEqual(["--resume", "s-1", "--", "go"]);
    expect(command(worker(), [])).not.toContain("--model");
  });
});

describe("GitHub tokens", () => {
  test("every form is cleared from a worker's environment, so a process it starts sees none", () => {
    const cmd = command(worker(), []);
    const env = Object.fromEntries(["PATH", "HOME"].map((k) => [k, process.env[k]!]).concat(["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"].map((t) => [t, "secret"])));
    const out = Bun.spawnSync([...cmd.slice(0, cmd.indexOf("claude")), "env"], { env }).stdout.toString();
    expect(out).toContain("FOREMAN_TASK=T1");
    expect(out).not.toContain("secret");
  });

  test("a token in the user's Claude Code settings is emptied too", () => {
    const { env } = JSON.parse(flag(command(worker({ resume: "s-1" }), []), "--settings")!);
    expect(env).toEqual({ CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: "0", GH_TOKEN: "", GITHUB_TOKEN: "", GH_ENTERPRISE_TOKEN: "", GITHUB_ENTERPRISE_TOKEN: "" });
  });

  test("the orchestrator keeps them, because Foreman pushes from its session", () => {
    expect(command(orchestrator(), []).join(" ")).not.toContain("_TOKEN");
  });
});

describe("the reviewer's command", () => {
  const review = (extra: Partial<ReviewLaunch> = {}): ReviewLaunch => ({ prompt: "Review it.", schema: { type: "object" }, grants: { allowShell: [], denyShell: [], readDirs: ["/t/T1", "/r/decisions"] }, ...extra });

  test("runs on the model when it's set, and Claude Code's default otherwise, within its budget", () => {
    const cmd = reviewCommand(review({ model: "sonnet", budget: 2 }), []);
    expect(flag(cmd, "--model")).toBe("sonnet");
    expect(flag(cmd, "--max-budget-usd")).toBe("2.00");
    expect(reviewCommand(review(), [])).not.toContain("--model");
  });

  test("loads Foreman's plugin, so its hooks check the reviewer's calls too, and still gets no tools but its own", () => {
    const cmd = reviewCommand(review(), []);
    expect(cmd.join(" ")).toContain(pluginArgs().join(" "));
    expect(pluginArgs()[0]).toBe("--plugin-dir");
    expect(flag(cmd, "--tools")).toBe("Read,Grep,Glob");
    expect(flag(cmd, "--allowedTools")).toBe("Read,Grep,Glob");
    expect(cmd).not.toContain("--mcp-config");
  });

  test("reads only, and only the folders it's granted outside the worktree", () => {
    const cmd = reviewCommand(review(), []);
    expect(flag(cmd, "--tools")).toBe("Read,Grep,Glob");
    expect(cmd.slice(cmd.indexOf("--add-dir") + 1, cmd.indexOf("--add-dir") + 3)).toEqual(["/t/T1", "/r/decisions"]);
    expect(flag(cmd, "--append-system-prompt")).toBe("Review it.");
  });

  test("starts with every installed Telegram plugin turned off", () => {
    const cmd = reviewCommand(review(), ["telegram@anthropic-plugin-directory"]);
    expect(JSON.parse(flag(cmd, "--settings")!)).toEqual({ enabledPlugins: { "telegram@anthropic-plugin-directory": false } });
    expect(cmd).not.toContain("--channels");
    expect(reviewCommand(review(), [])).not.toContain("--settings");
  });
});

test("mcpArgs starts foreman mcp with the session's role and task", () => {
  const [name, json] = mcpArgs(toolServer("worker", "T3", "/plugin"));
  expect(name).toBe("--mcp-config");
  expect(JSON.parse(json!).mcpServers.foreman).toMatchObject({ type: "stdio", command: "/plugin/bin/foreman", args: ["mcp"], env: { FOREMAN_ROLE: "worker", FOREMAN_TASK: "T3" } });
  expect(JSON.parse(mcpArgs(toolServer("orchestrator", undefined, "/plugin"))[1]!).mcpServers.foreman.env).not.toHaveProperty("FOREMAN_TASK");
});

test("a marketplace install isn't loaded a second time with --plugin-dir", () => {
  expect(pluginArgs("/Users/me/.claude/plugins/cache/foreman")).toEqual([]);
  expect(pluginArgs("/code/foreman")).toEqual(["--plugin-dir", "/code/foreman"]);
});

test("a role with no lines of Claude Code's own keeps its shared prompt as it is", () => {
  expect(rolePrompt("reviewer", "Review it.\n")).toBe("Review it.\n");
});

function addSkill(dir: string, name: string, text: string) {
  mkdirSync(join(dir, name), { recursive: true });
  writeFileSync(join(dir, name, "SKILL.md"), text);
}

describe("the skills plugin", () => {
  const args = (repo: { foreman: string }) => skillsPluginArgs(loadSkills(repo as never), repo.foreman);

  test("without skills, sessions start with no skills plugin and nothing is written", () => {
    const repo = tempRepo();
    expect(args(repo)).toEqual([]);
    mkdirSync(skillsDir(repo), { recursive: true });
    expect(args(repo)).toEqual([]);
    expect(existsSync(skillsPluginDir(repo.foreman))).toBe(false);
  });

  test("with skills, the plugin links back to each skill instead of copying it", () => {
    const repo = tempRepo();
    addSkill(skillsDir(repo), "pull-request", "---\nname: pull-request\ndescription: Write the PR.\n---\nOne line commits.\n");
    expect(args(repo)).toEqual(["--plugin-dir", skillsPluginDir(repo.foreman)]);
    expect(args(repo)).toEqual(["--plugin-dir", skillsPluginDir(repo.foreman)]);
    expect(JSON.parse(readFileSync(join(skillsPluginDir(repo.foreman), ".claude-plugin", "plugin.json"), "utf8")).name).toBe(SKILLS_PLUGIN);
    const link = join(skillsPluginDir(repo.foreman), "skills", "pull-request");
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(realpathSync(link)).toBe(realpathSync(join(skillsDir(repo), "pull-request")));
  });

  test("a skill added or removed reaches the plugin when the next session starts", () => {
    const repo = tempRepo();
    addSkill(skillsDir(repo), "pull-request", "---\ndescription: Write the PR.\n---\nOne line commits.\n");
    addSkill(skillsDir(repo), "review", "---\ndescription: Review code.\n---\nNo TODOs.\n");
    args(repo);
    rmSync(join(skillsDir(repo), "review"), { recursive: true });
    addSkill(skillsDir(repo), "adr", "---\ndescription: Records decisions.\n---\nOne per file.\n");
    args(repo);
    expect(readdirSync(join(skillsPluginDir(repo.foreman), "skills")).sort()).toEqual(["adr", "pull-request"]);
  });

  test("a plugin from before global skills, linked whole to .foreman/skills, is rebuilt without touching the user's skills", () => {
    const repo = tempRepo();
    addSkill(skillsDir(repo), "pull-request", "---\ndescription: Write the PR.\n---\nOne line commits.\n");
    mkdirSync(skillsPluginDir(repo.foreman), { recursive: true });
    symlinkSync(join("..", "skills"), join(skillsPluginDir(repo.foreman), "skills"));
    args(repo);
    expect(lstatSync(join(skillsPluginDir(repo.foreman), "skills")).isDirectory()).toBe(true);
    expect(readdirSync(skillsDir(repo))).toEqual(["pull-request"]);
    expect(realpathSync(join(skillsPluginDir(repo.foreman), "skills", "pull-request"))).toBe(realpathSync(join(skillsDir(repo), "pull-request")));
  });

  test("the orchestrator and every worker load the skills plugin", () => {
    const repo = tempRepo();
    addSkill(skillsDir(repo), "pull-request", "---\ndescription: Write the PR.\n---\nOne line commits.\n");
    const skills = loadSkills(repo);
    expect(pluginDirs(command(orchestrator({ skills, foreman: repo.foreman }), []))).toContain(skillsPluginDir(repo.foreman));
    expect(pluginDirs(command(worker({ skills, foreman: repo.foreman }), []))).toContain(skillsPluginDir(repo.foreman));
  });
});
