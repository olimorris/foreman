import { existingAdr, parseProposal, proposalLines, saveProposal } from "../interview.ts";
import type { Tool } from "./tool.ts";

export const INTERVIEW_TOOLS: Tool[] = [
  {
    name: "propose_settings",
    description: "End the interview by proposing the autonomy settings, the budget overage, how decisions are recorded, what a breaking change means and the never list. Nothing is written yet: once the user quits this session, foreman interview shows the proposal in words and writes it only if they confirm. Call it again to replace the proposal.",
    inputSchema: {
      type: "object",
      properties: {
        merging: { type: "string", description: "One of none, low, medium or high, for autonomy.merging.maxRisk, the riskiest PR Foreman merges by itself. none: the user merges every PR. low: Foreman merges low-risk PRs and the decisions PR. medium: up to medium risk. high: up to high risk" },
        decisions: { type: "string", description: "One of none, breaking, visible or all, for autonomy.decisions, which calls the orchestrator asks the user about. none: it never asks. breaking: it asks when a call would make a breaking change or touch a protected path. visible: it also asks about reversing an accepted decision and anything a person sees or uses. all: it asks about every call" },
        overage: { type: "string", description: "How far each task and the plan may run past their limits, as a percentage such as \"25%\" or dollars such as \"$5\", or \"none\"" },
        record: { type: "string", description: "Where accepted decisions go: existing (the ADR folder the repo already has), new (a new ADR folder) or ledger (only Foreman's ledger, no ADR files and no decisions PR)" },
        dir: { type: "string", description: "For new: the folder, such as docs/decisions" },
        breaking: { type: "string", description: "What a breaking change means in this repo, in the user's own words, or \"\" to keep Foreman's default: a user's existing setup stops working or needs changing" },
        surface: { type: "array", items: { type: "string" }, description: "The repo's public surface as short names, such as \"CLI commands and flags\", \"config keys\", \"MCP tool names\" or \"HTTP API\". [] for none named" },
        never: { type: "array", items: { type: "string" }, description: "The whole never list after the user's edits, the rules they kept included, each a plain sentence starting with a verb. [] for none" },
      },
      required: ["merging", "decisions", "overage", "record", "breaking", "surface", "never"],
    },
    roles: ["interview"],
    handler: (args, s) => {
      const proposal = parseProposal(args, args.record === "existing" ? existingAdr(s.repo)?.dir : undefined);
      saveProposal(s.repo, proposal);
      return ["Proposed. Read this to the user, then ask them to quit the session (type /exit) to confirm it:", ...proposalLines(s.repo, proposal)].join("\n");
    },
  },
];
