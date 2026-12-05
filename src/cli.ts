// Longtail Scout CLI — a Solana long-tail token research & monitoring agent.
//
//   scout [--limit N]     discover new Solana pools, screen them, write a brief
//   memo <mint|ticker>    due-diligence memo for one token (stdout + reports/)
//   watch                 check the watchlist, alert on moves, save state
//   quote <mint> [sol]    Jupiter price check before a hypothetical swap
//   demo                  a short end-to-end run for the demo video
//
// No API keys are required. With COINGECKO_API_KEY set, the agent also uses
// the keyed onchain endpoints (token/pool detail, holders, trending pools).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig, fmtUsd, fmtPct, sleep } from "./config.js";
import { CoinGecko, type NewPool } from "./coingecko.js";
import { SolanaRpc, WRAPPED_SOL } from "./solana.js";
import { checkSwap } from "./jupiter.js";
import { scorePool, scoreToken, poolFacts, type Score } from "./scoring.js";
import { renderMemo } from "./memo.js";
import { renderBriefHtml, type BriefRow } from "./report.js";
import { loadState, saveState, appendAlert } from "./state.js";

const VERSION = "1.0.0";
const nowIso = () => new Date().toISOString().replace("T", " ").slice(0, 19);
const stamp = () => new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");

/** Common Solana tokens, for ticker -> mint without an API call. */
const KNOWN_MINTS: Record<string, string> = {
  SOL: WRAPPED_SOL,
  JUP: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
  BONK: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
  RAY: "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6",
  JTO: "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2fgaT",
  WIF: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zc",
  PYTH: "HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBC",
  POPCAT: "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr",
  ORCA: "orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE",
};

/** CoinGecko coin ids, used when the contract endpoint has no mapping for a mint. */
const KNOWN_IDS: Record<string, string> = {
  SOL: "solana",
  JUP: "jupiter",
  BONK: "bonk",
  RAY: "raydium",
  JTO: "jito",
  WIF: "dogwifcoin",
  PYTH: "pyth-network",
  POPCAT: "popcat",
  ORCA: "orca",
};

const isMint = (s: string) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);

/** Market data by CoinGecko coin id (fallback when the contract endpoint has no mapping). */
async function marketById(cg: CoinGecko, id: string): Promise<import("./coingecko.js").CoinMarket | null> {
  const list = await cg.markets([id]);
  return list[0] ?? null;
}

async function resolveMint(cg: CoinGecko, input: string): Promise<{ mint: string; label: string }> {
  const upper = input.toUpperCase();
  if (isMint(input)) return { mint: input, label: input };
  if (KNOWN_MINTS[upper]) return { mint: KNOWN_MINTS[upper], label: upper };
  const hit = await cg.searchCoin(input);
  if (hit) {
    const coin = await cg.coinByContract(input).catch(() => null);
    void coin;
    // Search returns a coin id, not a mint; resolve via the coin's platforms.
    const byId = await fetch(
      `https://api.coingecko.com/api/v3/coins/${encodeURIComponent(hit.id)}?localization=false&tickers=false&market_data=false&community_data=false&developer_data=false`,
    )
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    const mint = byId?.platforms?.solana as string | undefined;
    if (mint) return { mint, label: hit.symbol.toUpperCase() };
  }
  throw new Error(`Could not resolve "${input}" to a Solana mint. Pass a mint address or a known ticker (SOL, JUP, BONK, RAY, JTO, WIF, PYTH, POPCAT, ORCA).`);
}

function usage(): void {
  console.log(`longtail-scout ${VERSION} — Solana long-tail research & monitoring agent
Usage:
  scout [--limit N]    discover new Solana pools and write a brief (reports/)
  memo <mint|ticker>   due-diligence memo for one token
  watch                check the watchlist and alert on moves
  quote <mint> [sol]   Jupiter price check before a hypothetical swap
  demo                 short end-to-end run (scout + memo + quote)`);
}

