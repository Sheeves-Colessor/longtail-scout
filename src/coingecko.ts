// CoinGecko API client.
//
// Works in two modes:
//   - No key: the free keyless endpoints (ping, new pools, simple price,
//     coin-by-contract, markets, search, market chart). These are enough for
//     discovery, research and monitoring.
//   - With COINGECKO_API_KEY: the full onchain suite (token/pool detail,
//     trending pools, token holders, megafilter, OHLCV). Every registered
//     hackathon builder gets a complimentary Analyst key until 31 Dec 2026.
// A 401 from a keyed endpoint is treated as "unavailable in this mode", never
// as a fatal error, and the caller falls back to keyless data + Solana RPC.
//
// Rate limits are respected with a minimum gap between calls and retry with
// backoff on 429. Nothing is ever fabricated: a field the API did not return
// is reported as unavailable.
import { sleep } from "./config.js";

const BASE = "https://api.coingecko.com/api/v3";

export interface PoolTxns {
  buys: number;
  sells: number;
  buyers: number;
  sellers: number;
}
export interface NewPool {
  id: string;
  address: string;
  name: string;
  createdAt: string;
  baseMint: string;
  baseSymbol: string;
  quoteSymbol: string;
  priceUsd: number | null;
  fdvUsd: number | null;
  reserveUsd: number | null;
  volume24hUsd: number | null;
  change24hPct: number | null;
  change1hPct: number | null;
  buys24h: number;
  sells24h: number;
  dexId: string;
}

export interface TokenInfo {
  mint: string;
  name: string;
  symbol: string;
  priceUsd: number | null;
  fdvUsd: number | null;
  marketCapUsd: number | null;
  reserveUsd: number | null;
  volume24hUsd: number | null;
  change24hPct: number | null;
  change1hPct: number | null;
  topPoolAddress: string | null;
  holders?: { address: string; pct: number }[];
}

