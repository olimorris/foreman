import { existsSync } from "node:fs";
import { run } from "../../exec.ts";

// Claude Code reads one user message per line on its --messaging-socket-path.
export function send(path: string, text: string): boolean {
  if (!existsSync(path)) return false;
  const line = JSON.stringify({ type: "user", message: { role: "user", content: text } }) + "\n";
  return run(["nc", "-U", "-w", "2", path], { stdin: line }).code === 0;
}
