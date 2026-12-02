/** Text a reader can't see. `kept` text sits in code, where a reader does see it, so it's only flagged. `open` text never closes, so it runs to the end. */
export type Hidden = { what: string; text: string; kept?: boolean; open?: boolean };

type Span = { end: number; hidden?: Hidden };

const INVISIBLE = "[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\u007F-\\u009F\\u00AD\\u034F\\u061C\\u115F\\u1160\\u17B4\\u17B5\\u180B-\\u180F\\u200B-\\u200F\\u2028-\\u202E\\u2060-\\u206F\\u3164\\uFE00-\\uFE0F\\uFEFF\\uFFA0\\uFFF0-\\uFFFB\\u{1BCA0}-\\u{1BCA3}\\u{1D173}-\\u{1D17A}\\u{E0000}-\\u{E0FFF}]";
// Emoji such as a family or a keycap are built with a joiner or selector that's hidden anywhere else.
const EMOJI = "\\p{Extended_Pictographic}(?:[\\uFE0E\\uFE0F]|\\p{Emoji_Modifier})?(?:\\u200D\\p{Extended_Pictographic}(?:\\uFE0F|\\p{Emoji_Modifier})?)*|[0-9#*]\\uFE0F\\u20E3";
const EMOJI_OR_INVISIBLE = new RegExp(`${EMOJI}|(${INVISIBLE})`, "gu");

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
const NEVER_SHOWN = new Set(["script", "style", "template"]);
const RAW = new Set(["pre", "script", "style", "textarea"]);
// CommonMark's list: a line that starts with one of these is HTML until a blank line, so backticks in it aren't code.
const BLOCKS = new Set("address article aside base basefont blockquote body caption center col colgroup dd details dialog dir div dl dt fieldset figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6 head header hr html iframe legend li link main menu menuitem nav noframes ol optgroup option p param search section summary table tbody td tfoot th thead title tr track ul".split(" "));

const TAG = /<([a-z][a-z0-9:-]*)((?:"[^"]*"|'[^']*'|[^'"<>])*)>/iy;
const LOOSE_TAG = /<([a-z][a-z0-9:-]*)([^<>]*)>/iy;
const COMMENT_OR_TAG = /<!--[\s\S]*?-->|<(\/?)([a-z][a-z0-9:-]*)(?:"[^"]*"|'[^']*'|[^'"<>])*>/gi;
const HTML_LINE = /[ \t]*(?:>[ \t]?|(?:[-*+]|\d{1,9}[.)])[ \t]+)*<(?:\/?([a-z][a-z0-9-]*)(?=[\s\/>])([^\n]*)|[!?])/iy;
const FENCE = /( {0,3})(`{3,}(?=[^`\n]*$)|~{3,})[^\n]*\n/my;
const REFERENCE = /[ \t]{0,3}\[((?:\\.|[^\]\\\n])+)\]:[ \t]*\n?[ \t]*(\S+)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?[ \t]*(?=\n|$)/y;
const BLANK_LINE = /\n[ \t]*(?:\n|$)/g;

