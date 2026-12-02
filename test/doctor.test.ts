import { describe, expect, test } from "bun:test";
import { GITHUB_TOKENS, type Agent } from "../src/agent.ts";
import { claude } from "../src/agents/claude/index.ts";
import { binaryCheck, doctorFailed, doctorLines, workerChecks, type DoctorCheck } from "../src/doctor.ts";
import type { Result, RunOptions } from "../src/exec.ts";
import { COLOUR, PLAIN } from "../src/style.ts";
import { fakeTerminal } from "./helpers.ts";

const pass = (group: string, name: string, detail = "found"): DoctorCheck => ({ group, name, ok: true, detail });

const healthy: DoctorCheck[] = [
  pass("Terminal and coding agent", "terminal", "Rex"),
  pass("Terminal and coding agent", "claude version", "2.1.90"),
  pass("Tools", "jq"),
  pass("Screenshots", "playwright", "Chromium installed, for web screenshots"),
];

describe("foreman doctor's output", () => {
  test("every passing check gets a tick under its group, and the run ends with Foreman ready", () => {
    expect(doctorLines(healthy, PLAIN)).toEqual([
      "Terminal and coding agent",
      "  ✓ terminal        Rex",
      "  ✓ claude version  2.1.90",
      "",
      "Tools",
      "  ✓ jq              found",
      "",
      "Screenshots",
      "  ✓ playwright      Chromium installed, for web screenshots",
      "",
      "Foreman is ready.",
    ]);
  });

  test("a failing check gets a cross and its fix indented under the detail, and the summary counts the issues", () => {
    const checks = [...healthy.slice(0, 2), { ...binaryCheck("jq", false), group: "Tools" }, { ...binaryCheck("nc", false), group: "Tools" }];
    expect(doctorLines(checks, PLAIN).slice(4)).toEqual([
      "Tools",
      "  ✗ jq              not found on your PATH",
      "                    brew install jq",
      "  ✗ nc              not found on your PATH",
      "                    brew install netcat",
      "",
      "2 issues to fix before Foreman can run.",
    ]);
  });

  test("a missing optional check gets a warning and doesn't fail the run", () => {
    const checks: DoctorCheck[] = [
      pass("Tools", "jq"),
      { group: "Screenshots", name: "playwright", ok: false, optional: true, detail: "Chromium not installed. Only web screenshots need it", fix: "bunx playwright install chromium" },
    ];
    expect(doctorLines(checks, PLAIN).slice(3)).toEqual([
      "Screenshots",
      "  ! playwright  Chromium not installed. Only web screenshots need it",
      "                bunx playwright install chromium",
      "",
      "Foreman is ready. 1 optional check isn't met, so some features won't work.",
    ]);
    expect(doctorFailed(checks)).toBe(false);
    expect(doctorFailed([...checks, { group: "Tools", name: "gh", ok: false, detail: "not found on your PATH" }])).toBe(true);
  });

  test("a failing check with no fix gets only its own line", () => {
    const checks: DoctorCheck[] = [{ group: "This repo's config", name: "config", ok: false, detail: 'workers.max is "two", but it must be a whole number above 0' }];
    expect(doctorLines(checks, PLAIN)).toEqual([
      "This repo's config",
      '  ✗ config  workers.max is "two", but it must be a whole number above 0',
      "",
      "1 issue to fix before Foreman can run.",
    ]);
  });

  test("in colour, the marks are green, red and yellow, and plain output has no colour codes", () => {
    const checks: DoctorCheck[] = [
      pass("Tools", "jq"),
      { ...binaryCheck("nc", false), group: "Tools" },
      { group: "Screenshots", name: "playwright", ok: false, optional: true, detail: "missing" },
    ];
    const coloured = doctorLines(checks, COLOUR).join("\n");
    expect(coloured).toContain(COLOUR.green("✓"));
    expect(coloured).toContain(COLOUR.red("✗"));
    expect(coloured).toContain(COLOUR.yellow("!"));
    expect(doctorLines(checks, PLAIN).join("\n")).not.toContain("\x1b[");
  });
});

