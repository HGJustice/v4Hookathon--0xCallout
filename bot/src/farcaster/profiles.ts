import { getEnv } from "../lib/env.js";

const NEYNAR_BULK_BY_ADDRESS_URL =
  "https://api.neynar.com/v2/farcaster/user/bulk-by-address";

export function shortAddress(address: string): string {
  if (address.length < 10) return address;
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

/**
 * Resolves an Ethereum address to a `@username` via Neynar if linked to a Farcaster account.
 * Falls back to shortened `0x1234...abcd` on miss or error so announcements never fail.
 */
export async function formatParticipant(
  address: string,
  apiKey?: string,
): Promise<string> {
  const key = apiKey ?? getEnv().NEYNAR_API_KEY;
  const normalized = address.toLowerCase();
  try {
    const url = `${NEYNAR_BULK_BY_ADDRESS_URL}?addresses=${encodeURIComponent(normalized)}`;
    const res = await fetch(url, {
      headers: { "x-api-key": key },
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return shortAddress(address);

    const body = (await res.json()) as Record<string, { username?: string }[]>;
    const username = body[normalized]?.[0]?.username;
    return username ? `@${username}` : shortAddress(address);
  } catch {
    return shortAddress(address);
  }
}
