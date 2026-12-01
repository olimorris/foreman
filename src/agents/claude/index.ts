import type { Agent, ReviewOutput } from "../../agent.ts";
import type { Config } from "../../config.ts";
import { run } from "../../exec.ts";
import type { Check } from "../../terminal.ts";
import { readEvent, writeReply } from "./events.ts";
import { history, limitHit } from "./history.ts";
import { command, interviewCommand, reviewCommand } from "./launch.ts";
import { send } from "./messages.ts";
import { checkModel, modelName } from "./models.ts";
import { pathFindings } from "./pathrules.ts";
import { permissionWords, reviewerBlocks, settledInTranscript } from "./permissions.ts";
import { pingContext, telegramChecks, telegramPlugins, telegramSetup } from "./telegram.ts";
import { trust } from "./trust.ts";

const MIN_CLAUDE = [2, 1, 331];

export const claude: Agent = {
  name: "Claude Code",
  // The version check finds claude on PATH as well.
  requires: [],
  checks: (config: Config) => [versionCheck(), ...telegramChecks(config, telegramPlugins(), telegramSetup)],
  checkModel,
  modelName,
  defaultModel: "Claude Code's default model",
  command: (launch) => command(launch),
  reviewCommand: (review) => reviewCommand(review),
  interview: (launch) => interviewCommand(launch),
  readReview,
  send,
  history: (cwd, sessions, prices) => history(cwd, sessions, prices),
  settled: settledInTranscript,
  readEvent,
  writeReply,
  permissionWords,
  pathPermissions: pathFindings,
  pingContext: (when) => pingContext(when),
  trust: (dir, trusted) => trust(dir, trusted),
};

export function versionCheck(out = run(["claude", "--version"]).stdout): Check {
  const version = out.match(/(\d+)\.(\d+)\.(\d+)/);
  const parts = version ? version.slice(1).map(Number) : [];
  const ok = parts.length === 3 && compare(parts, MIN_CLAUDE) >= 0;
  if (ok) return { name: "claude version", ok, detail: parts.join(".") };
  return { name: "claude version", ok, detail: `need ${MIN_CLAUDE.join(".")}+ for the messaging socket${version ? `, found ${parts.join(".")}` : ""}`, fix: "claude update" };
}

function compare(a: number[], b: number[]): number {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return 0;
}

// claude -p prints one JSON result. A reply that ran out of turns can still carry its verdict as a JSON block in the text.
export function readReview(stdout: string, stderr: string, at: number): ReviewOutput {
  let out: { structured_output?: unknown; result?: string; is_error?: boolean; total_cost_usd?: number; modelUsage?: Record<string, unknown> } | undefined;
  try {
    out = JSON.parse(stdout);
  } catch {}
  const answers = out ? [out.structured_output, ...[...String(out.result ?? "").matchAll(/```json\s*\n([\s\S]*?)\n```/g)].reverse().map((m) => m[1])].filter((a) => a !== undefined) : [];
  return { answers, limit: reviewerLimit(out, stdout, stderr, at), blocks: reviewerBlocks(stdout), usd: out?.total_cost_usd ?? 0, models: Object.keys(out?.modelUsage ?? {}) };
}

// claude -p doesn't wait for the reset: it exits with the limit message as its result. A finished review can quote the words "usage limit" from the very diff it read.
function reviewerLimit(out: { is_error?: boolean; result?: string } | undefined, stdout: string, stderr: string, at: number) {
  if (out && !out.is_error) return undefined;
  return limitHit(`${out ? String(out.result ?? "") : stdout}\n${stderr}`, at);
}

export default claude;