describe("the worker environment check", () => {
  const ok = (stdout = ""): Result => ({ code: 0, stdout, stderr: "" });
  // Answers like the real env: it drops what -u names, sets what K=V gives and keeps the rest of what it was started with.
  const fakeEnv = (shells: Record<string, Result> = {}, gh: Result = ok()) => (cmd: string[], opts: RunOptions = {}): Result => {
    const vars = new Map(Object.entries(opts.env ?? {}));
    let i = 1;
    while (cmd[i] === "-u" || cmd[i]?.includes("=")) {
      if (cmd[i] === "-u") vars.delete(cmd[i + 1]!);
      else vars.set(cmd[i]!.split("=")[0]!, cmd[i]!.split("=")[1]!);
      i += cmd[i] === "-u" ? 2 : 1;
    }
    if (cmd[i] === "gh") return gh;
    return shells[cmd[i]!] ?? ok([...vars].map(([k, v]) => `${k}=${v}`).join("\n"));
  };
  const tokens = (probe: ReturnType<typeof fakeEnv>, coder: Agent = claude) => workerChecks(coder, fakeTerminal(), probe).find((c) => c.name === "worker tokens")!;
  const login = (gh: Result) => workerChecks(claude, fakeTerminal(), fakeEnv({}, gh)).find((c) => c.name === "worker gh login")!;

  test("passes when the launch clears every token", () => {
    expect(tokens(fakeEnv())).toEqual({ name: "worker tokens", ok: true, detail: "GH_TOKEN, GITHUB_TOKEN, GH_ENTERPRISE_TOKEN, GITHUB_ENTERPRISE_TOKEN don't reach workers" });
  });

  test("fails for any token the launch leaves in, whether or not the user has one set", () => {
    for (const left of GITHUB_TOKENS) {
      const leaky = { ...claude, command: () => ["env", ...GITHUB_TOKENS.filter((t) => t !== left).flatMap((t) => ["-u", t]), "claude"] };
      const check = tokens(fakeEnv(), leaky);
      expect(check).toMatchObject({ ok: false, detail: `workers start with ${left}` });
      expect(doctorFailed([Object.assign({ group: "GitHub" }, check)])).toBe(true);
    }
    expect(tokens(fakeEnv(), { ...claude, command: () => ["other-agent"] })).toMatchObject({ ok: false, detail: `workers start with ${GITHUB_TOKENS.join(", ")}` });
  });

  test("fails when a shell's startup files set a token again, and says which shell", () => {
    expect(tokens(fakeEnv({ zsh: ok("PATH=/bin\nGITHUB_TOKEN=abc") }))).toMatchObject({ ok: false, detail: "zsh's startup files give workers GITHUB_TOKEN", fix: expect.stringContaining("~/.zshenv") });
    expect(tokens(fakeEnv({ bash: ok("GH_TOKEN=abc") })).detail).toBe("bash's startup files give workers GH_TOKEN");
    expect(tokens(fakeEnv({ zsh: ok("GH_TOKEN=") })).ok).toBe(true);
  });

  test("a missing shell is skipped, but a check that can't run fails", () => {
    expect(tokens(fakeEnv({ zsh: { code: 127, stdout: "", stderr: "" } })).ok).toBe(true);
    expect(tokens(fakeEnv({ zsh: { code: 1, stdout: "", stderr: "bad rc" } }))).toMatchObject({ ok: false, detail: "couldn't check what zsh gives a worker: bad rc" });
    expect(tokens(fakeEnv({ env: { code: 2, stdout: "", stderr: "no env" } }))).toMatchObject({ ok: false, detail: "couldn't check the environment workers start with: no env" });
  });

  test("says what gh's own login still lets a worker do", () => {
    const said = "github.com\n  ✓ Logged in to github.com account sam (keyring)\n  - Token: gho_***\n  - Token scopes: 'gist', 'repo'\n";
    expect(login(ok(said))).toEqual({ name: "worker gh login", ok: true, detail: "workers can still use gh's own login as sam on github.com, which can print its token, with scopes gist, repo" });
    expect(login({ code: 1, stdout: "", stderr: "You are not logged into any GitHub hosts." }).detail).toBe("workers can't reach a gh login");
  });
});
