# Demo video script — Longtail Scout (≤ 3 minutes)

Record the terminal (and, at the end, open the HTML brief in a browser).
Talk through what the agent does; do not read the README out loud. Target
~2:30 so there is slack.

## 0:00–0:20 — The problem (show the track idea in one line)

> "New Solana tokens launch every minute. Most are dust — $1k of liquidity,
> no trading — and the risky ones hide it well. Longtail Scout is an agent
> that reads live CoinGecko data and the chain itself, and tells you which
> ones are worth a second look."

## 0:20–1:00 — Scout (the agent discovers and screens)

Run:

```bash
npm run scout -- --limit 6
```

Point at the output as it prints: newest pools, liquidity, 24h volume,
verdicts. Note that all six came back AVOID and why — thin liquidity,
no trading — and that the mint/freeze authority was read from the chain,
not from a listing. Then open `reports/scout-brief-*.html` in the browser
for 5 seconds: the ranked table with reasons and the SOL sparkline.

## 1:00–1:50 — Memo (the agent researches one token)

Run:

```bash
npm run memo -- BONK
```

Scroll through the memo: price, market cap, volume, 24h/7d moves, mint
authority renounced, no freeze authority, verdict PASS 85/100 with reasons,
and the analyst take. Point out every figure links to CoinGecko or Solscan.
Optional: run `npm run memo -- RAY` for 10 seconds to show the fallback
path works too.

## 1:50–2:20 — Watch + quote (monitoring and acting safely)

Run:

```bash
npm run watch
npm run quote -- BONK 0.1
```

Watch: prices, moves since the last check, alerts only on fresh moves.
Quote: Jupiter's real quote vs CoinGecko's market price, gap and price
impact, verdict OK/FLAG — and stress that nothing is signed or sent.

## 2:20–2:30 — Close

> "No API keys needed — it runs on CoinGecko's free endpoints and the
> public Solana RPC. With the hackathon's free Analyst key it also reads
> token holders and trending pools. Repo link is in the description."

## Before recording

- `npm install && npm run build` in a clean checkout.
- Run `npm run watch` once beforehand so the demo run shows "no alerts"
  instead of first-check alerts.
- Keep the terminal font large (≥16pt) and the window ~1200px wide.
- The HTML brief opens from `reports/` (or `examples/scout-brief.html`).
