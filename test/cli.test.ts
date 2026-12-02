import { describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureForeman } from "../src/paths.ts";
import { tempRepo } from "./helpers.ts";

const cli = (...args: string[]) => {
  const p = Bun.spawnSync(["bun", join(import.meta.dir, "..", "src", "cli.ts"), ...args], { cwd: tmpdir(), env: { ...process.env, NO_COLOR: "1" } });
  return { out: p.stdout.toString(), err: p.stderr.toString(), code: p.exitCode };
};

test("foreman report says it's gone and points at the MCP tool", () => {
  const r = cli("report", "done", "built it");
  expect(r.err).toContain("report isn't a command anymore");
  expect(r.err).toContain("the report tool on Foreman's MCP server");
  expect(r.code).toBe(2);
});

test("an unknown command still says there's no such command", () => {
  const r = cli("frobnicate");
  expect(r.err).toContain(`there's no command "frobnicate"`);
  expect(r.code).toBe(2);
});

test("foreman help leaves out the commands agents call", () => {
  const r = cli("help");
  expect(r.code).toBe(0);
  for (const gone of ["report", "spawn", "watch", "baseline", "together", "tidy", "deliver"]) expect(r.out).not.toMatch(new RegExp(`^  ${gone}\\b`, "m"));
  expect(r.out).toMatch(/^  status \[--json\]/m);
});

test("foreman remove refuses outside a git repo without touching anything", () => {
  const r = cli("remove");
  expect(r.err).toContain("not inside a git repository");
  expect(r.code).toBe(1);
});

describe("bin/foreman", () => {
  // A stand-in cli.ts next to a copy of the script, so the handoff runs without a real claude or tab.
  const launcher = (cli: string) => {
    const dir = mkdtempSync(join(tmpdir(), "foreman-bin-"));
    mkdirSync(join(dir, "bin"));
    mkdirSync(join(dir, "src"));
    copyFileSync(join(import.meta.dir, "..", "bin", "foreman"), join(dir, "bin", "foreman"));
    writeFileSync(join(dir, "src", "cli.ts"), cli);
    const tmp = mkdtempSync(join(tmpdir(), "foreman-tmp-"));
    return (...args: string[]) => {
      const p = Bun.spawnSync(["sh", join(dir, "bin", "foreman"), ...args], { env: { ...process.env, TMPDIR: tmp } });
      return { out: p.stdout.toString(), code: p.exitCode, left: readdirSync(tmp) };
    };
  };
  const handsOff = launcher(`
    const file = process.env.FOREMAN_EXEC;
    if (Bun.argv[2] === "up" && file && Bun.argv[3] !== "--refuse") require("node:fs").writeFileSync(file, "exec sh -c 'echo \\"handed [$FOREMAN_EXEC]\\"; exit 7'");
    console.log("foreman " + Bun.argv[2] + " [" + (file ?? "") + "]");
    process.exitCode = 3;
  `);

  test("foreman up runs the command it was handed after Foreman exits, with claude's exit code", () => {
    const r = handsOff("up");
    expect(r.out).toMatch(/^foreman up \[.+\]\nhanded \[\]\n$/);
    expect(r.code).toBe(7);
    expect(r.left).toEqual([]);
  });

  test("foreman up that hands nothing over exits with Foreman's own code", () => {
    const r = handsOff("up", "--refuse");
    expect(r.out).toMatch(/^foreman up \[.+\]\n$/);
    expect(r.code).toBe(3);
    expect(r.left).toEqual([]);
  });

  test("other commands get no handoff file", () => {
    const r = handsOff("status");
    expect(r.out).toBe("foreman status []\n");
    expect(r.code).toBe(3);
  });
});

describe("foreman hook in the interview session", () => {
  const hook = (cwd: string, input: object) => {
    const p = Bun.spawnSync(["bun", join(import.meta.dir, "..", "src", "cli.ts"), "hook", "pre-tool-use"], { cwd, stdin: Buffer.from(JSON.stringify({ cwd, ...input })), env: { ...process.env, FOREMAN_ROLE: "interview", FOREMAN_AGENT: "claude" } });
    return p.stdout.toString();
  };

  test("refuses an edit to .foreman/config.json, by edit tool or shell", () => {
    const repo = tempRepo();
    ensureForeman(repo);
    const config = join(repo.foreman, "config.json");
    expect(hook(repo.root, { tool_name: "Write", tool_input: { file_path: config } })).toContain("can't change .foreman/config.json");
    expect(hook(repo.root, { tool_name: "Bash", tool_input: { command: `echo '{}' > ${config}` } })).toContain("can't change .foreman/config.json");
  });

  test("lets a read through", () => {
    const repo = tempRepo();
    ensureForeman(repo);
    expect(hook(repo.root, { tool_name: "Bash", tool_input: { command: `cat ${join(repo.foreman, "config.json")}` } })).toBe("{}\n");
  });
});
