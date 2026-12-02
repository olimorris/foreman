import { agent } from "./agents/index.ts";
import { protectedGlobs, type Config } from "./config.ts";

export const CONVENTIONAL = /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([\w./-]+\))?!?: \S/;

export const plainTitle = (title: string) => title.replace(/^\w+(\([\w./-]+\))?!?:\s*/, "").trim();

export function checkBrief(text: string): void {
  for (const heading of ["## Intent", "## Spec"]) {
    if (!text.split("\n").some((l) => l.trim() === heading)) throw new Error(`brief is missing a "${heading}" section`);
  }
}

// A bad name would otherwise only fail once a session starts with it, and one saved on a task would break every resume after that.
export const checkModel = (model: string): void => agent().checkModel(model);

// The merge policy compares it word for word, so one spelled as a phrase or a list would never match.
export function checkCategory(category: string): void {
  if (!/^[a-z][a-z0-9-]*$/.test(category)) throw new Error(`a category is one lowercase word, like docs or bug-fix, not "${category}"`);
}

export function protectedLines(config: Config): string[] {
  const protect = protectedGlobs(config);
  if (!protect.length) return [];
  return [`- Protected paths: ${protect.map((g) => `\`${g}\``).join(", ")}. You can edit these, but a PR that touches one never automerges and stays with the user`];
}