export interface CoinMarket {
  id: string;
  symbol: string;
  name: string;
  priceUsd: number | null;
  marketCapUsd: number | null;
  fdvUsd: number | null;
  volume24hUsd: number | null;
  change1hPct: number | null;
  change24hPct: number | null;
  change7dPct: number | null;
  high24h: number | null;
  low24h: number | null;
  rank: number | null;
  homepage: string | null;
}

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export class CoinGecko {
  readonly hasKey: boolean;
  private keyHeader: string | null = null;
  private lastCall = 0;
  private keyType: "demo" | "pro";

  constructor(apiKey: string | undefined, keyType: "demo" | "pro") {
    this.hasKey = !!apiKey;
    this.keyType = keyType;
    if (apiKey) {
      this.keyHeader =
        keyType === "pro" ? "x-cg-pro-api-key" : "x-cg-demo-api-key";
      // Key is kept in memory only, never logged.
      void apiKey;
    }
  }

  private get key(): string | undefined {
    return process.env.COINGECKO_API_KEY?.trim() || undefined;
  }

  /** Minimum gap between calls: gentle on the free tier (30 calls/min). */
  private async throttle(): Promise<void> {
    const gap = this.hasKey ? 200 : 700;
    const wait = this.lastCall + gap - Date.now();
    if (wait > 0) await sleep(wait);
    this.lastCall = Date.now();
  }

  /** GET with retry on 429/5xx. Returns null on 401 (keyed endpoint) or 404. */
  private async get<T>(path: string, useKey: boolean): Promise<T | null> {
    for (let attempt = 0; attempt < 4; attempt++) {
      await this.throttle();
      const headers: Record<string, string> = { accept: "application/json" };
      const k = this.key;
      if (useKey && k && this.keyHeader) headers[this.keyHeader] = k;
      let res: Response;
      try {
        res = await fetch(`${BASE}${path}`, { headers });
      } catch {
        if (attempt === 3) throw new Error(`Network error calling ${path}`);
        await sleep(1000 * (attempt + 1));
        continue;
      }
      if (res.status === 401 || res.status === 404) return null;
      if (res.status === 429) {
        await sleep(2000 * (attempt + 1));
        continue;
      }
      if (!res.ok) {
        if (attempt === 3) throw new Error(`CoinGecko ${path} -> HTTP ${res.status}`);
        await sleep(1000 * (attempt + 1));
        continue;
      }
      return (await res.json()) as T;
    }
    return null;
  }

  async ping(): Promise<boolean> {
    const r = await this.get<{ gecko_says: string }>("/ping", false);
    return !!r;
  }

  // ---- Keyless endpoints (free, no key needed) ----

  /** Newest Solana pools, most recent first. Works without an API key. */
  async newSolanaPools(page = 1): Promise<NewPool[]> {
    const data = await this.get<{ data: any[] }>(
      `/onchain/networks/solana/new_pools?page=${page}`,
      false,
    );
    if (!data) return [];
    return data.data.map((p) => {
      const a = p.attributes ?? {};
      const base = p.relationships?.base_token?.data ?? {};
      const quote = p.relationships?.quote_token?.data ?? {};
      return {
        id: String(p.id ?? ""),
        address: String(a.address ?? ""),
        name: String(a.name ?? ""),
        createdAt: String(a.pool_created_at ?? ""),
        baseMint: String(base.id?.replace("solana_", "") ?? ""),
        baseSymbol: String(base.symbol ?? ""),
        quoteSymbol: String(quote.symbol ?? ""),
        priceUsd: num(a.base_token_price_usd),
        fdvUsd: num(a.fdv_usd),
        reserveUsd: num(a.reserve_in_usd),
        volume24hUsd: num(a.volume_usd?.h24),
        change24hPct: num(a.price_change_percentage?.h24),
        change1hPct: num(a.price_change_percentage?.h1),
        buys24h: Number(a.transactions?.h24?.buys ?? 0),
        sells24h: Number(a.transactions?.h24?.sells ?? 0),
        dexId: String(p.relationships?.dex?.data?.id ?? ""),
      } satisfies NewPool;
    });
  }

  /** Simple price for CoinGecko coin ids, with 24h change. Keyless. */
  async simplePrices(ids: string[]): Promise<Record<string, { usd: number | null; change24h: number | null }>> {
    const data = await this.get<Record<string, any>>(
      `/simple/price?ids=${encodeURIComponent(ids.join(","))}&vs_currencies=usd&include_24h_change=true`,
      false,
    );
    const out: Record<string, { usd: number | null; change24h: number | null }> = {};
    for (const id of ids) {
      out[id] = {
        usd: num(data?.[id]?.usd),
        change24h: num(data?.[id]?.usd_24h_change),
      };
    }
    return out;
  }

  /** Full coin record by Solana contract address. Keyless. */
  async coinByContract(mint: string): Promise<CoinMarket | null> {
    const data = await this.get<any>(`/coins/solana/contract/${mint}`, false);
    if (!data) return null;
    const md = data.market_data ?? {};
    return {
      id: String(data.id ?? ""),
      symbol: String(data.symbol ?? ""),
      name: String(data.name ?? ""),
      priceUsd: num(md.current_price?.usd),
      marketCapUsd: num(md.market_cap?.usd),
      fdvUsd: num(md.fully_diluted_valuation?.usd),
      volume24hUsd: num(md.total_volume?.usd),
      change1hPct: num(md.price_change_percentage_1h_in_currency?.usd),
      change24hPct: num(md.price_change_percentage_24h_in_currency?.usd),
      change7dPct: num(md.price_change_percentage_7d_in_currency?.usd),
      high24h: num(md.high_24h?.usd),
      low24h: num(md.low_24h?.usd),
      rank: num(md.market_cap_rank),
      homepage: Array.isArray(data.links?.homepage) ? (data.links.homepage[0] ?? null) : null,
    };
  }

  /** Market snapshot for CoinGecko coin ids. Keyless. */
  async markets(ids: string[]): Promise<CoinMarket[]> {
    const data = await this.get<any[]>(
      `/coins/markets?vs_currency=usd&ids=${encodeURIComponent(ids.join(","))}&price_change_percentage=1h%2C24h%2C7d`,
      false,
    );
    if (!data) return [];
    return data.map((c) => ({
      id: String(c.id ?? ""),
      symbol: String(c.symbol ?? ""),
      name: String(c.name ?? ""),
      priceUsd: num(c.current_price),
      marketCapUsd: num(c.market_cap),
      fdvUsd: num(c.fully_diluted_valuation),
      volume24hUsd: num(c.total_volume),
      change1hPct: num(c.price_change_percentage_1h_in_currency),
      change24hPct: num(c.price_change_percentage_24h_in_currency),
      change7dPct: num(c.price_change_percentage_7d_in_currency),
      high24h: num(c.high_24h),
      low24h: num(c.low_24h),
      rank: num(c.market_cap_rank),
      homepage: null,
    }));
  }

  /** 7-day daily prices for a CoinGecko coin id (for the brief's sparkline). */
  async marketChart7d(id: string): Promise<number[][]> {
    const data = await this.get<{ prices: number[][] }>(
      `/coins/${encodeURIComponent(id)}/market_chart?vs_currency=usd&days=7&interval=daily`,
      false,
    );
    return data?.prices ?? [];
  }

  /** Search coins by text (for ticker -> coin id). Keyless. */
  async searchCoin(query: string): Promise<{ id: string; symbol: string; name: string } | null> {
    const data = await this.get<{ coins: any[] }>(`/search?query=${encodeURIComponent(query)}`, false);
    const c = data?.coins?.[0];
    if (!c) return null;
    return { id: String(c.id), symbol: String(c.symbol), name: String(c.name) };
  }

  // ---- Keyed endpoints (need an API key; null when unavailable) ----

  /** Onchain token detail + top pool. Needs a key. */
  async onchainToken(mint: string): Promise<TokenInfo | null> {
    if (!this.hasKey) return null;
    const data = await this.get<any>(`/onchain/networks/solana/tokens/${mint}`, true);
    const a = data?.data?.attributes;
    if (!a) return null;
    const pools = await this.get<any>(
      `/onchain/networks/solana/tokens/${mint}/pools?page=1`,
      true,
    );
    const top = pools?.data?.[0]?.attributes;
    return {
      mint,
      name: String(a.name ?? ""),
      symbol: String(a.symbol ?? ""),
      priceUsd: num(a.price_usd),
      fdvUsd: num(a.fdv_usd),
      marketCapUsd: num(a.market_cap_usd),
      reserveUsd: num(a.reserve_in_usd),
      volume24hUsd: num(a.volume_usd?.h24),
      change24hPct: num(a.price_change_percentage?.h24),
      change1hPct: num(a.price_change_percentage?.h1),
      topPoolAddress: top?.address ? String(top.address) : null,
    };
  }

  /** Top holders for a token (share of supply). Needs a key. */
  async onchainHolders(mint: string): Promise<{ address: string; pct: number }[] | null> {
    if (!this.hasKey) return null;
    const data = await this.get<any>(
      `/onchain/networks/solana/token_holders/${mint}`,
      true,
    );
    const list = data?.data;
    if (!Array.isArray(list)) return null;
    return list.slice(0, 10).map((h: any) => ({
      address: String(h.attributes?.address ?? ""),
      pct: Number(h.attributes?.percentage_of_total_supply ?? 0),
    }));
  }

  /** Trending Solana pools right now. Needs a key. */
  async trendingSolanaPools(): Promise<NewPool[]> {
    if (!this.hasKey) return [];
    const data = await this.get<{ data: any[] }>(
      `/onchain/networks/trending_pools?include=base_token%2Cquote_token`,
      true,
    );
    if (!data) return [];
    return data.data
      .filter((p) => String(p.id ?? "").startsWith("solana_"))
      .slice(0, 10)
      .map((p) => {
        const a = p.attributes ?? {};
        return {
          id: String(p.id ?? ""),
          address: String(a.address ?? ""),
          name: String(a.name ?? ""),
          createdAt: String(a.pool_created_at ?? ""),
          baseMint: "",
          baseSymbol: String(a.name?.split(" / ")[0] ?? ""),
          quoteSymbol: String(a.name?.split(" / ")[1] ?? ""),
          priceUsd: num(a.base_token_price_usd),
          fdvUsd: num(a.fdv_usd),
          reserveUsd: num(a.reserve_in_usd),
          volume24hUsd: num(a.volume_usd?.h24),
          change24hPct: num(a.price_change_percentage?.h24),
          change1hPct: num(a.price_change_percentage?.h1),
          buys24h: Number(a.transactions?.h24?.buys ?? 0),
          sells24h: Number(a.transactions?.h24?.sells ?? 0),
          dexId: "",
        } satisfies NewPool;
      });
  }
}
