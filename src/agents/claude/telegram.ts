import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Config } from "../../config.ts";
import type { Check } from "../../terminal.ts";

// The plugin's README installs it from claude-plugins-official, but Claude Code's plugin directory publishes the same plugin as telegram@anthropic-plugin-directory.
export const OFFICIAL_TELEGRAM = "telegram@claude-plugins-official";

export const claudeDir = () => process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");

export function telegramPlugins(dir = claudeDir()): string[] {
  try {
    const installed = JSON.parse(readFileSync(join(dir, "plugins", "installed_plugins.json"), "utf8"));
    return Object.keys(installed.plugins ?? {}).filter((id) => id.startsWith("telegram@"));
  } catch {
    return [];
  }
}

export const channelPlugin = (plugins: string[]): string =>
  plugins.includes(OFFICIAL_TELEGRAM) ? OFFICIAL_TELEGRAM : plugins[0] ?? OFFICIAL_TELEGRAM;

// Every session that loads the plugin starts its own bot and kills the one already running, so a worker or the reviewer would take the bot from the orchestrator.
export const withoutTelegram = (plugins: string[]): { enabledPlugins?: Record<string, false> } =>
  plugins.length ? { enabledPlugins: Object.fromEntries(plugins.map((p) => [p, false])) } : {};

export type TelegramSetup = { token: boolean; chats: string[]; access: string };

// Mirrors where the plugin itself keeps its token and allowlist.
export function telegramSetup(state = process.env.TELEGRAM_STATE_DIR ?? join(claudeDir(), "channels", "telegram")): TelegramSetup {
  const read = (file: string) => (existsSync(join(state, file)) ? readFileSync(join(state, file), "utf8") : "");
  const token = !!process.env.TELEGRAM_BOT_TOKEN || /^TELEGRAM_BOT_TOKEN=\S/m.test(read(".env"));
  let chats: string[] = [];
  try {
    chats = (JSON.parse(read("access.json")).allowFrom ?? []).map(String);
  } catch {}
  return { token, chats, access: join(state, "access.json") };
}

export function telegramChecks(config: Config, plugins: string[], setup: () => TelegramSetup): Check[] {
  if (!config.telegram) return [];
  if (!plugins.length) {
    return [{ name: "telegram", ok: false, detail: "the Telegram plugin isn't installed. Run this in Claude Code", fix: `/plugin install ${channelPlugin(plugins)}` }];
  }
  const { token, chats } = setup();
  if (!token) return [{ name: "telegram", ok: false, detail: "the plugin has no bot token. Run this in Claude Code", fix: "/telegram:configure <token from @BotFather>" }];
  if (!chats.length) return [{ name: "telegram", ok: false, detail: "not paired", fix: "run foreman up, DM your bot on Telegram, then run /telegram:access pair <code> in the orchestrator's tab" }];
  return [{ name: "telegram", ok: true, detail: `${channelPlugin(plugins)} installed and paired` }];
}

export function pingContext(when: string, setup: () => TelegramSetup = telegramSetup): string[] {
  const { chats, access } = setup();
  const chat = chats[0];
  if (!chat) {
    return ["", `Telegram pings are on, but the Telegram plugin isn't paired with the user yet. Once they pair in this tab with /telegram:access pair, the chat_id is the first entry in allowFrom in ${access}, and your words for when to ping are: ${when}`];
  }
  return ["", `Telegram pings are on. Ping the user with the Telegram plugin's reply tool, chat_id ${chat}, when this holds, in their words: ${when}`];
}
