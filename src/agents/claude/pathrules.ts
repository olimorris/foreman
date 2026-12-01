import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { OwnedPath, PathCheck, PathFinding } from "../../agent.ts";

type Mode = "ask" | "deny";
type Rule = { mode: Mode; tool: string; pattern?: string; text: string; settings: string; anchor: string };

// An Edit rule covers every tool that edits files, and a Read deny rule refuses edits to the same path too.
const EDIT_TOOLS = ["Edit", "Write", "MultiEdit", "NotebookEdit"];
const RULE = /^(\w+)(?:\(([\s\S]*)\))?$/;
const NEW_FILE = "(a new file)";

function readList(file: string, mode: Mode): string[] {
  if (!existsSync(file)) return [];
  try {
    const list = JSON.parse(readFileSync(file, "utf8"))?.permissions?.[mode];
    return Array.isArray(list) ? list.filter((r): r is string => typeof r === "string") : [];
  } catch {
    return [];
  }
}

// A worker loads the user's settings and the repo's two project files. The local file is gitignored, so it only exists in the main checkout, and Claude Code reads it from there for a worktree.
function sources({ root, worktree, home }: PathCheck): { file: string; shown: string; anchor: string }[] {
  const userDir = process.env.CLAUDE_CONFIG_DIR ?? join(home, ".claude");
  return [
    { file: join(userDir, "settings.json"), shown: "~/.claude/settings.json", anchor: userDir },
    { file: join(root, ".claude", "settings.json"), shown: ".claude/settings.json", anchor: worktree },
    { file: join(root, ".claude", "settings.local.json"), shown: ".claude/settings.local.json", anchor: worktree },
  ];
}

export function readRules(check: PathCheck): Rule[] {
  return sources(check).flatMap((s) =>
    (["deny", "ask"] as const).flatMap((mode) =>
      readList(s.file, mode).flatMap((text): Rule[] => {
        const m = RULE.exec(text.trim());
        if (!m) return [];
        const tool = m[1]!;
        const pattern = m[2];
        // Only Edit and Read take a path. A path on Write or another edit tool is accepted but never matched, so those count by their bare name alone.
        const usable = tool === "Read" ? mode === "deny" && pattern !== undefined : EDIT_TOOLS.includes(tool) && (tool === "Edit" || pattern === undefined || pattern === "*");
        if (!usable) return [];
        return [{ mode, tool, ...(pattern === undefined ? {} : { pattern }), text: text.trim(), settings: s.shown, anchor: s.anchor }];
      }),
    ),
  );
}

const escape = (s: string) => s.replace(/[.+^${}()|[\]\\]/g, "\\$&");

// One gitignore glob over a path relative to its anchor. `**` crosses folders, `*` and `?` stay inside one segment.
function globSource(glob: string): string {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*" && glob[i + 1] === "*") {
      const slashAfter = glob[i + 2] === "/";
      const atStart = i === 0 || glob[i - 1] === "/";
      if (atStart && slashAfter) (out += "(?:.*/)?"), (i += 2);
      else (out += ".*"), i++;
    } else if (c === "*") out += "[^/]*";
    else if (c === "?") out += "[^/]";
    else out += escape(c);
  }
  return out;
}

type Where = { base: string; anchored: boolean; glob: string };

// `//abs` is from the filesystem root, `~/x` from home, `/x` from the settings source's anchor, and anything else from the worker's folder.
function whereOf(pattern: string, rule: Pick<Rule, "anchor">, check: PathCheck): Where {
  if (pattern.startsWith("//")) return { base: "/", anchored: true, glob: pattern.slice(2) };
  if (pattern.startsWith("~/")) return { base: check.home, anchored: true, glob: pattern.slice(2) };
  if (pattern.startsWith("/")) return { base: rule.anchor, anchored: true, glob: pattern.slice(1) };
  const bare = pattern.startsWith("./") ? pattern.slice(2) : pattern;
  const body = bare.replace(/\/+$/, "");
  const inner = body.includes("/");
  // Claude Code reads a deny or ask `name/**` as a folder called name at any depth.
  const anywhere = /^[^/]+\/\*\*$/.test(body);
  return { base: check.worktree, anchored: inner && !anywhere, glob: bare };
}

// A match on a folder covers everything in it, as in a gitignore.
function matches(pattern: string, rule: Pick<Rule, "anchor">, check: PathCheck, absolute: string): boolean {
  const { base, anchored, glob } = whereOf(pattern, rule, check);
  const prefix = base === "/" ? "/" : `${base.replace(/\/+$/, "")}/`;
  if (!absolute.startsWith(prefix)) return false;
  const rel = absolute.slice(prefix.length);
  const body = glob.replace(/\/+$/, "");
  const source = (anchored ? "" : "(?:.*/)?") + globSource(body);
  return new RegExp(`^${source}(?:/.*)?$`).test(rel);
}

const covers = (r: Rule, check: PathCheck, absolute: string) => r.pattern === undefined || r.pattern === "*" || r.pattern === "**" || matches(r.pattern, r, check, absolute);

// A `!` rule carves paths out of the relative rules before it in the same list, and can't reach one anchored with `/`, `~/` or `//`.
function firstMatch(rules: Rule[], check: PathCheck, absolute: string): Rule | undefined {
  let found: Rule | undefined;
  for (const r of rules) {
    if (r.pattern?.startsWith("!")) {
      if (found && matches(r.pattern.slice(1), { anchor: check.worktree }, check, absolute) && !/^(\/|~\/)/.test(found.pattern ?? "/")) found = undefined;
    } else if (!found && covers(r, check, absolute)) found = r;
  }
  return found;
}

const hasGlob = (p: string) => /[*?[{]/.test(p);

// The files an owned path stands for: itself, what it matches among the repo's files, and a made-up file in its folder so a rule over a whole folder counts before any file exists.
export function filesOf(owned: OwnedPath): string[] {
  const path = owned.path.replace(/^\.\//, "");
  const folder = path.endsWith("/");
  const segments = path.replace(/\/+$/, "").split("/");
  const firstGlob = segments.findIndex((s) => hasGlob(s));
  const dir = segments.slice(0, firstGlob < 0 ? segments.length : firstGlob).join("/");
  const made = folder || firstGlob >= 0 ? [dir ? `${dir}/${NEW_FILE}` : NEW_FILE] : [];
  return [...new Set([...(folder || firstGlob >= 0 ? [] : [path]), ...owned.files, ...made])];
}

export function pathFindings(check: PathCheck): PathFinding[] {
  const rules = readRules(check);
  if (!rules.length) return [];
  const bySource = (mode: Mode) => {
    const groups = new Map<string, Rule[]>();
    for (const r of rules.filter((x) => x.mode === mode)) groups.set(r.settings, [...(groups.get(r.settings) ?? []), r]);
    return [...groups.values()];
  };
  const found: PathFinding[] = [];
  for (const owned of check.owned) {
    for (const mode of ["deny", "ask"] as const) {
      const hit = filesOf(owned).flatMap((file) => {
        const absolute = join(check.worktree, file);
        const rule = bySource(mode).map((list) => firstMatch(list, check, absolute)).find((r) => r);
        return rule ? [{ file, rule }] : [];
      })[0];
      // A deny rule beats an ask rule, so a path that is refused is never also reported as asked about.
      if (hit) {
        found.push({ owned: owned.path, ...(hit.file === owned.path || hit.file.endsWith(NEW_FILE) ? {} : { file: hit.file }), outcome: mode, rule: hit.rule.text, settings: hit.rule.settings });
        break;
      }
    }
  }
  return found;
}
