# Longtail Scout

A Solana long-tail token research and monitoring agent. It discovers brand-new
Solana pools, screens them against documented risk rules, writes a grounded
due-diligence memo for any token, watches a watchlist and alerts on moves, and
checks a swap quote against the market price before an agent trades.

Every number is traced to its source. Nothing is invented: a field the APIs
did not return is reported as unavailable, never guessed.

Built for the **Long Tail hackathon — AI Agents track** (CoinGecko × Superteam),
1–15 Dec 2026.

## What it does

| Command | What happens |
|---|---|
| `npm run scout [--limit N]` | Pulls the newest Solana pools from CoinGecko, screens each one (liquidity, volume, price action, mint/freeze authority, holder concentration), writes a ranked brief to `reports/` as Markdown + self-contained HTML. |
| `npm run memo -- <mint\|ticker>` | Full due-diligence memo for one token: price, market cap, volume, 24h/7d moves, onchain security, holder concentration, a scored verdict with reasons, and an analyst take. Every figure links to its source. |
| `npm run watch` | Checks the watchlist (`config/watchlist.json`), alerts when a token moves ±10% (configurable) since the last check, logs alerts to `reports/alerts.log`, optionally posts them to Discord/Telegram. |
| `npm run quote -- <mint> [sol]` | Asks Jupiter for a real swap quote and compares the execution price with CoinGecko's market price. Flags the trade if the gap or the price impact is too wide. Quote only — nothing is signed or sent. |
| `npm run demo` | Short end-to-end run (scout + BONK memo + quote check) for the demo video. |

## Quickstart

```bash
git clone https://github.com/Sheeves-Colessor/longtail-scout.git
cd longtail-scout
npm install
npm run build
npm run scout -- --limit 8
npm run memo -- BONK
npm run watch
```

Node 22+ required. **No API keys are needed** — the agent runs on CoinGecko's
free keyless endpoints plus the public Solana RPC.

Optional: copy `.env.example` to `.env` and set a key to unlock more.

```bash
cp .env.example .env
```

## How CoinGecko API is used

CoinGecko data is the core of the product — the agent cannot do anything
without it.

**Free keyless endpoints (no key needed):**

- `GET /onchain/networks/solana/new_pools` — discovery: the newest Solana pools, with price, FDV, liquidity, volume and price changes. This is what `scout` screens.
- `GET /coins/solana/contract/{mint}` — full market record for a token by mint (price, market cap, FDV, volume, 24h/7d moves, 24h range, rank). Used by `memo` and `watch`.
- `GET /coins/markets` — market snapshots, used as a fallback when the contract endpoint has no mapping for a mint, and for SOL's 24h change.
- `GET /simple/price` — watchlist price checks.
- `GET /coins/{id}/market_chart` — 7-day prices for the brief's SOL sparkline.
- `GET /search` — ticker → coin resolution.

**Keyed endpoints (with `COINGECKO_API_KEY`):**

- `GET /onchain/networks/solana/tokens/{mint}` and `.../tokens/{mint}/pools` — onchain token detail and top pool.
- `GET /onchain/networks/solana/token_holders/{mint}` — top-holder shares.
- `GET /onchain/networks/trending_pools` — trending Solana pools.

Without a key these calls return 401 and the agent degrades gracefully to the
keyless data plus Solana RPC. Every registered hackathon builder gets a free
CoinGecko Analyst key until 31 Dec 2026 (claim it on the track page before
12 Dec) — with it, the agent uses the full onchain suite.

Rate limits are respected: a minimum gap between calls and retry with backoff
on 429.

## How Solana is used

Solana integration is onchain data, read straight from the chain — not from a
listing:

- **Mint security** — the agent fetches the mint account over JSON-RPC and
  parses the SPL Token layout itself: mint authority (renounced or still
  live), freeze authority, supply and decimals. A live mint authority is one
  of the strongest risk signals in the score.
- **Holder concentration** — `getTokenLargestAccounts` gives the top-10
  holders' share of supply, a second risk signal.
- **Token supply** — `getTokenSupply`, cross-checked against the mint account.
- **Swap price check** — the Jupiter Swap API v2 (`GET /order`, free keyless)
  returns a real route for a planned swap; the agent compares it with
  CoinGecko's market price and flags gaps beyond 2% or price impact above 1%.

No wallet is connected and no transaction is ever signed or sent. The agent
reads the chain and quotes; a human decides whether to act.

## How the verdict works

Deterministic, documented rules in `src/scoring.ts` — the same inputs always
give the same verdict:

- Liquidity under $5k, or 24h volume under 5% of liquidity: heavy penalties.
- Mint authority still live: −20. Freeze authority still live: −10.
- Top-10 holders over 60% of supply: −15.
- Verdicts: **PASS** (≥65), **WATCH** (40–64), **AVOID** (<40).

The optional LLM (OpenAI or Anthropic key) only drafts the memo's analyst-take
paragraph, from the same grounded facts, and is told to use only those
numbers. The verdict and score never come from the LLM. Without a key, a
deterministic template writes the take instead.

## Screenshots

Real output from live runs on 5 Dec 2026 (SOL ~$57, market down double digits
that day — the memos show it).

![Scout brief](screenshots/01-scout-brief.png)
*`npm run scout` — six brand-new Solana pools, all screened AVOID: ~$1k
liquidity and almost no trading. The agent says no, with reasons.*

![BONK memo](screenshots/02-memo-bonk.png)
*`npm run memo -- BONK` — PASS 85/100: $155M market cap, mint renounced, no
freeze authority.*

![Watch](screenshots/03-watch.png)
*`npm run watch` — repeat run, no fresh moves, no alerts. State persists
between runs.*

![RAY memo](screenshots/04-memo-ray.png)
*`npm run memo -- RAY` — PASS 70/100, resolved via the markets fallback
(CoinGecko's contract endpoint has no mapping for the RAY mint).*

Example outputs are also in `examples/` (memo-BONK.md, memo-RAY.md,
scout-brief.md, scout-brief.html).

## Known limits

- The public Solana RPC rate-limits `getTokenLargestAccounts` hard, so holder
  concentration often shows as unavailable in keyless mode. With a CoinGecko
  API key the agent uses the holders endpoint instead.
- CoinGecko's free tier omits the 24h change from `simple/price`
  intermittently; the agent falls back to the markets endpoint.
- `simple/price` and the contract endpoint sometimes have no mapping for a
  mint (e.g. RAY); the agent falls back to the coin-id markets endpoint.

## Project structure

```
src/
  cli.ts        commands: scout, memo, watch, quote, demo
  coingecko.ts  CoinGecko client (key-optional, rate-limited, degrades gracefully)
  solana.ts     raw Solana JSON-RPC: mint parsing, supply, largest holders
  jupiter.ts    swap quote + price check vs CoinGecko market price
  scoring.ts    deterministic risk rules
  memo.ts       due-diligence memo renderer
  report.ts     self-contained HTML brief renderer
  llm.ts        optional LLM analyst take (OpenAI/Anthropic, or template)
  state.ts      watchlist state persistence
  config.ts     env + watchlist config, formatting helpers
config/watchlist.json   default watchlist (SOL, JUP, BONK, RAY)
examples/       real outputs from live runs on 5 Dec 2026
screenshots/    terminal captures of the same runs
```

## Attribution

Market data: [CoinGecko API](https://www.coingecko.com/en/api) — prices and
pool data shown by this agent are attributed to CoinGecko wherever displayed.
Onchain data: Solana mainnet RPC. Swap quotes: Jupiter Aggregator.

## License

MIT. Not financial advice — this agent screens and reports; it does not
recommend buying or selling anything.
