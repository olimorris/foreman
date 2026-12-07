// Owned paths are shell-style globs, read the same way by the edit hook and by own:
// * and ? stay inside one name, ** spans folders, [ab] and {a,b} pick, and a trailing slash means everything under the folder.

type Char = { kind: "lit"; c: string } | { kind: "one" } | { kind: "class"; neg: boolean; ranges: [number, number][] };
type Token = Char | { kind: "star" };
type Segment = Token[] | "**";

const ANY: Char = { kind: "one" };

// A plan or a tool call lists paths separated by commas, spaces or both, sometimes in backticks.
export function splitPaths(text: string): string[] {
  return text.split(/[\s,]+/).map((s) => s.replace(/^`|`$/g, "")).filter((s) => s && !/^(none|-)$/i.test(s));
}

export function matches(path: string, glob: string): boolean {
  const file = literal(path);
  return expand(glob).some((g) => meet(file, segments(g)));
}

export function owned(rel: string, globs: string[]): boolean {
  return globs.some((g) => matches(rel, g));
}

// Two owned paths clash when some file could match both, so a glob never claims the rest of its folder.
export function clash(a: string, b: string): boolean {
  const bs = expand(b).map(segments);
  return expand(a).some((x) => bs.some((y) => meet(segments(x), y)));
}

export function shared(a: string[], b: string[]): string[] {
  return a.filter((x) => b.some((y) => clash(x, y)));
}

// A task with no owned paths owns every path.
export function overlaps(a: string[], b: string[]): boolean {
  return !a.length || !b.length || shared(a, b).length > 0;
}

function expand(glob: string): string[] {
  const open = glob.indexOf("{");
  if (open < 0) return [glob];
  let depth = 0;
  const cuts: number[] = [];
  for (let i = open; i < glob.length; i++) {
    const c = glob[i];
    if (c === "\\") i++;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) {
      const parts: string[] = [];
      let from = open + 1;
      for (const cut of [...cuts, i]) parts.push(glob.slice(from, cut)), (from = cut + 1);
      const rest = expand(glob.slice(i + 1));
      return parts.flatMap((p) => expand(glob.slice(0, open) + p).flatMap((head) => rest.map((tail) => head + tail)));
    } else if (c === "," && depth === 1) cuts.push(i);
  }
  return [glob];
}

function segments(glob: string): Segment[] {
  const parts = (glob.endsWith("/") ? `${glob}**` : glob).split("/").filter(Boolean);
  const segs: Segment[] = parts.map((p) => (p === "**" ? "**" : tokens(p)));
  // A trailing ** needs at least one name under it, so src/** doesn't match src itself.
  if (segs.at(-1) === "**") segs.splice(-1, 0, [{ kind: "star" }]);
  return segs;
}

const literal = (path: string): Segment[] => path.split("/").filter(Boolean).map((p) => [...p].map((c) => ({ kind: "lit", c })));

function tokens(seg: string): Token[] {
  const out: Token[] = [];
  for (let i = 0; i < seg.length; i++) {
    const c = seg[i]!;
    if (c === "\\" && i + 1 < seg.length) out.push({ kind: "lit", c: seg[++i]! });
    else if (c === "*") {
      if (out.at(-1)?.kind !== "star") out.push({ kind: "star" });
    } else if (c === "?") out.push({ kind: "one" });
    else if (c === "[") {
      const end = seg.indexOf("]", i + 2);
      if (end < 0) {
        out.push({ kind: "lit", c });
        continue;
      }
      let body = seg.slice(i + 1, end);
      const neg = body[0] === "!" || body[0] === "^";
      if (neg) body = body.slice(1);
      const ranges: [number, number][] = [];
      for (let j = 0; j < body.length; j++) {
        const lo = body.codePointAt(j)!;
        if (body[j + 1] === "-" && j + 2 < body.length) ranges.push([lo, body.codePointAt(j + 2)!]), (j += 2);
        else ranges.push([lo, lo]);
      }
      out.push({ kind: "class", neg, ranges });
      i = end;
    } else out.push({ kind: "lit", c });
  }
  return out;
}

const inClass = (code: number, k: { neg: boolean; ranges: [number, number][] }) => k.ranges.some(([lo, hi]) => lo <= code && code <= hi) !== k.neg;

// Whether one character could match both.
function chars(a: Char, b: Char): boolean {
  if (a.kind === "one" || b.kind === "one") return true;
  if (a.kind === "lit") return b.kind === "lit" ? a.c === b.c : inClass(a.c.codePointAt(0)!, b);
  if (b.kind === "lit") return inClass(b.c.codePointAt(0)!, a);
  if (a.neg && b.neg) return true;
  const [pos, other] = a.neg ? [b, a] : [a, b];
  return pos.ranges.some(([lo, hi]) => {
    for (let code = lo; code <= hi; code++) if (inClass(code, other)) return true;
    return false;
  });
}

// Walks both patterns at once, a star staying put while it eats, and succeeds when both can end together.
function walk<T>(a: T[], b: T[], loops: (x: T) => boolean, step: (x: T, y: T) => boolean): boolean {
  const seen = new Set<number>();
  const todo: [number, number][] = [[0, 0]];
  while (todo.length) {
    const [i, j] = todo.pop()!;
    const key = i * (b.length + 1) + j;
    if (seen.has(key)) continue;
    seen.add(key);
    if (i === a.length && j === b.length) return true;
    const x = a[i];
    const y = b[j];
    if (x !== undefined && loops(x)) todo.push([i + 1, j]);
    if (y !== undefined && loops(y)) todo.push([i, j + 1]);
    if (x !== undefined && y !== undefined && step(x, y)) todo.push([loops(x) ? i : i + 1, loops(y) ? j : j + 1]);
  }
  return false;
}

const isStar = (t: Token) => t.kind === "star";
const names = (a: Token[], b: Token[]) => walk(a, b, isStar, (x, y) => chars(isStar(x) ? ANY : (x as Char), isStar(y) ? ANY : (y as Char)));
const meet = (a: Segment[], b: Segment[]) => walk(a, b, (s) => s === "**", (x, y) => x === "**" || y === "**" || names(x, y));
