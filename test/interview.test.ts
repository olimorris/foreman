import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defaultConvention } from "../src/adr.ts";
import { interviewCommand, INTERVIEW_TOOLS as CLAUDE_INTERVIEW_TOOLS } from "../src/agents/claude/launch.ts";
import { loadConfig } from "../src/config.ts";
import { ensureForeman } from "../src/paths.ts";
import { applyProposal, existingAdr, interviewLaunch, interviewMessage, parseProposal, saveProposal, settle, takeProposal, type Proposal } from "../src/interview.ts";
import { TOOLS } from "../src/tools/index.ts";
import { toolsFor } from "../src/tools/tool.ts";
import { tempRepo } from "./helpers.ts";

const configPath = (repo: ReturnType<typeof tempRepo>) => join(repo.foreman, "config.json");

function repoWith(config: object) {
  const repo = tempRepo();
  ensureForeman(repo);
  writeFileSync(configPath(repo), JSON.stringify(config, null, 2) + "\n");
  return repo;
}

const proposal = (patch: Partial<Proposal> = {}): Proposal => ({ merging: "low", decisions: "none", overage: "25%", recording: { kind: "ledger" }, breaking: {}, never: [], ...patch });

const answers = { breaking: "", surface: [], never: [] };

describe("parseProposal", () => {
  test("reads the autonomy words, the overage and where decisions go", () => {
    expect(parseProposal({ merging: "low", decisions: "none", overage: " $5 ", record: "new", dir: "docs/adr/", ...answers }, undefined)).toEqual({ merging: "low", decisions: "none", overage: "$5", recording: { kind: "new", dir: "docs/adr" }, breaking: {}, never: [] });
  });

  test("none, 0% and an empty overage all mean no overage", () => {
    for (const overage of ["none", "0%", "", "$0"]) expect(parseProposal({ merging: "none", decisions: "breaking", overage, record: "ledger", ...answers }, undefined).overage).toBe("");
  });

  test("a new folder with no dir goes to docs/decisions", () => {
    expect(parseProposal({ merging: "none", decisions: "breaking", overage: "none", record: "new", ...answers }, undefined).recording).toEqual({ kind: "new", dir: "docs/decisions" });
  });

  test("refuses an autonomy word it doesn't know, a bad overage, an unknown record and a folder outside the repo", () => {
    expect(() => parseProposal({ merging: "lo", decisions: "breaking", overage: "none", record: "ledger", ...answers }, undefined)).toThrow('merging must be "none", "low", "medium" or "high", not "lo"');
    expect(() => parseProposal({ merging: "none", decisions: 1, overage: "none", record: "ledger", ...answers }, undefined)).toThrow('decisions must be "none", "breaking", "visible" or "all", not 1');
    expect(() => parseProposal({ merging: "none", decisions: "breaking", overage: "lots", record: "ledger", ...answers }, undefined)).toThrow("budget.overage");
    expect(() => parseProposal({ merging: "none", decisions: "breaking", overage: "none", record: "wiki", ...answers }, undefined)).toThrow("record must be existing, new or ledger");
    expect(() => parseProposal({ merging: "none", decisions: "breaking", overage: "none", record: "new", dir: "../elsewhere", ...answers }, undefined)).toThrow("inside the repo");
  });

  test("reads the breaking-change definition, the surface and the never list, dropping blanks and bullets", () => {
    const parsed = parseProposal({ merging: "none", decisions: "breaking", overage: "none", record: "ledger", breaking: " Any API change that isn't backwards compatible ", surface: ["CLI commands and flags", " ", "config keys"], never: ["- Merge a release PR", "", "Ship a change that breaks a user's setup without a backwards-compatible route"] }, undefined);
    expect(parsed.breaking).toEqual({ means: "Any API change that isn't backwards compatible", surface: ["CLI commands and flags", "config keys"] });
    expect(parsed.never).toEqual(["Merge a release PR", "Ship a change that breaks a user's setup without a backwards-compatible route"]);
  });

  test("refuses a proposal without the never list, so a forgetful session can't wipe it", () => {
    expect(() => parseProposal({ merging: "none", decisions: "breaking", overage: "none", record: "ledger", breaking: "", surface: [] }, undefined)).toThrow("never must be the whole never list");
  });

  test("existing needs an ADR folder on the base branch, and uses the one found", () => {
    expect(() => parseProposal({ merging: "none", decisions: "breaking", overage: "none", record: "existing", ...answers }, undefined)).toThrow("no ADR folder");
    expect(parseProposal({ merging: "none", decisions: "breaking", overage: "none", record: "existing", ...answers }, "docs/adr").recording).toEqual({ kind: "existing", dir: "docs/adr" });
  });
});

