// Due-diligence memo: one token, every figure traced to its source.
// The memo is the agent's core output — a human can verify each number by
// following the source links. Nothing is invented: unavailable fields are
// labelled as such.
import { fmtUsd, fmtPct } from "./config.js";
import type { CoinMarket, TokenInfo } from "./coingecko.js";
import type { MintSecurity, HolderShare } from "./solana.js";
import type { Score } from "./scoring.js";
import { analystTake } from "./llm.js";

export interface MemoInput {
  mint: string;
  symbol: string;
  name: string;
  market: CoinMarket | null;
  onchain: TokenInfo | null;
  security: MintSecurity | null;
  holders: HolderShare[] | null;
  score: Score;
  generatedAt: string;
  /** Whether an LLM key was available for the analyst take. */
  llmUsed: boolean;
}

const cgTokenUrl = (mint: string) =>
  `https://www.coingecko.com/en/coins/solana/contract/${mint}`;
const solscanUrl = (mint: string) => `https://solscan.io/token/${mint}`;
const dexscreenerUrl = (mint: string) => `https://dexscreener.com/solana/${mint}`;

export async function renderMemo(m: MemoInput): Promise<string> {
  const lines: string[] = [];
  const price = m.market?.priceUsd ?? m.onchain?.priceUsd ?? null;
  const mcap = m.market?.marketCapUsd ?? m.onchain?.marketCapUsd ?? null;
  const fdv = m.market?.fdvUsd ?? m.onchain?.fdvUsd ?? null;
  const vol = m.market?.volume24hUsd ?? m.onchain?.volume24hUsd ?? null;
  const ch24 = m.market?.change24hPct ?? m.onchain?.change24hPct ?? null;
  const ch7 = m.market?.change7dPct ?? null;

  lines.push(`# Due-diligence memo: ${m.name} (${m.symbol})`);
  lines.push("");
  lines.push(`**Mint:** \`${m.mint}\` · **Generated:** ${m.generatedAt} (UTC)`);
  lines.push(`**Verdict:** ${m.score.verdict} — ${m.score.points}/100`);
  lines.push("");
  lines.push("## Snapshot");
  lines.push("");
  lines.push("| Metric | Value | Source |");
  lines.push("|---|---|---|");
  lines.push(`| Price | ${fmtUsd(price)} | [CoinGecko](${cgTokenUrl(m.mint)}) |`);
  lines.push(`| Market cap | ${fmtUsd(mcap)} | [CoinGecko](${cgTokenUrl(m.mint)}) |`);
  lines.push(`| Fully diluted valuation | ${fmtUsd(fdv)} | [CoinGecko](${cgTokenUrl(m.mint)}) |`);
  lines.push(`| 24h volume | ${fmtUsd(vol)} | [CoinGecko](${cgTokenUrl(m.mint)}) |`);
  lines.push(`| 24h change | ${fmtPct(ch24)} | [CoinGecko](${cgTokenUrl(m.mint)}) |`);
  lines.push(`| 7d change | ${fmtPct(ch7)} | [CoinGecko](${cgTokenUrl(m.mint)}) |`);
  lines.push(`| 24h range | ${fmtUsd(m.market?.low24h)} – ${fmtUsd(m.market?.high24h)} | [CoinGecko](${cgTokenUrl(m.mint)}) |`);
  lines.push(`| Market-cap rank | ${m.market?.rank ?? "n/a"} | [CoinGecko](${cgTokenUrl(m.mint)}) |`);
  lines.push(`| Total supply | ${m.security?.supply !== null && m.security?.supply !== undefined ? m.security.supply.toLocaleString() : "n/a"} | [Solana RPC / Solscan](${solscanUrl(m.mint)}) |`);
  lines.push("");
  lines.push("## Onchain security (read from Solana, not from a listing)");
  lines.push("");
  if (m.security?.exists) {
    lines.push(`- **Mint authority:** ${m.security.mintAuthority === null ? "renounced ✅" : m.security.mintAuthority === "unavailable" ? "could not be read" : "STILL LIVE ⚠️ — new tokens can be minted"}`);
    lines.push(`- **Freeze authority:** ${m.security.freezeAuthority === null ? "none ✅" : m.security.freezeAuthority === "unavailable" ? "could not be read" : "STILL LIVE ⚠️ — tokens can be frozen"}`);
    lines.push(`- **Decimals:** ${m.security.decimals ?? "n/a"}`);
  } else {
    lines.push("- Mint account could not be read from the Solana RPC in this run.");
  }
  lines.push("");
  lines.push("## Holder concentration");
  lines.push("");
  if (m.holders && m.holders.length > 0) {
    const top10 = m.holders.reduce((s, h) => s + h.pct, 0);
    lines.push(`Top 10 holders own **${top10.toFixed(1)}%** of supply (via Solana RPC \`getTokenLargestAccounts\`):`);
    lines.push("");
    for (const h of m.holders.slice(0, 5)) {
      lines.push(`- \`${h.address.slice(0, 8)}…${h.address.slice(-4)}\` — ${h.pct.toFixed(2)}%`);
    }
  } else {
    lines.push("Holder data unavailable in this run (public RPC rate-limited, or no CoinGecko API key for the holders endpoint). Not guessed — check [Solscan](" + solscanUrl(m.mint) + ").");
  }
  lines.push("");
  lines.push("## Why this verdict");
  lines.push("");
  for (const r of m.score.reasons) lines.push(`- ${r}`);
  lines.push("");
  lines.push("## Analyst take");
  lines.push("");
  const take = await analystTake({
    symbol: m.symbol,
    name: m.name,
    price,
    mcap,
    vol,
    ch24,
    ch7,
    verdict: m.score.verdict,
    points: m.score.points,
    reasons: m.score.reasons,
  });
  lines.push(take);
  lines.push("");
  lines.push("## Verify it yourself");
  lines.push("");
  lines.push(`- CoinGecko token page: ${cgTokenUrl(m.mint)}`);
  lines.push(`- Solscan: ${solscanUrl(m.mint)}`);
  lines.push(`- Dexscreener: ${dexscreenerUrl(m.mint)}`);
  lines.push("");
  lines.push("---");
  lines.push(`*Generated by Longtail Scout. Market data: CoinGecko API. Onchain data: Solana RPC. ${m.llmUsed ? "Analyst take drafted with an LLM from the facts above." : "Analyst take is a deterministic template over the same facts (no LLM key set)."}`); 
  return lines.join("\n");
}
