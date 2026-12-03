import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { doctor, doctorFailed, doctorLines } from "./doctor.ts";
import { printBanner } from "./banner.ts";
import { goneText, helpText, usageError, UsageError } from "./help.ts";
import { statusText } from "./status.ts";
import { serve, SERVER_NAME } from "./mcp.ts";
import { TOOLS } from "./tools/index.ts";
import { asRole } from "./tools/tool.ts";
import { styleFor } from "./style.ts";
import { runReview } from "./review.ts";
import { join } from "node:path";
import { configEdit, handleEvent, mergeOrPush } from "./hooks.ts";
import { clearProposal, existingAdr, interviewCommand, interviewLaunch, settle, takeProposal } from "./interview.ts";
import { agent } from "./agents/index.ts";
import { ensureForeman, findRepo, pluginRoot, socketPath, type Repo } from "./paths.ts";
import { terminal } from "./terminals/index.ts";
import { requireSession, tryNameTab, type Terminal } from "./terminal.ts";
import { budgetOverview } from "./overview.ts";
import { findTask, loadTasks } from "./state.ts";
import { handoffCommand, lastOrchestratorSession, orchestratorCommand, opensStatusPane, orchestratorModel, startLines, whereToStart } from "./up.ts";
import { workers } from "./plan.ts";
import { forTerminal, page, summaryText, writeSummary } from "./summary.ts";
import { timelineText } from "./timeline.ts";
import { removeForeman } from "./remove.ts";
import { budgetLine, costText, resetBudget, setBudget } from "./cost.ts";
import { restartedLine, restartWorker, resume, resumedLine } from "./stop.ts";
import { onModel } from "./spawn.ts";
import { gatherPane, livePane, openPane, renderPane, spendByTask } from "./pane.ts";
import { changeNotes, listNotes, loadNotes } from "./notes.ts";
import { knownRepos, pickRepo, recordRepo, type KnownRepo } from "./registry.ts";
import { downLines, downRepo, listLines, repoRun } from "./down.ts";
import { halt, haltLines, haltOff, resumeAfterHalt } from "./halt/index.ts";

function version(): string {
  return JSON.parse(readFileSync(join(pluginRoot, ".claude-plugin", "plugin.json"), "utf8")).version;
}

function serveMcp(): Promise<void> {
  let term: Terminal | undefined;
  return serve({ name: SERVER_NAME, version: version(), tools: TOOLS, session: { role: asRole(process.env.FOREMAN_ROLE), task: process.env.FOREMAN_TASK, repo: findRepo(), term: () => (term ??= terminal()) } });
}

function flags(args: string[]): { positional: string[]; opts: Record<string, string[]> } {
  const positional: string[] = [];
  const opts: Record<string, string[]> = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (!a.startsWith("--")) positional.push(a);
    else if (["--json", "--once", "--live", "--discard", "--new", "--no-status-pane", "--off"].includes(a)) opts[a.slice(2)] = ["true"];
    else (opts[a.slice(2)] ??= []).push(args[++i] ?? "");
  }
  return { positional, opts };
}

