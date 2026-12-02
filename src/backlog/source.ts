import { existsSync, readFileSync, realpathSync } from "node:fs";
import { relative, resolve } from "node:path";
import { stripHidden } from "./hidden.ts";

/** A task's source as the plan names it: a file in the repo, then # and the heading its item sits under. */
export function parseSource(ref: string): { file: string; heading: string } | undefined {
  const at = ref.indexOf("#");
  const file = ref.slice(0, at).trim();
  const heading = ref.slice(at + 1).trim().replace(/^#+\s*/, "");
  return at > 0 && file && heading ? { file, heading } : undefined;
}

/** Everything under the heading, exactly as written, up to the next heading of the same or a higher level. */
export function sectionUnder(md: string, heading: string): string | undefined {
  const lines = md.split(/(?<=\n)/);
  let fence: string | undefined;
  let level = 0;
  let from = -1;
  let offset = 0;
  for (const line of lines) {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (mark && fence === undefined) fence = mark;
    else if (mark && fence !== undefined && mark[0] === fence[0] && mark.length >= fence.length) fence = undefined;
    const h = fence === undefined ? /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*\r?\n?$/.exec(line) : null;
    if (h && from < 0 && h[2] === heading) (level = h[1]!.length, from = offset + line.length);
    else if (h && from >= 0 && h[1]!.length <= level) return md.slice(from, offset);
    offset += line.length;
  }
  return from < 0 ? undefined : md.slice(from);
}

/** The original request for one task, with hidden text stripped. Code copies it, so no model retypes the user's words. */
export function readOriginal(root: string, ref: string): string {
  const source = parseSource(ref);
  if (!source) throw new Error(`its Source "${ref}" must be a file in the repo, then # and a heading, like "backlog.md#Add tags"`);
  const path = resolve(root, source.file);
  if (!existsSync(path)) throw new Error(`its Source file ${source.file} doesn't exist`);
  if (relative(realpathSync(root), realpathSync(path)).startsWith("..")) throw new Error(`its Source file ${source.file} is outside the repo`);
  // The whole file is stripped first, so a comment opened above the item can't leave its text inside it.
  const section = sectionUnder(stripHidden(readFileSync(path, "utf8")).text, source.heading);
  if (section === undefined) throw new Error(`its Source file ${source.file} has no heading "${source.heading}"`);
  if (!section.trim()) throw new Error(`its Source heading "${source.heading}" in ${source.file} has no text under it`);
  return section;
}
