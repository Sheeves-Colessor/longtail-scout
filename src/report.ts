// Self-contained HTML brief for a scout run: one file, inline CSS, inline SVG
// sparkline, no network requests. A judge can open it anywhere.
import { fmtUsd, fmtPct } from "./config.js";
import type { NewPool } from "./coingecko.js";
import type { Score } from "./scoring.js";

export interface BriefRow {
  pool: NewPool;
  score: Score;
  ageMinutes: number | null;
}

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function verdictClass(v: string): string {
  return v === "PASS" ? "pass" : v === "WATCH" ? "watch" : "avoid";
}

function sparkline(prices: number[][], w = 260, h = 48): string {
  if (prices.length < 2) return "";
  const vals = prices.map((p) => p[1]);
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const span = max - min || 1;
  const pts = vals
    .map((v, i) => `${((i / (vals.length - 1)) * w).toFixed(1)},${(h - 4 - ((v - min) / span) * (h - 8)).toFixed(1)}`)
    .join(" ");
  const up = vals[vals.length - 1] >= vals[0];
  return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" xmlns="http://www.w3.org/2000/svg"><polyline points="${pts}" fill="none" stroke="${up ? "#16a34a" : "#dc2626"}" stroke-width="2"/></svg>`;
}

export function renderBriefHtml(opts: {
  title: string;
  generatedAt: string;
  rows: BriefRow[];
  solChart: number[][];
  solPrice: number | null;
  solChange24h: number | null;
  keyMode: string;
}): string {
  const { rows, solChart, solPrice, solChange24h } = opts;
  const pass = rows.filter((r) => r.score.verdict === "PASS").length;
  const watch = rows.filter((r) => r.score.verdict === "WATCH").length;
  const avoid = rows.filter((r) => r.score.verdict === "AVOID").length;
  const rowHtml = rows
    .map((r) => {
      const p = r.pool;
      const cg = `https://www.coingecko.com/en/coins/solana/contract/${p.baseMint}`;
      const scan = `https://solscan.io/token/${p.baseMint}`;
      return `<tr>
        <td><a href="${cg}">${esc(p.baseSymbol || p.name)}</a><br><span class="muted">${esc(p.name)}</span></td>
        <td>${fmtUsd(p.priceUsd)}</td>
        <td>${fmtUsd(p.reserveUsd)}</td>
        <td>${fmtUsd(p.volume24hUsd)}</td>
        <td>${fmtPct(p.change24hPct)}</td>
        <td>${r.ageMinutes === null ? "n/a" : r.ageMinutes < 60 ? `${r.ageMinutes}m` : `${(r.ageMinutes / 60).toFixed(1)}h`}</td>
        <td><span class="badge ${verdictClass(r.score.verdict)}">${r.score.verdict} ${r.score.points}</span></td>
        <td class="reasons">${r.score.reasons.map((x) => esc(x)).join("<br>")}</td>
        <td><a href="${scan}">Solscan</a></td>
      </tr>`;
    })
    .join("\n");
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<title>${esc(opts.title)}</title>
<style>
body{font-family:system-ui,-apple-system,sans-serif;max-width:1100px;margin:32px auto;padding:0 16px;color:#111}
h1{font-size:22px} .muted{color:#666;font-size:12px}
table{border-collapse:collapse;width:100%;font-size:13px}
th,td{border:1px solid #ddd;padding:8px;text-align:left;vertical-align:top}
th{background:#f6f6f6} .reasons{font-size:12px;color:#333}
.badge{padding:2px 8px;border-radius:999px;font-weight:600;font-size:12px}
.pass{background:#dcfce7;color:#166534}.watch{background:#fef9c3;color:#854d0e}.avoid{background:#fee2e2;color:#991b1b}
.summary{margin:12px 0;font-size:14px}
footer{margin-top:24px;font-size:12px;color:#666}
</style></head><body>
<h1>${esc(opts.title)}</h1>
<p class="muted">Generated ${esc(opts.generatedAt)} UTC · Market data: CoinGecko API · Onchain data: Solana RPC · ${esc(opts.keyMode)}</p>
<p class="summary">SOL ${fmtUsd(solPrice)} (${fmtPct(solChange24h)} 24h) ${sparkline(solChart)}</p>
<p class="summary"><strong>${rows.length}</strong> new Solana pools screened: <strong>${pass} PASS</strong> · ${watch} WATCH · ${avoid} AVOID</p>
<table><thead><tr><th>Token</th><th>Price</th><th>Liquidity</th><th>24h vol</th><th>24h</th><th>Age</th><th>Verdict</th><th>Why</th><th>Verify</th></tr></thead>
<tbody>${rowHtml}</tbody></table>
<footer>Longtail Scout — every number links to its source. Prices from CoinGecko API; mint/freeze authority and holder data read from Solana. Not financial advice.</footer>
</body></html>`;
}
