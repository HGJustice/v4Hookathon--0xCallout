import { getAbiItem, type Address, type PublicClient } from "viem";
import { getEnv } from "../lib/env.js";
import { getCheckpoint, setCheckpoint } from "./checkpoint.js";
import { getPublicClient } from "./client.js";
import {
  createFactoryEventHandlers,
  createProdEventDeps,
  type EventHandlerDeps,
} from "./event-handlers.js";
import { marketplaceFactoryAbi } from "./factory-abi.js";

const MAX_BLOCK_RANGE = 500n;
const POLL_INTERVAL_MS = 5_000;
const LOCAL_ANVIL_CHAIN_ID = 31337;

const watchedEvents = [
  getAbiItem({ abi: marketplaceFactoryAbi, name: "EscrowMarketAccepted" }),
  getAbiItem({ abi: marketplaceFactoryAbi, name: "MarketCreated" }),
  getAbiItem({ abi: marketplaceFactoryAbi, name: "OutcomeProposed" }),
  getAbiItem({ abi: marketplaceFactoryAbi, name: "OutcomeDisputed" }),
] as const;

export type WatcherOptions = {
  publicClient: PublicClient;
  factoryAddress: Address;
  confirmations: bigint;
  eventDeps: EventHandlerDeps;
  getCheckpoint?: () => Promise<bigint | null>;
  setCheckpoint?: (nextBlock: bigint) => Promise<void>;
  initialFromBlock?: bigint;
};

export function createFactoryWatcher(options: WatcherOptions) {
  const readCheckpoint = options.getCheckpoint ?? getCheckpoint;
  const writeCheckpoint = options.setCheckpoint ?? setCheckpoint;
  const handlers = createFactoryEventHandlers(options.eventDeps);

  async function scanOnce(): Promise<void> {
    const head = await options.publicClient.getBlockNumber({ cacheTime: 0 });
    const safeHead = head >= options.confirmations ? head - options.confirmations : 0n;

    const stored = await readCheckpoint();
    if (stored === null) {
      const startBlock = options.initialFromBlock ?? safeHead + 1n;
      await writeCheckpoint(startBlock);
      if (startBlock > safeHead) {
        await handlers.checkResolvedMarkets();
        return;
      }
    }

    let from = (await readCheckpoint()) ?? safeHead + 1n;

    while (from <= safeHead) {
      const windowEnd = from + MAX_BLOCK_RANGE - 1n;
      const to = windowEnd < safeHead ? windowEnd : safeHead;

      const logs = await options.publicClient.getLogs({
        address: options.factoryAddress,
        events: [...watchedEvents],
        fromBlock: from,
        toBlock: to,
      });

      logs.sort((a, b) => {
        const blockDiff = (a.blockNumber ?? 0n) - (b.blockNumber ?? 0n);
        if (blockDiff !== 0n) return blockDiff < 0n ? -1 : 1;
        return (a.logIndex ?? 0) - (b.logIndex ?? 0);
      });

      for (const log of logs) {
        switch (log.eventName) {
          case "EscrowMarketAccepted":
            await handlers.onEscrowAccepted();
            break;
          case "MarketCreated":
            await handlers.onMarketCreated({
              marketplaceID: log.args.marketplaceID!,
              title: log.args.title!,
              initializer: log.args.initializer!,
            });
            break;
          case "OutcomeProposed":
            await handlers.onOutcomeProposed({
              marketplaceID: log.args.marketplaceID!,
              proposedOutcome: Number(log.args.proposedOutcome!),
              user: log.args.user!,
            });
            break;
          case "OutcomeDisputed":
            await handlers.onOutcomeDisputed({
              marketplaceID: log.args.marketplaceID!,
              disputedOutcome: Number(log.args.disputedOutcome!),
              user: log.args.user!,
            });
            break;
        }
      }

      await writeCheckpoint(to + 1n);
      from = to + 1n;
    }

    await handlers.checkResolvedMarkets();
  }

  return { scanOnce };
}

export function startFactoryWatcher(): () => void {
  const env = getEnv();
  const factoryAddress = env.FACTORY_ADDRESS as Address;
  const confirmations = env.CHAIN_ID === LOCAL_ANVIL_CHAIN_ID ? 0n : 2n;
  const publicClient = getPublicClient();

  const watcher = createFactoryWatcher({
    publicClient,
    factoryAddress,
    confirmations,
    eventDeps: createProdEventDeps({
      publicClient,
      factoryAddress,
      appUrl: env.APP_URL,
    }),
  });

  let running = false;
  const tick = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      await watcher.scanOnce();
    } catch (error) {
      console.error("factory watcher failed", error);
    } finally {
      running = false;
    }
  };

  void tick();
  const timer = setInterval(() => void tick(), POLL_INTERVAL_MS);
  return () => clearInterval(timer);
}