async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  // The coding agent starts the server, and anything else on stdout would break its protocol.
  if (cmd === "mcp") return await serveMcp(), 0;
  const term = terminal();
  const { positional, opts } = flags(rest);

  switch (cmd) {
    case undefined:
    case "help":
    case "--help":
    case "-h":
      console.log(helpText());
      return 0;
    case "version":
    case "--version":
      console.log(version());
      return 0;
    case "doctor": {
      printBanner();
      const checks = doctor();
      console.log(doctorLines(checks, styleFor()).join("\n"));
      return doctorFailed(checks) ? 1 : 0;
    }
    case "up": {
      const handoff = process.env.FOREMAN_EXEC;
      delete process.env.FOREMAN_EXEC;
      printBanner();
      const repo = findRepo();
      ensureForeman(repo);
      for (const line of startLines(repo)) console.log(line);
      const model = orchestratorModel(repo, opts.model?.[0]);
      const openPane = opensStatusPane(repo, Boolean(opts["no-status-pane"]));
      const start = whereToStart(repo, term);
      if ("refused" in start) return console.log(start.refused), 1;
      for (const line of resumeAfterHalt(repo)) console.log(line);
      // A trust prompt would otherwise swallow the user's first message and exit.
      agent().trust?.(repo.root, true);
      recordRepo(repo.root, term.name.toLowerCase());
      const last = opts.new ? undefined : lastOrchestratorSession(repo);
      const cmd = orchestratorCommand(repo, socketPath(repo, "orchestrator"), model, last);
      const conversation = last ? "carrying on its last conversation" : "in a new conversation";
      if ("here" in start) {
        tryNameTab(term);
        if (openPane) tryOpenPane(repo, term, start.here, start.pane);
        console.log(`Starting the orchestrator here${onModel({ model })}, ${conversation}`);
        if (handoff) return writeFileSync(handoff, handoffCommand(cmd, repo.root)), 0;
        return runHere(cmd, repo.root);
      }
      const session = term.newSession(start.newSession, repo.root, cmd);
      console.log(`Started the orchestrator in ${term.name} session ${start.newSession} (${session})${onModel({ model })}, ${conversation}`);
      if (openPane) tryOpenPane(repo, term, session);
      return 0;
    }
    case "interview": {
      const repo = findRepo();
      ensureForeman(repo);
      const existing = existingAdr(repo);
      const cmd = interviewCommand(interviewLaunch(repo, existing));
      clearProposal(repo);
      agent().trust?.(repo.root, true);
      console.log("Starting the interview here. When it's done, quit the session to see what it proposes before anything is saved.");
      await runHere(cmd, repo.root);
      console.log(settle(repo, takeProposal(repo), confirmWith, () => existing));
      return 0;
    }
    // The review tool opens a tab that runs this, so it stays off the help page.
    case "review-run": {
      const [id] = positional;
      if (!id) throw usageError("review-run");
      console.log(await runReview(findRepo(), id));
      return 0;
    }
    case "summary": {
      if (!process.stdout.isTTY) return console.log(summaryText(findRepo())), 0;
      const md = readFileSync(writeSummary(findRepo()), "utf8");
      await page(process.env.NO_COLOR ? md : forTerminal(md));
      return 0;
    }
    case "timeline":
      console.log(timelineText(findRepo(), positional[0]));
      return 0;
    case "cost":
      console.log(costText(findRepo()));
      return 0;
    case "budget": {
      const repo = findRepo();
      if (!positional.length && !opts.plan) return console.log(budgetOverview(repo, styleFor())), 0;
      if (positional.length === 1 && positional[0] === "reset" && !opts.plan) return resetBudget(repo).forEach((line) => console.log(line)), 0;
      const amount = Number(opts.plan?.[0] ?? positional.at(-1));
      if (!Number.isFinite(amount) || amount <= 0) throw usageError("budget");
      console.log(budgetLine(setBudget(repo, { usd: amount, task: positional.length === 2 ? positional[0] : undefined, plan: !!opts.plan })));
      return 0;
    }
    case "workers":
      for (const line of workers(findRepo(), positional)) console.log(line);
      return 0;
    case "restart": {
      const repo = findRepo();
      const [id] = positional;
      if (!id) throw usageError("restart");
      const session = requireSession(term, "restart");
      console.log(restartedLine(restartWorker(repo, findTask(repo, id), term, session, { model: opts.model?.[0] })));
      return 0;
    }
    case "resume": {
      const repo = findRepo();
      const [id] = positional;
      if (!id) throw usageError("resume");
      const session = requireSession(term, "resume");
      console.log(resumedLine(resume(repo, id, term, session, { model: opts.model?.[0] })));
      return 0;
    }
    case "status": {
      const repo = findRepo();
      if (opts.json) return console.log(JSON.stringify(loadTasks(repo), null, 2)), 0;
      console.log(statusText(repo, styleFor()));
      return 0;
    }
    case "list":
      for (const line of listLines(knownRepos().map((r) => repoRun(r, termFor(r, term))))) console.log(line);
      return 0;
    case "down":
    case "halt": {
      const [arg] = positional;
      const repos = knownRepos();
      const choice = arg ? pickRepo(repos, arg) : { repo: repos.find((r) => r.root === findRepo().root) };
      if ("refused" in choice) return console.log(choice.refused), 1;
      const known = choice.repo;
      const repo = known ? findRepo(known.root) : findRepo();
      const repoTerm = (known && termFor(known, term)) ?? term;
      if (cmd === "down") for (const line of downLines(repo, downRepo(repo, repoTerm))) console.log(line);
      else if (opts.off) console.log(haltOff(repo));
      else for (const line of haltLines(repo, halt(repo, repoTerm))) console.log(line);
      return 0;
    }
    case "pane": {
      const repo = findRepo();
      if (opts.live) return livePane(repo, term);
      if (opts.once) return console.log(renderPane(gatherPane(repo, Date.now(), spendByTask(repo)), Math.max(30, (process.stdout.columns ?? 72) - 1), !!process.stdout.isTTY && !process.env.NO_COLOR).join("\n")), 0;
      const opened = openPane(repo, term, requireSession(term, "pane"), term.currentPane?.());
      console.log(opened ? "opened the status pane" : "the status pane is already open");
      return 0;
    }
    case "note": {
      const repo = findRepo();
      const by = process.env.FOREMAN_TASK ?? "orchestrator";
      if (!opts.remove && !positional.length) throw usageError("note");
      console.log(changeNotes(repo, opts.remove ? { remove: Number(opts.remove[0]) } : { add: positional.join(" ") }, by, term));
      return 0;
    }
    case "notes": {
      const notes = loadNotes(findRepo());
      console.log(notes.length ? listNotes(notes).join("\n") : 'no notes yet. Add one with foreman note "<fact>"');
      return 0;
    }
    case "remove": {
      const result = removeForeman(findRepo(), !!opts.discard, term);
      console.log(result.message);
      return result.removed ? 0 : 1;
    }
    case "hook":
      return hook(positional[0]);
    default:
      if (goneText(cmd)) return console.error(goneText(cmd)), 2;
      console.error(`foreman: there's no command "${cmd}". Run foreman help to see every command.`);
      return 2;
  }
}

