// Optional LLM for the memo's analyst-take paragraph.
// If OPENAI_API_KEY or ANTHROPIC_API_KEY is set, the take is drafted from the
// grounded facts (the model only receives numbers, and is told to use only
// those numbers). Without a key the deterministic template is used. The
// verdict and score never come from the LLM — only the prose.
import type { Verdict } from "./scoring.js";

export interface TakeFacts {
  symbol: string;
  name: string;
  price: number | null;
  mcap: number | null;
  vol: number | null;
  ch24: number | null;
  ch7: number | null;
  verdict: Verdict;
  points: number;
  reasons: string[];
}

function templateTake(f: TakeFacts): string {
  const dir =
    f.ch24 === null
      ? "no 24h move was available"
      : f.ch24 >= 0
        ? `up ${f.ch24.toFixed(1)}% in 24h`
        : `down ${Math.abs(f.ch24).toFixed(1)}% in 24h`;
  const size =
    f.mcap === null
      ? "unknown size"
      : f.mcap >= 100_000_000
        ? "an established market cap"
        : f.mcap >= 10_000_000
          ? "a mid-size market cap"
          : "a small market cap";
  const action =
    f.verdict === "PASS"
      ? "worth a closer look on its own merits"
      : f.verdict === "WATCH"
        ? "worth watching, but not worth acting on yet"
        : "not worth acting on — the risks above come first";
  return (
    `${f.name} (${f.symbol}) is ${dir} with ${size}. ` +
    `The agent's verdict is ${f.verdict} (${f.points}/100): ${action}. ` +
    `Key drivers: ${f.reasons.slice(0, 3).join(" ")}`
  );
}

export async function analystTake(f: TakeFacts): Promise<string> {
  const openai = process.env.OPENAI_API_KEY?.trim();
  const anthropic = process.env.ANTHROPIC_API_KEY?.trim();
  const facts = JSON.stringify(
    {
      name: f.name,
      symbol: f.symbol,
      price_usd: f.price,
      market_cap_usd: f.mcap,
      volume_24h_usd: f.vol,
      change_24h_pct: f.ch24,
      change_7d_pct: f.ch7,
      verdict: f.verdict,
      score: f.points,
      reasons: f.reasons,
    },
    null,
    2,
  );
  const prompt =
    "You are a cautious crypto research analyst. Write a 3-4 sentence analyst take on this token, using ONLY the numbers in the JSON below. Do not invent any figure, date, partnership or event. If a field is null, say it is unavailable. End with one sentence on what would change the verdict.\n\n" +
    facts;
  try {
    if (openai) {
      const res = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${openai}`,
        },
        body: JSON.stringify({
          model: "gpt-4o-mini",
          messages: [{ role: "user", content: prompt }],
          max_tokens: 300,
        }),
        signal: AbortSignal.timeout(30_000),
      });
      if (res.ok) {
        const j = (await res.json()) as any;
        const text = j?.choices?.[0]?.message?.content?.trim();
        if (text) return text;
      }
    } else if (anthropic) {
      const res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": anthropic,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model: "claude-haiku-4-5-20251001",
          max_tokens: 300,
          messages: [{ role: "user", content: prompt }],
        }),
        signal: AbortSignal.timeout(30_000),
      });
      if (res.ok) {
        const j = (await res.json()) as any;
        const text = j?.content?.[0]?.text?.trim();
        if (text) return text;
      }
    }
  } catch {
    // LLM failure never breaks the memo — fall through to the template.
  }
  return templateTake(f);
}