async function cmdScout(limit: number): Promise<void> {
  const cfg = loadConfig();
  const cg = new CoinGecko(cfg.coingeckoApiKey, cfg.coingeckoKeyType);
  const rpc = new SolanaRpc();
  console.log(`Longtail Scout — discovering new Solana pools (CoinGecko, ${cfg.coingeckoApiKey ? "keyed mode" : "free keyless mode"})…`);
  const pools = await cg.newSolanaPools(1);
  console.log(`Found ${pools.length} new pools. Screening top ${Math.min(limit, pools.length)}…`);
  const rows: BriefRow[] = [];
  for (const pool of pools.slice(0, limit)) {
    const facts = poolFacts(pool);
    // Cheap screen first: skip the expensive RPC checks for dust pools.
    let score: Score;
    if ((facts.liquidityUsd ?? 0) < 1000 && (facts.volume24hUsd ?? 0) < 100) {
      score = scorePool(facts, null, null);
      score.reasons.unshift("Skipped onchain checks: pool is too small to matter.");
    } else {
      const security = await rpc.mintSecurity(pool.baseMint).catch(() => null);
      await sleep(800); // Gentle pacing: the public RPC rate-limits bursts.
      const holders = security?.exists
        ? await rpc.largestHolders(pool.baseMint, security.supply).catch(() => null)
        : null;
      score = scorePool(facts, security, holders);
    }
    rows.push({ pool, score, ageMinutes: facts.ageMinutes });
    const sym = pool.baseSymbol || pool.name;
    console.log(`  ${score.verdict.padEnd(5)} ${String(score.points).padStart(3)}/100  ${sym.padEnd(12)} liq ${fmtUsd(facts.liquidityUsd)}  vol24h ${fmtUsd(facts.volume24hUsd)}  24h ${fmtPct(facts.change24hPct)}`);
    await sleep(200);
  }
  rows.sort((a, b) => b.score.points - a.score.points);
  const sol = await cg.simplePrices(["solana"]);
  const chart = await cg.marketChart7d("solana").catch(() => []);
  const md = renderBriefMd(rows, sol.solana.usd, sol.solana.change24h);
  const html = renderBriefHtml({
    title: `Longtail Scout — new Solana pools brief ${nowIso()}`,
    generatedAt: nowIso(),
    rows,
    solChart: chart,
    solPrice: sol.solana.usd,
    solChange24h: sol.solana.change24h,
    keyMode: cfg.coingeckoApiKey ? "CoinGecko API key set (full onchain suite)" : "No API key (free keyless endpoints + Solana RPC)",
  });
  const dir = join(cfg.root, "reports");
  mkdirSync(dir, { recursive: true });
  const base = join(dir, `scout-brief-${stamp()}`);
  writeFileSync(`${base}.md`, md);
  writeFileSync(`${base}.html`, html);
  const nPass = rows.filter((r) => r.score.verdict === "PASS").length;
  console.log(`\n${rows.length} pools screened: ${nPass} PASS, ${rows.filter((r) => r.score.verdict === "WATCH").length} WATCH, ${rows.filter((r) => r.score.verdict === "AVOID").length} AVOID.`);
  console.log(`Brief written to ${base}.md and ${base}.html`);
}

function renderBriefMd(rows: BriefRow[], solPrice: number | null, solChange24h: number | null): string {
  const lines = [
    `# Longtail Scout — new Solana pools brief`,
    ``,
    `Generated ${nowIso()} UTC · Market data: CoinGecko API · Onchain data: Solana RPC`,
    `SOL ${fmtUsd(solPrice)} (${fmtPct(solChange24h)} 24h)`,
    ``,
    `| Token | Price | Liquidity | 24h vol | 24h | Age | Verdict | Why |`,
    `|---|---|---|---|---|---|---|---|`,
  ];
  for (const r of rows) {
    const p = r.pool;
    const age = r.ageMinutes === null ? "n/a" : r.ageMinutes < 60 ? `${r.ageMinutes}m` : `${(r.ageMinutes / 60).toFixed(1)}h`;
    lines.push(
      `| ${p.baseSymbol || p.name} | ${fmtUsd(p.priceUsd)} | ${fmtUsd(p.reserveUsd)} | ${fmtUsd(p.volume24hUsd)} | ${fmtPct(p.change24hPct)} | ${age} | ${r.score.verdict} ${r.score.points} | ${r.score.reasons.join(" ")} |`,
    );
  }
  lines.push(``, `Sources: CoinGecko new pools endpoint + Solana RPC mint/holder reads. Not financial advice.`);
  return lines.join("\n");
}

