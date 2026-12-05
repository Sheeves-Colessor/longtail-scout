// Runtime configuration. Everything is optional: the agent runs with no keys
// at all, using CoinGecko's free keyless endpoints plus the public Solana RPC.
// A CoinGecko API key (free Demo key, or the complimentary Analyst key every
// registered hackathon builder gets until 31 Dec 2026) unlocks the full
// onchain suite — the client degrades gracefully when a call needs a key.
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export interface WatchItem {
  /** Token mint address on Solana, or a CoinGecko coin id for SOL itself. */
  mint: string;
  label: string;
  /** Alert when the price moves this % vs the last recorded price. */
  alertPct?: number;
}

export interface Config {
  coingeckoApiKey: string | undefined;
  coingeckoKeyType: "demo" | "pro";
  openaiApiKey: string | undefined;
  anthropicApiKey: string | undefined;
  discordWebhookUrl: string | undefined;
  telegramBotToken: string | undefined;
  telegramChatId: string | undefined;
  watchMovePct: number;
  watchlist: WatchItem[];
  /** Project root, used to resolve reports/ and config/ paths. */
  root: string;
}

function env(name: string): string | undefined {
  const v = process.env[name];
  return v && v.trim() !== "" ? v.trim() : undefined;
}

/** Minimal .env loader (no dependency). Lines: KEY=value, # comments. */
function loadDotEnv(root: string): void {
  const path = join(root, ".env");
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq === -1) continue;
    const key = t.slice(0, eq).trim();
    const val = t.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    if (!(key in process.env)) process.env[key] = val;
  }
}

const DEFAULT_WATCHLIST: WatchItem[] = [
  { mint: "So11111111111111111111111111111111111111112", label: "SOL" },
  { mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", label: "JUP" },
  { mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", label: "BONK" },
  { mint: "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6", label: "RAY" },
];

export function loadConfig(): Config {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  loadDotEnv(root);
  let watchlist = DEFAULT_WATCHLIST;
  const watchPath = join(root, "config", "watchlist.json");
  if (existsSync(watchPath)) {
    try {
      const parsed = JSON.parse(readFileSync(watchPath, "utf8"));
      if (Array.isArray(parsed) && parsed.length > 0) watchlist = parsed;
    } catch {
      // Fall back to the default watchlist; the file is user-editable.
    }
  }
  const keyType = (env("COINGECKO_KEY_TYPE") ?? "demo").toLowerCase();
  return {
    coingeckoApiKey: env("COINGECKO_API_KEY"),
    coingeckoKeyType: keyType === "pro" ? "pro" : "demo",
    openaiApiKey: env("OPENAI_API_KEY"),
    anthropicApiKey: env("ANTHROPIC_API_KEY"),
    discordWebhookUrl: env("DISCORD_WEBHOOK_URL"),
    telegramBotToken: env("TELEGRAM_BOT_TOKEN"),
    telegramChatId: env("TELEGRAM_CHAT_ID"),
    watchMovePct: Number(env("WATCH_MOVE_PCT") ?? "10") || 10,
    watchlist,
    root,
  };
}

/** Small helper: sleep between API calls so the free tier is never hammered. */
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function fmtUsd(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return "n/a";
  if (n === 0) return "$0";
  if (Math.abs(n) < 0.0001) {
    // Tiny prices (meme tokens): show full decimals, e.g. $0.00000177.
    return `$${n.toFixed(10).replace(/0+$/, "").replace(/\.$/, "")}`;
  }
  if (Math.abs(n) < 1) return `$${n.toFixed(4)}`;
  if (Math.abs(n) < 1000) return `$${n.toFixed(2)}`;
  if (Math.abs(n) < 1_000_000) return `$${(n / 1000).toFixed(1)}k`;
  if (Math.abs(n) < 1_000_000_000) return `$${(n / 1_000_000).toFixed(2)}M`;
  return `$${(n / 1_000_000_000).toFixed(2)}B`;
}

export function fmtPct(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return "n/a";
  return `${n >= 0 ? "+" : ""}${n.toFixed(1)}%`;
}
