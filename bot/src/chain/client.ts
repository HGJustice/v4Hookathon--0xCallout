import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  type Chain,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { arbitrumSepolia, foundry } from "viem/chains";
import { getEnv } from "../lib/env.js";

function resolveChain(chainId: number, rpcUrl: string): Chain {
  if (chainId === arbitrumSepolia.id) return arbitrumSepolia;
  if (chainId === foundry.id) return foundry;
  return defineChain({
    id: chainId,
    name: `chain-${chainId}`,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
  });
}

let cachedPublicClient: PublicClient | null = null;
let cachedWalletClient: WalletClient | null = null;
let cachedAccount: PrivateKeyAccount | null = null;

export function getBotAccount(): PrivateKeyAccount {
  if (!cachedAccount) {
    cachedAccount = privateKeyToAccount(getEnv().BOT_PRIVATE_KEY as Hex);
  }
  return cachedAccount;
}

export function getPublicClient(): PublicClient {
  if (!cachedPublicClient) {
    const env = getEnv();
    cachedPublicClient = createPublicClient({
      chain: resolveChain(env.CHAIN_ID, env.RPC_URL),
      transport: http(env.RPC_URL),
    });
  }
  return cachedPublicClient;
}

export function getWalletClient(): WalletClient {
  if (!cachedWalletClient) {
    const env = getEnv();
    cachedWalletClient = createWalletClient({
      account: getBotAccount(),
      chain: resolveChain(env.CHAIN_ID, env.RPC_URL),
      transport: http(env.RPC_URL),
    });
  }
  return cachedWalletClient;
}