async function cmdMemo(input: string): Promise<void> {
  const cfg = loadConfig();
  const cg = new CoinGecko(cfg.coingeckoApiKey, cfg.coingeckoKeyType);
  const rpc = new SolanaRpc();
  const { mint, label } = await resolveMint(cg, input);
  console.log(`Researching ${label} (${mint})…`);
  let market = await cg.coinByContract(mint);
  if (!market && KNOWN_IDS[label]) market = await marketById(cg, KNOWN_IDS[label]);
  const onchain = await cg.onchainToken(mint);
  const security = await rpc.mintSecurity(mint).catch(() => null);
  await sleep(800); // Gentle pacing: the public RPC rate-limits bursts.
  const holders =
    (await rpc.largestHolders(mint, security?.supply ?? null).catch(() => null)) ??
    (await cg.onchainHolders(mint).catch(() => null));
  const score = scoreToken(
    {
      marketCapUsd: market?.marketCapUsd ?? onchain?.marketCapUsd ?? null,
      volume24hUsd: market?.volume24hUsd ?? onchain?.volume24hUsd ?? null,
      change24hPct: market?.change24hPct ?? onchain?.change24hPct ?? null,
      change7dPct: market?.change7dPct ?? null,
    },
    security,
    holders,
  );
  const symbol = market?.symbol?.toUpperCase() ?? onchain?.symbol?.toUpperCase() ?? label;
  const name = market?.name ?? onchain?.name ?? label;
  const md = await renderMemo({
    mint,
    symbol,
    name,
    market,
    onchain,
    security,
    holders,
    score,
    generatedAt: nowIso(),
    llmUsed: !!(cfg.openaiApiKey || cfg.anthropicApiKey),
  });
  const dir = join(cfg.root, "reports");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `memo-${symbol}-${stamp()}.md`);
  writeFileSync(path, md);
  console.log(md);
  console.log(`\nMemo saved to ${path}`);
}

async function cmdWatch(): Promise<void> {
  const cfg = loadConfig();
  const cg = new CoinGecko(cfg.coingeckoApiKey, cfg.coingeckoKeyType);
  const state = loadState(cfg.root);
  const alerts: string[] = [];
  console.log(`Watching ${cfg.watchlist.length} tokens (alert at ±${cfg.watchMovePct}%)…`);
  for (const item of cfg.watchlist) {
    let price: number | null = null;
    let change24h: number | null = null;
    if (item.mint === WRAPPED_SOL) {
      const p = await cg.simplePrices(["solana"]);
      price = p.solana.usd;
      change24h = p.solana.change24h;
      if (change24h === null) {
        // simple/price intermittently omits the 24h change on the free tier.
        const m = await marketById(cg, "solana");
        change24h = m?.change24hPct ?? null;
      }
    } else {
      let m = await cg.coinByContract(item.mint);
      if (!m && KNOWN_IDS[item.label]) m = await marketById(cg, KNOWN_IDS[item.label]);
      price = m?.priceUsd ?? null;
      change24h = m?.change24hPct ?? null;
    }
    if (price === null) {
      console.log(`  ${item.label}: price unavailable`);
      continue;
    }
    const prev = state[item.mint];
    const move = prev ? ((price - prev.price) / prev.price) * 100 : null;
    const threshold = item.alertPct ?? cfg.watchMovePct;
    // Alert on a fresh move since the last check. The 24h change only counts
    // on the first check (no baseline yet) — otherwise every run re-alerts
    // on the same day-long move.
    const flag =
      (move !== null && Math.abs(move) >= threshold) ||
      (move === null && change24h !== null && Math.abs(change24h) >= threshold);
    console.log(
      `  ${item.label}: ${fmtUsd(price)} (${fmtPct(change24h)} 24h)` +
        (move !== null ? `, ${move >= 0 ? "+" : ""}${move.toFixed(1)}% since last check` : ", first check") +
        (flag ? "  <-- ALERT" : ""),
    );
    if (flag) {
      const line = `[${nowIso()} UTC] ALERT ${item.label}: ${fmtUsd(price)} (${fmtPct(change24h)} 24h${move !== null ? `, ${move.toFixed(1)}% since last check` : ""})`;
      alerts.push(line);
      appendAlert(cfg.root, line);
      await deliverAlert(cfg, line);
    }
    state[item.mint] = { price, at: new Date().toISOString() };
    await sleep(300);
  }
  saveState(cfg.root, state);
  console.log(alerts.length > 0 ? `${alerts.length} alert(s) logged to reports/alerts.log.` : "No alerts. State saved.");
}

