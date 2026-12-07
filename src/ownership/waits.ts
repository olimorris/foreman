import type { Task } from "../state.ts";
import { owned, shared } from "./globs.ts";

// What own refused a task, and which task held it then. Two tasks that each want what the other holds can never finish.
export type Want = { paths: string[]; from: string };

// Give it the unfinished tasks only, since a finished task holds nothing.
export function waitCycles(tasks: Task[]): string[][] {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const waitsFor = (t: Task): string[] =>
    (t.wants ?? []).filter((w) => {
      const holder = byId.get(w.from);
      return holder && w.paths.some((p) => !owned(p, t.owns) && !t.owns.includes(p)) && shared(w.paths, holder.owns).length > 0;
    }).map((w) => w.from);
  const cycles = new Map<string, string[]>();
  const visit = (path: string[]) => {
    for (const next of waitsFor(byId.get(path.at(-1)!)!)) {
      const at = path.indexOf(next);
      if (at >= 0) {
        const cycle = path.slice(at);
        const start = cycle.indexOf([...cycle].sort()[0]!);
        const rotated = [...cycle.slice(start), ...cycle.slice(0, start)];
        cycles.set(rotated.join(" "), rotated);
      } else visit([...path, next]);
    }
  };
  for (const t of tasks) visit([t.id]);
  return [...cycles.values()];
}

// Read from the given task, or from the cycle's first task when none is given.
export function cycleLine(cycle: string[], from = cycle[0]!): string {
  const at = Math.max(0, cycle.indexOf(from));
  const order = [...cycle.slice(at), ...cycle.slice(0, at)];
  return `${order[0]} waits for ${order.slice(1).map((id) => `${id}, which waits for `).join("")}${order[0]}`;
}

export const waitLines = (tasks: Task[]): string[] =>
  waitCycles(tasks).map((c) => `${cycleLine(c)}, so none of them can finish. Hand a path from one to another with own and from.`);
