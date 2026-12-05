// Deterministic risk scoring. Every rule is documented and every reason
// cites the number behind it. No black boxes: the same inputs always give
// the same verdict, and a judge can read exactly why.
import type { MintSecurity, HolderShare } from "./solana.js";
import type { NewPool, TokenInfo } from "./coingecko.js";

export type Verdict = "PASS" | "WATCH" | "AVOID";

export interface Score {
  verdict: Verdict;
  /** 0-100, higher = safer. */
  points: number;
  reasons: string[];
}

export interface PoolFacts {
  liquidityUsd: number | null;
  volume24hUsd: number | null;
  fdvUsd: number | null;
  change24hPct: number | null;
  change1hPct: number | null;
  ageMinutes: number | null;
  buys24h: number;
  sells24h: number;
}

export function poolFacts(p: NewPool): PoolFacts {
  const ageMs = p.createdAt ? Date.now() - new Date(p.createdAt).getTime() : NaN;
  return {
    liquidityUsd: p.reserveUsd,
    volume24hUsd: p.volume24hUsd,
    fdvUsd: p.fdvUsd,
    change24hPct: p.change24hPct,
    change1hPct: p.change1hPct,
    ageMinutes: Number.isFinite(ageMs) ? Math.max(0, Math.round(ageMs / 60000)) : null,
    buys24h: p.buys24h,
    sells24h: p.sells24h,
  };
}

/** Score a newly discovered pool from market facts + onchain security. */
export function scorePool(
  facts: PoolFacts,
  security: MintSecurity | null,
  topHolders: HolderShare[] | null,
): Score {
  let points = 50;
  const reasons: string[] = [];

  // Liquidity — the single most important long-tail filter.
  if (facts.liquidityUsd === null) {
    reasons.push("Liquidity unknown — could not be read from the pool data.");
  } else if (facts.liquidityUsd < 5_000) {
    points -= 25;
    reasons.push(`Very thin liquidity ($${facts.liquidityUsd.toFixed(0)}): a small sell moves the price a lot.`);
  } else if (facts.liquidityUsd < 25_000) {
    points -= 12;
    reasons.push(`Thin liquidity ($${facts.liquidityUsd.toFixed(0)}).`);
  } else if (facts.liquidityUsd >= 100_000) {
    points += 12;
    reasons.push(`Healthy liquidity ($${facts.liquidityUsd.toFixed(0)}).`);
  }

  // Volume vs liquidity — real trading, or a dead pool?
  if (facts.volume24hUsd !== null && facts.liquidityUsd) {
    const ratio = facts.volume24hUsd / facts.liquidityUsd;
    if (ratio < 0.05) {
      points -= 8;
      reasons.push(`Almost no trading: 24h volume is only ${(ratio * 100).toFixed(1)}% of liquidity.`);
    } else if (ratio > 0.5) {
      points += 6;
      reasons.push(`Active trading: 24h volume is ${(ratio * 100).toFixed(0)}% of liquidity.`);
    }
  }

  // Sell pressure in the last 24h.
  const total = facts.buys24h + facts.sells24h;
  if (total >= 10 && facts.sells24h / total > 0.7) {
    points -= 8;
    reasons.push(`${facts.sells24h} sells vs ${facts.buys24h} buys in 24h — sellers dominate.`);
  }

  // Sharp moves.
  if (facts.change24hPct !== null && facts.change24hPct <= -50) {
    points -= 10;
    reasons.push(`Down ${facts.change24hPct.toFixed(1)}% in 24h.`);
  }

  // Onchain security — read from the chain, not from a listing.
  if (security === null) {
    reasons.push("Onchain security check unavailable (RPC did not answer).");
  } else if (security.exists) {
    if (security.mintAuthority === "unavailable") {
      reasons.push("Mint authority could not be read from the chain.");
    } else if (security.mintAuthority !== null) {
      points -= 20;
      reasons.push("Mint authority is still live — new tokens can be minted at any time.");
    } else {
      points += 10;
      reasons.push("Mint authority renounced — supply cannot be inflated.");
    }
    if (security.freezeAuthority === "unavailable") {
      reasons.push("Freeze authority could not be read from the chain.");
    } else if (security.freezeAuthority !== null) {
      points -= 10;
      reasons.push("Freeze authority is still live — holders' tokens can be frozen.");
    } else {
      points += 5;
      reasons.push("No freeze authority.");
    }
  }

  // Holder concentration.
  if (topHolders && topHolders.length > 0) {
    const top10 = topHolders.reduce((s, h) => s + h.pct, 0);
    const top1 = topHolders[0]?.pct ?? 0;
    if (top10 > 60) {
      points -= 15;
      reasons.push(`Top 10 holders own ${top10.toFixed(1)}% of supply — highly concentrated.`);
    } else if (top10 > 40) {
      points -= 7;
      reasons.push(`Top 10 holders own ${top10.toFixed(1)}% of supply.`);
    } else {
      points += 5;
      reasons.push(`Top 10 holders own ${top10.toFixed(1)}% of supply — reasonably spread.`);
    }
    if (top1 > 25) {
      points -= 8;
      reasons.push(`Single largest holder owns ${top1.toFixed(1)}% of supply.`);
    }
  } else {
    reasons.push("Holder concentration unavailable (RPC rate-limited or keyless mode).");
  }

  points = Math.max(0, Math.min(100, points));
  const verdict: Verdict = points >= 65 ? "PASS" : points >= 40 ? "WATCH" : "AVOID";
  return { verdict, points, reasons };
}

