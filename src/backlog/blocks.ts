type Container = { quote: true } | { quote: false; width: number; empty: boolean };

/** The blockquotes and list items a line of Markdown sits in, and whether the line before left a paragraph open. */
export type Blocks = { stack: Container[]; paragraph: boolean };

/** A block whose text isn't read as Markdown, and where it ends. */
export type Literal = { kind: "fence" | "html"; end: number };

// These are CommonMark's rules, because a fence a reader sees as code must be kept and one they don't must not.
const FENCE = /^ {0,3}(`{3,}(?!.*`)|~{3,})/;
const HEADING = /^ {0,3}#{1,6}(?: |$)/;
const RULE = /^ {0,3}([-*_])(?: *\1){2,} *$/;
const UNDERLINE = /^ {0,3}(?:=+|-+) *$/;
const QUOTE = /^ {0,3}> ?/;
const MARKER = /^( {0,3})([-*+]|(\d{1,9})[.)])(?:( +)(.*))?$/;
const BLOCK_NAMES = "address article aside base basefont blockquote body caption center col colgroup dd details dialog dir div dl dt fieldset figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6 head header hr html iframe legend li link main menu menuitem nav noframes ol optgroup option p param search section summary table tbody td tfoot th thead title tr track ul".replaceAll(" ", "|");

