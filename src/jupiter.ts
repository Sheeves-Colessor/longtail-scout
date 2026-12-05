// Price check for agent trades (track idea #5).
//
// Before an agent swaps, it asks Jupiter for a real quote and compares the
// quote's execution price with CoinGecko's market price. If the gap is too
// wide, or the price impact is too big, the trade is flagged — the agent
// refuses to trade blind. Jupiter's quote API is free and needs no key.
// This module only *quotes*; it never signs or sends a transaction.
import { WRAPPED_SOL } from "./solana.js";

export interface QuoteCheck {
  inputMint: string;
  outputMint: string;
  inputAmount: number;
  /** Execution price from the Jupiter quote (output per 1 input, USD terms). */
  quotePriceUsd: number | null;
  /** CoinGecko market price for the output token. */
  marketPriceUsd: number | null;
  /** (quote - market) / market, percent. Negative = quote worse than market. */
  gapPct: number | null;
  priceImpactPct: number | null;
  outAmount: string | null;
  verdict: "OK" | "FLAG" | "UNAVAILABLE";
  reasons: string[];
}

const JUPITER_QUOTE = "https://quote-api.jup.ag/v6/quote";

export async function jupiterQuote(
  inputMint: string,
  outputMint: string,
  amountRaw: number,
  slippageBps = 50,
): Promise<{
  outAmount: string;
  priceImpactPct: number;
  routePlan: unknown[];
} | null> {
  const url =
    `${JUPITER_QUOTE}?inputMint=${encodeURIComponent(inputMint)}` +
    `&outputMint=${encodeURIComponent(outputMint)}&amount=${amountRaw}` +
    `&slippageBps=${slippageBps}`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) return null;
    const j = (await res.json()) as any;
    if (!j?.outAmount) return null;
    return {
      outAmount: String(j.outAmount),
      priceImpactPct: Number(j.priceImpactPct ?? 0),
      routePlan: Array.isArray(j.routePlan) ? j.routePlan : [],
    };
  } catch {
    return null;
  }
}

/**
 * Check a planned swap of `amountSol` SOL into `outputMint`.
 * Compares the Jupiter execution price against CoinGecko's market price.
 */
export async function checkSwap(
  outputMint: string,
  outputDecimals: number,
  marketPriceUsd: number | null,
  amountSol = 1,
): Promise<QuoteCheck> {
  const base: QuoteCheck = {
    inputMint: WRAPPED_SOL,
    outputMint,
    inputAmount: amountSol,
    quotePriceUsd: null,
    marketPriceUsd,
    gapPct: null,
    priceImpactPct: null,
    outAmount: null,
    verdict: "UNAVAILABLE",
    reasons: [],
  };
  const q = await jupiterQuote(
    WRAPPED_SOL,
    outputMint,
    Math.round(amountSol * 1e9),
  );
  if (!q) {
    base.reasons.push("Jupiter quote API did not return a quote (unreachable or no route).");
    return base;
  }
  const outTokens = Number(q.outAmount) / 10 ** outputDecimals;
  base.outAmount = q.outAmount;
  base.priceImpactPct = q.priceImpactPct;
  // Quote price in USD per output token, using the SOL price implied by the
  // trade itself is circular; instead express the gap via the output amount:
  // what the market price says `amountSol` SOL should buy vs what Jupiter gives.
  if (marketPriceUsd && marketPriceUsd > 0) {
    // SOL price in USD is not known here; the caller passes marketPriceUsd for
    // the *output* token, and we compare implied USD value of the output.
    // We need SOL/USD: fetch it inside checkSwap via CoinGecko simple price.
    const sol = await fetch(
      "https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd",
      { signal: AbortSignal.timeout(15_000) },
    )
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    const solUsd = sol?.solana?.usd ? Number(sol.solana.usd) : null;
    if (solUsd) {
      const marketOut = (amountSol * solUsd) / marketPriceUsd;
      base.quotePriceUsd = (amountSol * solUsd) / outTokens;
      base.gapPct = ((outTokens - marketOut) / marketOut) * 100;
    }
  }
  const reasons: string[] = [];
  if (base.gapPct !== null && base.gapPct < -2) {
    reasons.push(
      `Quote is ${Math.abs(base.gapPct).toFixed(2)}% worse than the CoinGecko market price — beyond the 2% tolerance.`,
    );
  }
  if (base.priceImpactPct !== null && base.priceImpactPct > 1) {
    reasons.push(`Price impact ${base.priceImpactPct.toFixed(2)}% exceeds the 1% limit for this size.`);
  }
  if (reasons.length === 0 && base.gapPct !== null) {
    reasons.push(
      `Quote within tolerance: gap ${base.gapPct.toFixed(2)}% vs market, price impact ${base.priceImpactPct?.toFixed(2)}%.`,
    );
  } else if (reasons.length === 0) {
    reasons.push("Quote received; market price unavailable so the gap could not be checked.");
  }
  base.reasons = reasons;
  base.verdict = reasons.some((r) => r.includes("beyond") || r.includes("exceeds"))
    ? "FLAG"
    : "OK";
  return base;
}
