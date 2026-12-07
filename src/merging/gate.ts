import type { Check } from "../automerge.ts";
import type { BaselineFailures } from "../baseline.ts";
import { andList } from "../text.ts";
import { beyondReasons, beyondText, type BeyondInput, type BeyondReason } from "./beyond.ts";
import { paceReasons, paceText, type PaceInput, type PaceReason } from "./pace.ts";
import { policyReasons, policyText, type PolicyInput, type PolicyReason } from "./policy.ts";

export type Reason =
  | { why: "no-required-checks" }
  | { why: "required-checks-unreadable" }
  | { why: "missing-checks"; checks: string[] }
  | { why: "pending-checks"; checks: string[] }
  | { why: "failed-checks"; checks: string[] }
  | { why: "baseline-unreadable" }
  | { why: "baseline-failures-unlocated" }
  | { why: "changed-files-unreadable" }
  | { why: "baseline-fails"; files: string[] }
  | PolicyReason
  | BeyondReason
  | PaceReason;

export type Gate = { verdict: "allow" } | { verdict: "hold"; reasons: Reason[] };

export type GateInput = {
  // Undefined when GitHub's answer couldn't be read.
  required?: string[];
  checks: Check[];
  // Undefined when there's no baseline of the PR's base to read.
  baseline?: BaselineFailures;
  changed(): string[] | undefined;
  // Missing when the user set no merge limits, and for the decisions PR, which has no task to hold to them.
  policy?: PolicyInput;
  // Missing only for the decisions PR, which has no brief to go beyond.
  beyond?: BeyondInput;
  // Missing for the decisions PR, which only adds records and isn't paced.
  pace?: PaceInput;
  // autonomy.merging.withoutChecks: a base branch with no required checks doesn't hold the PR.
  withoutChecks?: boolean;
};

/** Every PR Foreman merges goes through here, and anything it can't tell holds the PR. */
export function mergeGate(pr: GateInput): Gate {
  const reasons = [...checkReasons(pr), ...baselineReasons(pr), ...(pr.policy ? policyReasons(pr.policy) : []), ...(pr.beyond ? beyondReasons(pr.beyond) : []), ...(pr.pace ? paceReasons(pr.pace) : [])];
  return reasons.length ? { verdict: "hold", reasons } : { verdict: "allow" };
}

function checkReasons({ required, checks, withoutChecks }: GateInput): Reason[] {
  const named = (state: Check["state"]) => [...new Set(checks.filter((c) => c.state === state).map((c) => c.name))];
  const failed = named("fail");
  const pending = named("pending");
  const missing = (required ?? []).filter((name) => !checks.some((c) => c.name === name));
  return [
    ...(!required ? [{ why: "required-checks-unreadable" as const }] : required.length || withoutChecks ? [] : [{ why: "no-required-checks" as const }]),
    ...(missing.length ? [{ why: "missing-checks" as const, checks: missing }] : []),
    ...(pending.length ? [{ why: "pending-checks" as const, checks: pending }] : []),
    ...(failed.length ? [{ why: "failed-checks" as const, checks: failed }] : []),
  ];
}

function baselineReasons({ baseline, changed }: GateInput): Reason[] {
  if (!baseline) return [{ why: "baseline-unreadable" }];
  if (baseline.unlocated) return [{ why: "baseline-failures-unlocated" }];
  if (!baseline.files.length) return [];
  const touched = changed();
  if (!touched) return [{ why: "changed-files-unreadable" }];
  const files = touched.filter((f) => baseline.files.includes(f));
  return files.length ? [{ why: "baseline-fails", files }] : [];
}

const checkList = (names: string[], one: string, many: string) => `${names.length > 1 ? "checks" : "check"} ${andList(names)} ${names.length > 1 ? many : one}`;

export function reasonText(r: Reason): string {
  switch (r.why) {
    case "no-required-checks": return "the base branch has no required checks on GitHub";
    case "required-checks-unreadable": return "couldn't read the base branch's required checks from GitHub";
    case "missing-checks": return `required ${checkList(r.checks, "hasn't run", "haven't run")} on it`;
    case "pending-checks": return checkList(r.checks, "is pending", "are pending");
    case "failed-checks": return checkList(r.checks, "failed", "failed");
    case "baseline-unreadable": return "there's no baseline of its base branch to read, so run baseline";
    case "baseline-failures-unlocated": return "the baseline fails, and Foreman couldn't tell which files the failing tests are in";
    case "changed-files-unreadable": return "the baseline fails, and the PR's changed files couldn't be listed";
    case "baseline-fails": return `the baseline already fails in ${andList(r.files)}, which it changes`;
    case "calls-unreadable":
    case "self-made-calls":
    case "proposed-decisions":
    case "scope-unreadable":
    case "out-of-scope": return beyondText(r);
    case "merges-unreadable":
    case "quota-reached":
    case "cooldown": return paceText(r);
    default: return policyText(r);
  }
}
