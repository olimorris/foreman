import { isMovedKey, SETTINGS, type Setting } from "./config.ts";
import { parseOverage } from "./cost.ts";

const FILE = ".foreman/config.json";

/** One line for each problem in the text of .foreman/config.json, naming the key path, what's wrong and what's allowed. */
export function configProblems(text: string): string[] {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    const reason = (error as Error).message.replace(/^JSON Parse error:\s*/, "");
    const at = jsonErrorAt(text);
    return [`${FILE} isn't valid JSON${at === undefined ? "" : ` at ${lineAndColumn(text, at)}`}: ${reason}`];
  }
  return checkConfig(value);
}

/** One line for each setting in a parsed .foreman/config.json that Foreman doesn't read or can't use. */
export function checkConfig(value: unknown): string[] {
  if (!isObject(value)) return [`${FILE} is ${shown(value)}, but it must be an object of settings, like { "workers": { "max": 2 } }`];
  return checkGroup(value, SETTINGS, [], isMovedKey, undefined, "", RENAMED);
}

type Path = string[];

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function shown(value: unknown): string {
  const text = JSON.stringify(value) ?? String(value);
  return text.length > 40 ? `${text.slice(0, 37)}...` : text;
}

const quoted = (words: readonly string[]): string => or(words.map((w) => `"${w}"`));
const or = (words: readonly string[]): string => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} or ${words.at(-1)}`);

// Old group names a typo should still lead to, so "chekIns" points at the group that replaced checkIns.
const RENAMED: Record<string, string> = { checkIns: "autonomy" };

function checkGroup(value: Record<string, unknown>, shape: Record<string, Setting>, path: Path, skip: (key: string) => boolean = () => false, tag?: string, where = "", renamed: Record<string, string> = {}): string[] {
  return Object.entries(value).flatMap(([key, child]) => {
    if (key === tag) return [];
    const setting = shape[key];
    if (setting) return checkValue(child, setting, [...path, key]);
    if (skip(key)) return [];
    return [unknownLine([...path, key], Object.keys(shape), where, renamed)];
  });
}

function unknownLine(path: Path, known: string[], where: string, renamed: Record<string, string>): string {
  const key = path.at(-1)!;
  const guess = closest(key, [...known, ...Object.keys(renamed)]);
  const near = guess && (renamed[guess] ?? guess);
  const at = (k: string) => [...path.slice(0, -1), k].join(".");
  const hint = near ? `Did you mean ${at(near)}?` : `Foreman reads ${or(known.map(at))}`;
  return `${path.join(".")} isn't a setting Foreman reads${where}. ${hint}`;
}

function checkValue(value: unknown, setting: Setting, path: Path): string[] {
  const name = path.join(".");
  const must = (allowed: string) => [`${name} is ${shown(value)}, but it must be ${allowed}`];
  if (typeof setting === "object") {
    if ("oneOf" in setting) return setting.oneOf.includes(value as string) ? [] : must(quoted(setting.oneOf));
    if (!isObject(value)) return must("an object of settings");
    if ("group" in setting) return checkGroup(value, setting.group, path);
    if ("each" in setting) return Object.entries(value).flatMap(([key, child]) => checkValue(child, setting.each, [...path, key]));
    const kinds = Object.keys(setting.variants);
    const kind = value[setting.tag];
    const tagName = [...path, setting.tag].join(".");
    if (typeof kind !== "string" || !kinds.includes(kind)) {
      const merged = Object.assign({}, ...Object.values(setting.variants)) as Record<string, Setting>;
      const tagLine = `${tagName} is ${kind === undefined ? "missing" : shown(kind)}, but it must be ${quoted(kinds)}`;
      return [tagLine, ...checkGroup(value, merged, path, () => false, setting.tag)];
    }
    return checkGroup(value, setting.variants[kind]!, path, () => false, setting.tag, ` when ${tagName} is "${kind}"`);
  }
  const number = typeof value === "number" && Number.isFinite(value);
  switch (setting) {
    case "text": return typeof value === "string" ? [] : must("a string");
    case "texts": return Array.isArray(value) && value.every((v) => typeof v === "string") ? [] : must('a list of strings, like ["first", "second"]');
    case "yesNo": return typeof value === "boolean" ? [] : must("true or false");
    case "aboveZero": return number && value > 0 ? [] : must("a number above 0");
    case "countAboveZero": return number && Number.isInteger(value) && value > 0 ? [] : must("a whole number above 0");
    case "zeroOrMore": return number && value >= 0 ? [] : must("a number, 0 or more");
    case "countZeroOrMore": return number && Number.isInteger(value) && value >= 0 ? [] : must("a whole number, 0 or more");
    case "overage":
      try {
        parseOverage(value);
        return [];
      } catch {
        return must('a percentage like "25%" or dollars like "$5"');
      }
  }
}

// Case-insensitive edit distance, so "autonomi" and "Autonomy" both point at autonomy, but unrelated keys get no guess.
function closest(key: string, known: string[]): string | undefined {
  const scored = known.map((k) => ({ k, d: distance(key.toLowerCase(), k.toLowerCase()) })).sort((a, b) => a.d - b.d);
  const best = scored[0];
  return best && best.d <= 2 && best.d < key.length / 2 ? best.k : undefined;
}

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]!;
}

function lineAndColumn(text: string, offset: number): string {
  const before = text.slice(0, offset).split("\n");
  return `line ${before.length}, column ${before.at(-1)!.length + 1}`;
}

// Bun's JSON.parse errors carry no position, so this walks the text to find where it stops being JSON.
export function jsonErrorAt(text: string): number | undefined {
  let i = 0;
  const fail = (): never => {
    throw i;
  };
  const space = () => {
    while (/\s/.test(text[i] ?? "")) i++;
  };
  const expect = (char: string) => (text[i] === char ? i++ : fail());
  const string = () => {
    expect('"');
    while (text[i] !== '"') {
      if (i >= text.length || text[i] === "\n") fail();
      if (text[i] === "\\") {
        i++;
        if (text[i] === "u") {
          if (!/^[0-9a-fA-F]{4}$/.test(text.slice(i + 1, i + 5))) fail();
          i += 4;
        } else if (!'"\\/bfnrt'.includes(text[i] ?? "x")) fail();
      }
      i++;
    }
    i++;
  };
  const value = (): void => {
    space();
    const c = text[i];
    if (c === "{") {
      i++;
      space();
      if (text[i] === "}") return void i++;
      for (;;) {
        space();
        string();
        space();
        expect(":");
        value();
        space();
        if (text[i] === ",") i++;
        else return void expect("}");
      }
    }
    if (c === "[") {
      i++;
      space();
      if (text[i] === "]") return void i++;
      for (;;) {
        value();
        space();
        if (text[i] === ",") i++;
        else return void expect("]");
      }
    }
    if (c === '"') return string();
    const literal = text.slice(i).match(/^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/);
    if (!literal) fail();
    i += literal![0].length;
  };
  try {
    value();
    space();
    return i < text.length ? i : undefined;
  } catch (at) {
    return typeof at === "number" ? Math.min(at, text.length) : undefined;
  }
}