describe("applyProposal", () => {
  test("writes the autonomy settings, the overage and ledger-only decisions, keeping every other setting", () => {
    const repo = repoWith({ workers: { max: 4 }, rules: { never: ["Merge a release PR"], always: ["Fix a broken test"] }, budget: { perTask: 8, plan: 50, prices: { m: { input: 1, output: 2, cacheRead: 0 } } }, autonomy: { merging: { maxRisk: "none", withoutChecks: true } }, decisions: { record: "adr", adr: defaultConvention("docs/adr") } });
    applyProposal(repo, proposal({ never: ["Merge a release PR"] }));
    expect(loadConfig(repo)).toEqual({
      workers: { max: 4 },
      rules: { never: ["Merge a release PR"], always: ["Fix a broken test"] },
      budget: { perTask: 8, plan: 50, prices: { m: { input: 1, output: 2, cacheRead: 0 } }, overage: "25%" },
      autonomy: { merging: { maxRisk: "low", withoutChecks: true }, decisions: "none" },
      decisions: { record: "ledger" },
    });
  });

  test("writes the confirmed never list and breaking-change definition in place of the old ones", () => {
    const repo = repoWith({ rules: { never: ["Merge a release PR", "Delete a branch"], breaking: { means: "old words" } } });
    const breaking = { means: "Any API change that isn't backwards compatible", surface: ["CLI commands and flags"] };
    applyProposal(repo, proposal({ breaking, never: ["Merge a release PR", "Ship a change that breaks a user's setup without a backwards-compatible route"] }));
    expect(loadConfig(repo).rules?.never).toEqual(["Merge a release PR", "Ship a change that breaks a user's setup without a backwards-compatible route"]);
    expect(loadConfig(repo).rules?.breaking).toEqual(breaking);
  });

  test("an empty never list and the default definition remove both settings", () => {
    const repo = repoWith({ rules: { never: ["Merge a release PR"], breaking: { means: "old words" } } });
    applyProposal(repo, proposal());
    expect(loadConfig(repo).rules).toEqual({});
  });

  test("no overage removes the one already set", () => {
    const repo = repoWith({ budget: { perTask: 8, overage: "$5" } });
    applyProposal(repo, proposal({ overage: "" }));
    expect(loadConfig(repo).budget).toEqual({ perTask: 8 });
  });

  test("an existing folder saves the convention found on the base branch", () => {
    const repo = repoWith({});
    const found = { ...defaultConvention("docs/adr"), title: "# ADR-{N}: {title}" };
    applyProposal(repo, proposal({ recording: { kind: "existing", dir: "docs/adr" } }), () => found);
    expect(loadConfig(repo).decisions).toEqual({ record: "adr", adr: found });
  });

  test("keeping the folder already saved keeps its convention", () => {
    const saved = { ...defaultConvention("docs/adr"), pad: 3 };
    const repo = repoWith({ decisions: { record: "adr", adr: saved } });
    applyProposal(repo, proposal({ recording: { kind: "existing", dir: "docs/adr" } }), () => undefined);
    expect(loadConfig(repo).decisions?.adr).toEqual(saved);
  });

  test("a new folder starts the default convention there", () => {
    const repo = repoWith({});
    applyProposal(repo, proposal({ recording: { kind: "new", dir: "docs/decisions" } }));
    expect(loadConfig(repo).decisions?.adr?.dir).toBe("docs/decisions");
  });
});

