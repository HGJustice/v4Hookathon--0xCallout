import { createConfig } from "@privy-io/wagmi";
import { http } from "wagmi";
import { appChain } from "./chain";

/** Optional dedicated RPC for appChain; falls back to the chain's public endpoint. */
const rpcUrl = process.env.NEXT_PUBLIC_RPC_URL || undefined;

// A stalled RPC must fail into the page's retry UI instead of leaving a query loading
// forever. Reads get one retry from TanStack Query; the transport itself stays single-shot
// so a failed endpoint is surfaced promptly.
export const RPC_REQUEST_TIMEOUT_MS = 8_000;
export const RPC_TRANSPORT_RETRY_COUNT = 0;

// The app used to run on Base Sepolia with NEXT_PUBLIC_BASE_SEPOLIA_RPC_URL. That variable is
// now ignored, so say so rather than silently falling back to the public endpoint.
if (process.env.NEXT_PUBLIC_BASE_SEPOLIA_RPC_URL) {
  console.warn(
    `NEXT_PUBLIC_BASE_SEPOLIA_RPC_URL is no longer used. Set NEXT_PUBLIC_RPC_URL to an ${appChain.name} RPC instead.`,
  );
}

// Privy decides which wallet is connected (embedded or external) and keeps wagmi in
// sync; the app reads state and sends transactions with ordinary wagmi hooks.
export const wagmiConfig = createConfig({
  chains: [appChain],
  transports: {
    [appChain.id]: http(rpcUrl, {
      timeout: RPC_REQUEST_TIMEOUT_MS,
      retryCount: RPC_TRANSPORT_RETRY_COUNT,
    }),
  },
  ssr: true,
});

declare module "wagmi" {
  interface Register {
    config: typeof wagmiConfig;
  }
}