// Each repo's tabs live in the terminal it ran in, which may not be the one foreman list runs from.
function termFor(known: KnownRepo, current: Terminal): Terminal | undefined {
  if (!known.terminal || known.terminal === current.name.toLowerCase()) return current;
  try {
    return terminal(known.terminal);
  } catch {
    return undefined;
  }
}

function tryOpenPane(repo: Repo, term: Terminal, session: string, anchor?: string): void {
  try {
    openPane(repo, term, session, anchor);
  } catch (err) {
    console.log(`Couldn't open the status pane: ${err instanceof Error ? err.message : err}. Run foreman pane to try again`);
  }
}

// Only bun src/cli.ts up runs the coding agent itself, without bin/foreman. Ctrl-C belongs to the agent, so Foreman mustn't exit and leave it orphaned.
async function runHere(cmd: string[], cwd: string): Promise<number> {
  const ignore = () => {};
  process.on("SIGINT", ignore);
  try {
    return await Bun.spawn(cmd, { cwd, stdio: ["inherit", "inherit", "inherit"] }).exited;
  } finally {
    process.off("SIGINT", ignore);
  }
}

function confirmWith(shown: string[]): boolean {
  console.log(["", ...shown, ""].join("\n"));
  return confirm("Write these to .foreman/config.json?");
}

// The coding agent runs this for each event its hooks report, with the event on stdin and Foreman's reply read from stdout.
async function hook(name: string | undefined): Promise<number> {
  const role = process.env.FOREMAN_ROLE;
  if (role !== "worker" && role !== "orchestrator" && role !== "reviewer" && role !== "interview") return 0;
  const coder = agent();
  const event = coder.readEvent(name ?? "", await Bun.stdin.text());
  if (!event) return 0;
  let repo: Repo;
  try {
    repo = findRepo(event.cwd);
  } catch {
    return 0;
  }
  // The interview has no edit or shell tool, but if one ever reaches it, the settings it proposes must still go through the user.
  const reply = role === "interview"
    ? event.kind === "before-call" ? { refuse: mergeOrPush(event.call) ?? configEdit(event.call, realpathSync(event.cwd), repo) } : undefined
    : handleEvent(repo, event, { role, task: process.env.FOREMAN_TASK }, () => terminal());
  const out = reply && coder.writeReply(event, reply);
  if (out) console.log(out);
  return 0;
}

try {
  process.exitCode = await main(Bun.argv.slice(2));
} catch (err) {
  console.error(err instanceof UsageError ? err.message : `foreman: ${err instanceof Error ? err.message : err}`);
  process.exitCode = 1;
}