describe("settle", () => {
  test("declining leaves .foreman/config.json exactly as it was", () => {
    const repo = repoWith({ autonomy: { merging: { maxRisk: "none" }, decisions: "breaking" }, workers: { max: 2 } });
    const before = readFileSync(configPath(repo), "utf8");
    let shown: string[] = [];
    const out = settle(repo, proposal(), (lines) => ((shown = lines), false));
    expect(out).toContain("unchanged");
    expect(readFileSync(configPath(repo), "utf8")).toBe(before);
    expect(shown).toEqual([
      "The interview proposes:",
      '  Merging "low": Foreman merges low-risk PRs (was "none")',
      '  Asking "none": the orchestrator never asks, and lists its calls in the PR (was "breaking")',
      "  Overage 25%: a task may run $1.25 past its $5.00 limit, and the plan $12.50 past its $50.00 limit (was none)",
      "  Decisions are recorded only in Foreman's ledger under .foreman/decisions, with no ADR files and no decisions PR",
      "  A breaking change means a user's existing setup stops working or needs changing",
      "  Public surface: not named",
      "  Never list: empty, unchanged",
    ]);
  });

  test("shows the breaking-change definition and each never rule, marking what changed", () => {
    const repo = repoWith({ rules: { never: ["Merge a release PR"] } });
    let shown: string[] = [];
    settle(repo, proposal({ breaking: { means: "Any API change that isn't backwards compatible", surface: ["CLI commands and flags", "config keys"] }, never: ["Merge a release PR", "Ship a change that breaks a user's setup without a backwards-compatible route"] }), (lines) => ((shown = lines), false));
    expect(shown.slice(-5)).toEqual([
      "  A breaking change means \"Any API change that isn't backwards compatible\" (was the default)",
      "  Public surface: CLI commands and flags, config keys (was not named)",
      "  Never list:",
      "    - Merge a release PR",
      "    - Ship a change that breaks a user's setup without a backwards-compatible route (new)",
    ]);
  });

  test("with no proposal, it asks nothing and changes nothing", () => {
    const repo = repoWith({ workers: { max: 2 } });
    const before = readFileSync(configPath(repo), "utf8");
    expect(settle(repo, undefined, () => { throw new Error("asked"); })).toContain("without a proposal");
    expect(readFileSync(configPath(repo), "utf8")).toBe(before);
  });

  test("confirming writes the proposal", () => {
    const repo = repoWith({});
    expect(settle(repo, proposal(), () => true)).toContain("Saved");
    expect(loadConfig(repo).autonomy).toEqual({ merging: { maxRisk: "low" }, decisions: "none" });
  });
});