async function deliverAlert(cfg: ReturnType<typeof loadConfig>, text: string): Promise<void> {
  if (cfg.discordWebhookUrl) {
    try {
      await fetch(cfg.discordWebhookUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: `🔔 Longtail Scout: ${text}` }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      /* Alert delivery is best-effort; the log is the record. */
    }
  }
  if (cfg.telegramBotToken && cfg.telegramChatId) {
    try {
      await fetch(`https://api.telegram.org/bot${cfg.telegramBotToken}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: cfg.telegramChatId, text: `🔔 Longtail Scout: ${text}` }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      /* Best-effort. */
    }
  }
}

async function cmdQuote(mintInput: string, amountSol: number): Promise<void> {
  const cfg = loadConfig();
  const cg = new CoinGecko(cfg.coingeckoApiKey, cfg.coingeckoKeyType);
  const rpc = new SolanaRpc();
  const { mint, label } = await resolveMint(cg, mintInput);
  const market = await cg.coinByContract(mint);
  const security = await rpc.mintSecurity(mint).catch(() => null);
  const decimals = security?.decimals ?? 6;
  const check = await checkSwap(mint, decimals, market?.priceUsd ?? null, amountSol);
  console.log(`Swap check: ${amountSol} SOL -> ${label}`);
  console.log(`  Market price (CoinGecko): ${fmtUsd(market?.priceUsd ?? null)}`);
  console.log(`  Quote price (Jupiter):    ${fmtUsd(check.quotePriceUsd)}`);
  console.log(`  Gap vs market:            ${check.gapPct === null ? "n/a" : `${check.gapPct.toFixed(2)}%`}`);
  console.log(`  Price impact:             ${check.priceImpactPct === null ? "n/a" : `${check.priceImpactPct.toFixed(2)}%`}`);
  console.log(`  Verdict: ${check.verdict}`);
  for (const r of check.reasons) console.log(`  - ${r}`);
  console.log(`  (Quote only — nothing was signed or sent.)`);
}

async function cmdDemo(): Promise<void> {
  console.log("=== Longtail Scout demo ===");
  await cmdScout(5);
  console.log("\n=== Memo: BONK ===");
  await cmdMemo("BONK");
  console.log("\n=== Quote check: 0.1 SOL -> BONK ===");
  await cmdQuote("BONK", 0.1);
  console.log("\nDemo done. See reports/ for the brief and memo.");
}

function parseLimit(args: string[]): number {
  const i = args.indexOf("--limit");
  if (i !== -1 && args[i + 1]) {
    const n = Number(args[i + 1]);
    if (Number.isFinite(n) && n > 0) return Math.min(20, Math.floor(n));
  }
  return 8;
}

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);
  try {
    switch (cmd) {
      case "scout":
        await cmdScout(parseLimit(rest));
        break;
      case "memo":
        if (!rest[0]) return usage();
        await cmdMemo(rest[0]);
        break;
      case "watch":
        await cmdWatch();
        break;
      case "quote":
        if (!rest[0]) return usage();
        await cmdQuote(rest[0], Number(rest[1] ?? "1") || 1);
        break;
      case "demo":
        await cmdDemo();
        break;
      default:
        usage();
    }
  } catch (e) {
    console.error(`Error: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}

await main();