/** Score a researched token (memo) from market + onchain facts. */
export function scoreToken(
  market: { marketCapUsd: number | null; volume24hUsd: number | null; change24hPct: number | null; change7dPct: number | null },
  security: MintSecurity | null,
  topHolders: HolderShare[] | null,
): Score {
  let points = 55;
  const reasons: string[] = [];
  if (market.marketCapUsd !== null && market.marketCapUsd >= 100_000_000) {
    points += 10;
    reasons.push(`Established market cap ($${(market.marketCapUsd / 1e6).toFixed(0)}M).`);
  } else if (market.marketCapUsd !== null && market.marketCapUsd < 1_000_000) {
    points -= 10;
    reasons.push(`Micro-cap ($${(market.marketCapUsd / 1e3).toFixed(0)}k) — high volatility expected.`);
  }
  if (market.volume24hUsd !== null && market.marketCapUsd) {
    const ratio = market.volume24hUsd / market.marketCapUsd;
    if (ratio < 0.01) {
      points -= 8;
      reasons.push("Very low turnover: 24h volume under 1% of market cap.");
    } else if (ratio > 0.1) {
      points += 5;
      reasons.push(`High turnover: 24h volume is ${(ratio * 100).toFixed(0)}% of market cap.`);
    }
  }
  if (market.change7dPct !== null && market.change7dPct <= -30) {
    points -= 8;
    reasons.push(`Down ${market.change7dPct.toFixed(1)}% over 7 days.`);
  }
  if (security?.exists) {
    if (security.mintAuthority === null) {
      points += 10;
      reasons.push("Mint authority renounced.");
    } else if (security.mintAuthority) {
      points -= 20;
      reasons.push("Mint authority is still live.");
    }
    if (security.freezeAuthority === null) {
      points += 5;
      reasons.push("No freeze authority.");
    } else if (security.freezeAuthority) {
      points -= 10;
      reasons.push("Freeze authority is still live.");
    }
  }
  if (topHolders && topHolders.length > 0) {
    const top10 = topHolders.reduce((s, h) => s + h.pct, 0);
    if (top10 > 60) {
      points -= 15;
      reasons.push(`Top 10 holders own ${top10.toFixed(1)}% of supply.`);
    } else if (top10 > 40) {
      points -= 7;
      reasons.push(`Top 10 holders own ${top10.toFixed(1)}% of supply.`);
    } else {
      points += 5;
      reasons.push(`Top 10 holders own ${top10.toFixed(1)}% of supply.`);
    }
  }
  points = Math.max(0, Math.min(100, points));
  const verdict: Verdict = points >= 65 ? "PASS" : points >= 40 ? "WATCH" : "AVOID";
  return { verdict, points, reasons };
}

export type { TokenInfo };