describe("the merge policy", () => {
  const base = { merging: "low", decisions: "breaking", overage: "none", record: "ledger", ...answers };

  test("is read from the rules the session settled, with 0, false and [] taking a rule out", () => {
    expect(parseProposal(base, undefined).policy).toBeUndefined();
    expect(parseProposal({ ...base, max_lines: 400, max_files: 0, require_tests: false, categories: ["docs"], protect: [] }, undefined).policy).toEqual({ maxLines: 400, maxFiles: null, requireTests: null, categories: ["docs"], protect: null });
    expect(() => parseProposal({ ...base, max_lines: -1 }, undefined)).toThrow("max_lines must be a whole number, or 0 for no limit, not -1");
    expect(() => parseProposal({ ...base, require_tests: "yes" }, undefined)).toThrow("require_tests must be true or false");
    expect(() => parseProposal({ ...base, categories: "docs" }, undefined)).toThrow("categories must be an array");
  });

  test("is shown with what changed and written over what's set, through the saved proposal", () => {
    const repo = repoWith({ autonomy: { merging: { maxRisk: "low", maxLines: 100, maxFiles: 9, maxRounds: 1 } }, rules: { protect: ["a/**"], always: ["x"] } });
    saveProposal(repo, proposal({ policy: { maxLines: 400, maxFiles: null, requireTests: true, protect: ["a/**", "b/**"] } }));
    let shown: string[] = [];
    settle(repo, takeProposal(repo), (lines) => ((shown = lines), true));
    expect(shown.slice(shown.indexOf("  Merge policy:"), -1)).toEqual([
      "  Merge policy:",
      "    - at most 400 lines changed (maxLines) (new)",
      "    - approved within 1 review round (maxRounds)",
      "    - a test added or changed with any source change (requireTests) (new)",
      "    - nothing under a/**, b/** (rules.protect) (new)",
      "    - no longer: at most 100 lines changed (maxLines)",
      "    - no longer: at most 9 files changed (maxFiles)",
      "    - no longer: nothing under a/** (rules.protect)",
    ]);
    expect(loadConfig(repo).autonomy?.merging).toEqual({ maxRisk: "low", maxLines: 400, maxRounds: 1, requireTests: true });
    expect(loadConfig(repo).rules).toEqual({ always: ["x"], protect: ["a/**", "b/**"] });
  });

  test("stays as it is when the session settled none of it", () => {
    const repo = repoWith({ autonomy: { merging: { maxRisk: "low", maxLines: 100 } }, rules: { protect: ["a/**"] } });
    applyProposal(repo, proposal());
    expect(loadConfig(repo).autonomy?.merging).toEqual({ maxRisk: "low", maxLines: 100 });
    expect(loadConfig(repo).rules).toEqual({ protect: ["a/**"] });
  });

  test("reaches the session as what's set now and what's suggested for this repo", () => {
    expect(interviewMessage(repoWith({}), undefined, [])).toContain("- No merge policy yet\n- Suggested merge policy for this repo: at most 400 lines changed (maxLines), at most 15 files changed (maxFiles), approved within 2 review rounds (maxRounds), only category docs, tests, refactor (categories), nothing under .github/workflows/**");
    expect(interviewMessage(repoWith({ autonomy: { merging: { maxLines: 100 } } }), undefined, [])).toContain("- Merge policy: at most 100 lines changed (maxLines)");
  });
});

describe("the proposal file", () => {
  test("is read once, so a later interview never finds an old proposal", () => {
    const repo = repoWith({});
    saveProposal(repo, proposal());
    expect(takeProposal(repo)).toEqual(proposal());
    expect(takeProposal(repo)).toBeUndefined();
  });
});

describe("propose_settings", () => {
  test("is offered to the interview session alone", () => {
    expect(toolsFor(TOOLS, "interview").map((t) => t.name)).toEqual(["propose_settings"]);
    expect(toolsFor(TOOLS, "orchestrator").map((t) => t.name)).not.toContain("propose_settings");
    expect(toolsFor(TOOLS, "worker").map((t) => t.name)).not.toContain("propose_settings");
  });

  test("saves a proposal without touching .foreman/config.json", async () => {
    const repo = repoWith({ workers: { max: 2 } });
    const before = readFileSync(configPath(repo), "utf8");
    const tool = toolsFor(TOOLS, "interview")[0]!;
    const out = await tool.handler({ merging: "medium", decisions: "visible", overage: "$5", record: "ledger", breaking: "Any API change", surface: ["MCP tool names"], never: ["Merge a release PR"] }, { role: "interview", repo, term: () => { throw new Error("no tab"); } });
    expect(out).toContain('Merging "medium": Foreman merges PRs up to medium risk');
    expect(readFileSync(configPath(repo), "utf8")).toBe(before);
    expect(takeProposal(repo)).toEqual({ merging: "medium", decisions: "visible", overage: "$5", recording: { kind: "ledger" }, breaking: { means: "Any API change", surface: ["MCP tool names"] }, never: ["Merge a release PR"] });
  });
});