const HIDING_STYLE = [
  /(?:^|;)display:none/,
  /(?:^|;)visibility:(?:hidden|collapse)/,
  /(?:^|;)(?:opacity|font-size|height|width|max-height|max-width):(?:0*\.)?0+(?:px|pt|r?em|%)?(?:!|;|$)/,
  /(?:^|;)font-size:(?:0*\.\d+|1)(?:px|pt)/,
  /(?:^|;)color:transparent/,
  /(?:^|;)(?:left|right|top|bottom|text-indent|margin-left|margin-top):-\d{3,}/,
  /(?:^|;)clip:rect\(0/,
  /(?:^|;)clip-path:inset\((?:50|100)%/,
];

/** Takes out what a reader of the rendered text can't see: comments, hidden elements, and zero-width, bidi and other invisible characters. Code is shown as written, so a comment in it stays and is flagged. */
export function stripHidden(input: string): { text: string; hidden: Hidden[] } {
  const visible = withoutInvisible(input.replace(/\r\n?/g, "\n"));
  const hidden = visible.hidden;
  // Taking a comment out of the middle of something can leave another comment behind, so it looks again until nothing goes.
  for (let text = visible.text; ; ) {
    const pass = scan(text);
    const removed = pass.hidden.filter((h) => !h.kept);
    hidden.push(...removed);
    if (!removed.length) return { text, hidden: [...hidden, ...pass.hidden] };
    text = pass.text;
  }
}

/** One line per piece of hidden text, for the user. The text is quoted short and on one line. */
export function hiddenLines(hidden: Hidden[]): string[] {
  return hidden.map((h) => {
    const flat = h.text.replace(/\s+/g, " ").trim();
    const quote = flat.length > 120 ? `${flat.slice(0, 120)}...` : flat;
    return `${h.kept ? "kept" : "removed"} ${h.what}${h.kept ? " in code, where it can be seen" : ""}${h.open ? " that never closes, and everything after it" : ""}: ${quote}`;
  });
}

function withoutInvisible(input: string): { text: string; hidden: Hidden[] } {
  const counts = new Map<string, number>();
  const text = input.replace(EMOJI_OR_INVISIBLE, (match: string, invisible?: string) => {
    if (!invisible) return match;
    const code = `U+${invisible.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`;
    counts.set(code, (counts.get(code) ?? 0) + 1);
    return "";
  });
  if (!counts.size) return { text, hidden: [] };
  return { text, hidden: [{ what: "zero-width, bidi or other invisible characters", text: [...counts].map(([code, n]) => (n > 1 ? `${code} x${n}` : code)).join(", ") }] };
}

// One pass from left to right, because whether a comment is inside code or code is inside a comment depends on which starts first.
function scan(src: string, code = false): { text: string; hidden: Hidden[] } {
  const hidden: Hidden[] = [];
  let text = "";
  let i = 0;
  let htmlEnd = 0;
  const take = (end: number, h?: Hidden) => {
    if (h) hidden.push(h);
    else text += src.slice(i, end);
    i = end;
  };
  const takeCode = (end: number) => {
    hidden.push(...scan(src.slice(i, end), true).hidden.map((h) => ({ what: h.what, text: h.text, kept: true })));
    take(end);
  };
  while (i < src.length) {
    const lineStart = i === 0 || src[i - 1] === "\n";
    if (lineStart && !code && i >= htmlEnd) htmlEnd = htmlBlockEnd(src, i);
    const inHtml = code || i < htmlEnd;
    if (lineStart && !inHtml) {
      const fence = fenceEnd(src, i);
      if (fence) {
        takeCode(fence);
        continue;
      }
    }
    if (lineStart && !code) {
      const ref = at(REFERENCE, src, i);
      if (ref && (/^<?#?>?$/.test(ref[2]!) || /^(?:\/\/|comment)$/i.test(ref[1]!.trim()))) {
        take(i + ref[0].length, { what: "a Markdown comment", text: ref[0] });
        continue;
      }
    }
    const c = src[i];
    if (!inHtml && c === "\\" && /[\\`]/.test(src[i + 1] ?? "")) take(i + 2);
    else if (!inHtml && c === "`") {
      const end = codeSpanEnd(src, i);
      if (end) takeCode(end);
      else take(i + /^`+/.exec(src.slice(i))![0].length);
    } else if (c === "<") {
      const span = markupAt(src, i);
      take(span.end, span.hidden);
    } else take(i + 1);
  }
  return { text, hidden };
}

function at(re: RegExp, src: string, i: number): RegExpExecArray | null {
  re.lastIndex = i;
  return re.exec(src);
}

function indexAfter(src: string, needle: string, from: number): number | undefined {
  const found = src.indexOf(needle, from);
  return found < 0 ? undefined : found + needle.length;
}

// Where the HTML block starting on this line ends, or 0 when the line starts none.
function htmlBlockEnd(src: string, i: number): number {
  const m = at(HTML_LINE, src, i);
  if (!m) return 0;
  const name = m[1]?.toLowerCase();
  // A comment block ends with the line its comment closes on.
  if (!name) return lineEnd(src, markupAt(src, i + m[0].lastIndexOf("<")).end);
  if (RAW.has(name)) {
    const close = new RegExp(`</${name}[\\s>]`, "gi");
    return lineEnd(src, at(close, src, i) ? close.lastIndex : src.length);
  }
  if (!BLOCKS.has(name) && !/>[ \t]*$/.test(m[2] ?? "")) return 0;
  return at(BLANK_LINE, src, i)?.index ?? src.length;
}

function lineEnd(src: string, i: number): number {
  const end = src.indexOf("\n", i);
  return end < 0 ? src.length : end;
}

function fenceEnd(src: string, i: number): number | undefined {
  const open = at(FENCE, src, i);
  if (!open) return undefined;
  const mark = open[2]!;
  const from = i + open[0].length;
  const close = new RegExp(`^ {0,3}${mark[0]}{${mark.length},}[ \\t]*$`, "gm");
  const found = at(close, src, from);
  // A fence that never closes is left open to removal, or one stray fence would keep every hidden comment after it.
  if (!found) return undefined;
  // In a list, a line with less indent than its fence ends the fence, so what follows is hidden again.
  const inside = src.slice(from, found.index).split("\n").filter((l) => l.trim());
  return inside.every((l) => l.startsWith(open[1]!)) ? close.lastIndex : undefined;
}

// Only on one line: a comment on a line of its own ends the paragraph, so backticks around it aren't code.
function codeSpanEnd(src: string, i: number): number | undefined {
  const line = src.slice(i, lineEnd(src, i));
  const n = /^`+/.exec(line)![0].length;
  for (const run of line.slice(n).matchAll(/`+/g)) if (run[0].length === n) return i + n + run.index + n;
  return undefined;
}

function markupAt(src: string, i: number): Span {
  if (src.startsWith("<!--", i)) return comment(src, i);
  if (src.startsWith("<![CDATA[", i)) return until(src, i, "]]>");
  if (src.startsWith("<?", i)) return until(src, i, "?>");
  if (/^<![a-z]/i.test(src.slice(i, i + 3))) return until(src, i, ">");
  const tag = at(TAG, src, i) ?? at(LOOSE_TAG, src, i);
  if (!tag) return { end: i + 1 };
  const name = tag[1]!.toLowerCase();
  const end = i + tag[0].length;
  if (!isHidden(name, tag[2]!)) return { end };
  const what = `a hidden <${name}> element`;
  if (VOID.has(name)) return { end, hidden: { what, text: tag[0] } };
  const close = elementEnd(src, end, name);
  return { end: close ?? src.length, hidden: { what, text: src.slice(i, close), ...(close ? {} : { open: true }) } };
}

function until(src: string, i: number, close: string): Span {
  const end = indexAfter(src, close, i + 2);
  return { end: end ?? src.length, hidden: { what: "markup that isn't shown", text: src.slice(i, end), ...(end ? {} : { open: true }) } };
}

function comment(src: string, i: number): Span {
  const empty = /^<!---?>/.exec(src.slice(i, i + 6));
  if (empty) return { end: i + empty[0].length, hidden: { what: "a comment", text: empty[0] } };
  // A nested comment goes whole, but when the nesting never balances the comment ends where a browser ends it.
  const end = balancedComment(src, i) ?? indexAfter(src, "-->", i + 4);
  const text = src.slice(i + 4, end).replace(/--!?>$/, "").trim();
  return { end: end ?? src.length, hidden: { what: "a comment", text, ...(end ? {} : { open: true }) } };
}

function balancedComment(src: string, i: number): number | undefined {
  let depth = 0;
  for (const m of src.slice(i).matchAll(/<!--|--!?>/g)) {
    depth += m[0] === "<!--" ? 1 : -1;
    if (!depth) return i + m.index + m[0].length;
  }
  return undefined;
}

function elementEnd(src: string, from: number, name: string): number | undefined {
  if (name === "script" || name === "style") {
    const close = new RegExp(`</${name}[^>]*>`, "gi");
    return at(close, src, from) ? close.lastIndex : undefined;
  }
  let depth = 1;
  const re = new RegExp(COMMENT_OR_TAG);
  re.lastIndex = from;
  for (let m = re.exec(src); m; m = re.exec(src)) {
    if (m[2]?.toLowerCase() !== name) continue;
    depth += m[1] ? -1 : 1;
    if (!depth) return re.lastIndex;
  }
  return undefined;
}

function isHidden(name: string, rest: string): boolean {
  if (NEVER_SHOWN.has(name)) return true;
  const attrs = new Map<string, string>();
  for (const [, key, value = ""] of rest.matchAll(/([^\s"'=<>\/]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+))?/g)) {
    attrs.set(key!.toLowerCase(), decode(value.replace(/^(["'])(.*)\1$/s, "$2")).toLowerCase());
  }
  if (attrs.has("hidden") || (name === "input" && attrs.get("type") === "hidden")) return true;
  if (name === "img" && ["width", "height"].some((k) => /^0+(?:px|%)?$/.test(attrs.get(k) ?? ""))) return true;
  const style = (attrs.get("style") ?? "").replace(/\/\*.*?\*\//gs, "").replace(/\s+/g, "");
  return HIDING_STYLE.some((re) => re.test(style));
}

const decode = (value: string) =>
  value.replace(/&#(?:x([0-9a-f]+)|(\d+));?/gi, (whole, hex?: string, dec?: string) => {
    const point = hex ? parseInt(hex, 16) : Number(dec);
    return point <= 0x10ffff ? String.fromCodePoint(point) : whole;
  }).replace(/&colon;/gi, ":");
