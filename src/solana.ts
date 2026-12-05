// Solana onchain truth, straight from the chain — no API key needed.
// Uses plain JSON-RPC over fetch (no web3.js dependency) against the public
// mainnet RPC. Every call retries on 429 with backoff; if a call still fails
// the field is reported as unavailable, never guessed.
//
// Mint account layout (SPL Token, 82 bytes):
//   mint_authority: option (4 bytes) + pubkey (32)
//   supply:         u64 (8)
//   decimals:       u8 (1)
//   is_initialized: u8 (1)
//   freeze_authority: option (4 bytes) + pubkey (32)
import { sleep } from "./config.js";

export const WRAPPED_SOL = "So11111111111111111111111111111111111111112";

export interface MintSecurity {
  mint: string;
  /** null = renounced (no mint authority). "unavailable" = RPC call failed. */
  mintAuthority: string | null | "unavailable";
  /** null = no freeze authority. "unavailable" = RPC call failed. */
  freezeAuthority: string | null | "unavailable";
  supply: number | null;
  decimals: number | null;
  exists: boolean;
}

export interface HolderShare {
  address: string;
  /** Share of total supply, percent. */
  pct: number;
}

const RPC_URLS = [
  "https://api.mainnet-beta.solana.com",
  "https://solana-rpc.publicnode.com",
];

export class SolanaRpc {
  private urlIndex = 0;

  private async rpc<T>(method: string, params: unknown[]): Promise<T | null> {
    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const url = RPC_URLS[this.urlIndex % RPC_URLS.length];
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
          signal: AbortSignal.timeout(20_000),
        });
        if (res.status === 429) {
          // Rate-limited: rotate to the next RPC endpoint and back off.
          this.urlIndex++;
          await sleep(1500 * (attempt + 1));
          continue;
        }
        if (!res.ok) throw new Error(`RPC HTTP ${res.status}`);
        const json = (await res.json()) as any;
        if (json.error) {
          // 429-style errors come back in the body on the public endpoint.
          if (String(json.error.message ?? "").includes("Too many requests")) {
            this.urlIndex++;
            await sleep(1500 * (attempt + 1));
            continue;
          }
          return null;
        }
        return (json.result ?? null) as T;
      } catch (e) {
        lastErr = e;
        // Try the next RPC endpoint on network errors.
        this.urlIndex++;
        await sleep(1000 * (attempt + 1));
      }
    }
    void lastErr;
    return null;
  }

  /** Mint authority, freeze authority, supply and decimals for a token mint. */
  async mintSecurity(mint: string): Promise<MintSecurity> {
    const empty: MintSecurity = {
      mint,
      mintAuthority: "unavailable",
      freezeAuthority: "unavailable",
      supply: null,
      decimals: null,
      exists: false,
    };
    const acc = await this.rpc<{ value: { data: [string, string] } | null }>(
      "getAccountInfo",
      [mint, { encoding: "base64" }],
    );
    if (!acc?.value?.data?.[0]) return empty;
    const buf = Buffer.from(acc.value.data[0], "base64");
    if (buf.length < 82) return empty;
    const readPubkey = (offset: number): string | null => {
      const flag = buf.readUInt32LE(offset);
      if (flag === 0) return null;
      return buf.subarray(offset + 4, offset + 36).toString("hex");
    };
    const supplyRaw = buf.readBigUInt64LE(36);
    const decimals = buf.readUInt8(44);
    const supply = decimals <= 18 ? Number(supplyRaw) / 10 ** decimals : null;
    return {
      mint,
      mintAuthority: readPubkey(0),
      freezeAuthority: readPubkey(46),
      supply,
      decimals,
      exists: true,
    };
  }

  /** Total supply of a token (UI units). */
  async tokenSupply(mint: string): Promise<number | null> {
    const r = await this.rpc<{ value: { uiAmount: number | null } }>(
      "getTokenSupply",
      [mint],
    );
    return r?.value?.uiAmount ?? null;
  }

  /** Largest token accounts with their share of supply (top 10).
   * Pass the supply (from mintSecurity) to avoid an extra RPC call. */
  async largestHolders(mint: string, supply?: number | null): Promise<HolderShare[] | null> {
    const total = supply ?? (await this.tokenSupply(mint));
    const r = await this.rpc<{
      value: { address: string; uiAmount: number }[];
    }>("getTokenLargestAccounts", [mint]);
    if (!r?.value || !total) return null;
    return r.value.slice(0, 10).map((h) => ({
      address: h.address,
      pct: (h.uiAmount / total) * 100,
    }));
  }
}