describe("the interview session", () => {
  test("has no tool that edits files or runs commands, and only Foreman's interview tool", () => {
    const repo = repoWith({});
    const cmd = interviewCommand(interviewLaunch(repo, undefined), []);
    const tools = cmd.slice(cmd.indexOf("--tools") + 1, cmd.indexOf("--allowedTools"));
    expect(tools).toEqual(CLAUDE_INTERVIEW_TOOLS);
    for (const writer of ["Edit", "Write", "Bash", "NotebookEdit"]) expect(tools).not.toContain(writer);
    expect(cmd).toContain("FOREMAN_ROLE=interview");
    expect(cmd).toContain("--strict-mcp-config");
    expect(cmd.at(-1)).toContain("Load the foreman:interview skill");
  });

  test("is told what the repo has now, the ADR folder it found and the user's adr skill", () => {
    const repo = repoWith({ autonomy: { merging: { maxRisk: "low" } }, budget: { perTask: 5, overage: "$2" }, rules: { never: ["Merge a release PR"], breaking: { means: "Any API change", surface: ["CLI flags"] } } });
    mkdirSync(join(repo.foreman, "skills", "adr"), { recursive: true });
    writeFileSync(join(repo.foreman, "skills", "adr", "SKILL.md"), "---\nname: adr\ndescription: How we write ADRs\n---\n\nUse MADR.\n");
    const msg = interviewMessage(repo, defaultConvention("docs/adr"), [{ name: "adr", description: "", body: "", path: join(repo.foreman, "skills", "adr", "SKILL.md") }]);
    expect(msg).toContain('autonomy.merging.maxRisk "low": Foreman merges low-risk PRs');
    expect(msg).toContain('autonomy.decisions "breaking":');
    expect(msg).toContain("overage $2");
    expect(msg).toContain("an ADR folder at docs/adr");
    expect(msg).toContain("adr skill at .foreman/skills/adr/SKILL.md");
    expect(msg).toContain('A breaking change means, in the user\'s words: "Any API change"');
    expect(msg).toContain("- Public surface: CLI flags");
    expect(msg).toContain("- The never list:\n  - Merge a release PR");
  });
});

test("existingAdr reads the ADR folder on the base branch", () => {
  const repo = tempRepo();
  expect(existingAdr(repo)).toBeUndefined();
  mkdirSync(join(repo.root, "docs", "adr"), { recursive: true });
  writeFileSync(join(repo.root, "docs", "adr", "0001-use-bun.md"), "# 1. Use Bun\n\nWe use Bun.\n");
  Bun.spawnSync(["git", "-C", repo.root, "add", "."]);
  Bun.spawnSync(["git", "-C", repo.root, "commit", "-qm", "adr"]);
  expect(existingAdr(repo)?.dir).toBe("docs/adr");
  expect(existsSync(join(repo.foreman, "interview.json"))).toBe(false);
});

describe('decisions.record "ledger" keeps decisions in the ledger only', () => {
  test("the adr tool refuses detect, init and write", async () => {
    const repo = repoWith({ decisions: { record: "ledger" } });
    const adr = toolsFor(TOOLS, "orchestrator").find((t) => t.name === "adr")!;
    const session = { role: "orchestrator" as const, repo, term: () => { throw new Error("no tab"); } };
    for (const action of ["detect", "init", "write"]) expect(() => adr.handler({ action }, session)).toThrow("only in Foreman's ledger");
    expect(loadConfig(repo).decisions).toEqual({ record: "ledger" });
  });

  test("the decisions index has no section for the repo's ADR folder", async () => {
    const repo = repoWith({ decisions: { record: "ledger" } });
    const { writeIndex } = await import("../src/decisions.ts");
    const text = readFileSync(writeIndex(repo), "utf8");
    expect(text).toContain("## Accepted");
    expect(text).not.toContain("## In the repo");
  });
});