// Each way an HTML block starts, and the text on its last line. Without one it runs to a blank line.
const HTML: { start: RegExp; last?: RegExp }[] = [
  { start: /^ {0,3}<(?:pre|script|style|textarea)(?:[ >]|$)/i, last: /<\/(?:pre|script|style|textarea)>/i },
  { start: /^ {0,3}<!--/, last: /-->/ },
  { start: /^ {0,3}<\?/, last: /\?>/ },
  { start: /^ {0,3}<![a-z]/i, last: />/ },
  { start: /^ {0,3}<!\[CDATA\[/, last: /\]\]>/ },
  { start: new RegExp(`^ {0,3}</?(?:${BLOCK_NAMES})(?: |/?>|$)`, "i") },
];
const LONE_TAG = /^ {0,3}<(?:\/[a-z][a-z0-9-]* *|[a-z][a-z0-9-]*(?: +[a-z_:][\w.:-]*(?: *= *(?:"[^"]*"|'[^']*'|[^ "'=<>`]+))?)* *\/?)> *$/i;

const isBlank = (s: string) => /^ *$/.test(s);
const indentOf = (s: string) => /^ */.exec(s)![0].length;

/** Reads the line starting at `i`, moves `blocks` on to it, and returns the fence or HTML block it starts. */
export function readLine(blocks: Blocks, src: string, i: number): Literal | undefined {
  const inParagraph = blocks.paragraph;
  const rest = enterLine(blocks, lineAt(src, i));
  const fence = FENCE.exec(rest)?.[1];
  if (fence) {
    const end = fenceEnd(src, i, blocks.stack, fence);
    // A fence that never closes is left open to removal, or one stray fence would keep every hidden comment after it.
    return end === undefined ? undefined : { kind: "fence", end };
  }
  const html = HTML.find((h) => h.start.test(rest));
  if (html) return { kind: "html", end: htmlEnd(src, i, rest, blocks.stack, html.last) };
  if (!inParagraph && LONE_TAG.test(rest)) {
    blocks.paragraph = false;
    return { kind: "html", end: htmlEnd(src, i, rest, blocks.stack) };
  }
  return undefined;
}

function enterLine(blocks: Blocks, line: string): string {
  let rest = line;
  let depth = 0;
  for (; depth < blocks.stack.length; depth++) {
    const inner = enter(blocks.stack[depth]!, rest);
    if (inner === undefined) break;
    rest = inner;
  }
  const matched = depth === blocks.stack.length;
  if (isBlank(rest)) {
    blocks.stack.length = depth;
    blocks.paragraph = false;
    return rest;
  }
  for (const c of blocks.stack.slice(0, depth)) if (!c.quote) c.empty = false;
  const continues = blocks.paragraph && matched;
  const underline = continues && UNDERLINE.test(rest);
  const opened = underline ? { containers: [], rest } : openContainers(rest, continues);
  rest = opened.rest;
  const deep = indentOf(rest) > 3;
  const plain = deep || !(FENCE.test(rest) || HEADING.test(rest) || RULE.test(rest) || HTML.some((h) => h.start.test(rest)));
  // Plain text after a paragraph carries it on, even without the > or indent the paragraph's container needs.
  if (!matched && blocks.paragraph && !opened.containers.length && plain) return rest;
  blocks.stack = [...blocks.stack.slice(0, depth), ...opened.containers];
  const carriesOn = continues && !opened.containers.length;
  blocks.paragraph = !isBlank(rest) && plain && !underline && (!deep || carriesOn);
  return rest;
}

function openContainers(line: string, continues: boolean): { containers: Container[]; rest: string } {
  const containers: Container[] = [];
  let rest = line;
  while (!isBlank(rest)) {
    const quote = QUOTE.exec(rest);
    if (quote) {
      containers.push({ quote: true });
      rest = rest.slice(quote[0].length);
      continue;
    }
    const m = RULE.test(rest) ? null : MARKER.exec(rest);
    if (!m) break;
    const empty = isBlank(m[5] ?? "");
    // In the middle of a paragraph, an empty item or a list that doesn't start at 1 is just more of its text.
    if (continues && !containers.length && (empty || (m[3] !== undefined && Number(m[3]) !== 1))) break;
    const spaces = m[4]?.length ?? 0;
    const width = m[1]!.length + m[2]!.length + (empty || spaces > 4 ? 1 : spaces);
    containers.push({ quote: false, width, empty });
    rest = empty ? "" : rest.slice(width);
  }
  return { containers, rest };
}

function enter(c: Container, line: string): string | undefined {
  if (c.quote) {
    const m = QUOTE.exec(line);
    return m ? line.slice(m[0].length) : undefined;
  }
  if (isBlank(line)) return c.empty ? undefined : "";
  return indentOf(line) >= c.width ? line.slice(c.width) : undefined;
}

function within(stack: Container[], line: string): string | undefined {
  let rest: string | undefined = line;
  for (const c of stack) {
    rest = enter(c, rest);
    if (rest === undefined) return undefined;
  }
  return rest;
}

function fenceEnd(src: string, i: number, stack: Container[], mark: string): number | undefined {
  const close = new RegExp(`^ {0,3}${mark[0]}{${mark.length},} *$`);
  for (let at = nextLine(src, i); at < src.length; at = nextLine(src, at)) {
    const rest = within(stack, lineAt(src, at));
    // The container ended, and the fence with it.
    if (rest === undefined) return at;
    if (close.test(rest)) return lineEnd(src, at);
  }
  return undefined;
}

function htmlEnd(src: string, i: number, first: string, stack: Container[], last?: RegExp): number {
  let rest: string | undefined = first;
  for (let at = i; at < src.length; at = nextLine(src, at)) {
    if (at > i) rest = within(stack, lineAt(src, at));
    if (rest === undefined || (!last && isBlank(rest))) return at;
    if (last?.test(rest)) return lineEnd(src, at);
  }
  return src.length;
}

export function lineEnd(src: string, i: number): number {
  const end = src.indexOf("\n", i);
  return end < 0 ? src.length : end;
}

const nextLine = (src: string, i: number) => lineEnd(src, i) + 1;

// Markdown measures indents with a tab stop every four columns.
function lineAt(src: string, i: number): string {
  let line = "";
  for (const c of src.slice(i, lineEnd(src, i))) line += c === "\t" ? " ".repeat(4 - (line.length % 4)) : c;
  return line;
}
