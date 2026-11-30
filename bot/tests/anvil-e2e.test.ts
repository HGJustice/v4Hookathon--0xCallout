import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  createPublicClient,
  createWalletClient,
  encodeDeployData,
  getContractAddress,
  http,
  parseAbi,
  parseEther,
  toHex,
  type Abi,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { createEscrowService } from "../src/chain/escrow.js";
import { createProdEventDeps } from "../src/chain/event-handlers.js";
import { marketplaceFactoryAbi } from "../src/chain/factory-abi.js";
import { createFactoryWatcher } from "../src/chain/watcher.js";
import { notifyOnce } from "../src/db/notification.js";
import { createMentionHandler } from "../src/webhook/handle-mention.js";
import {
  createInMemoryDebateStore,
  createInMemoryNotificationStore,
} from "./helpers/in-memory-stores.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONTRACTS_OUT = path.resolve(__dirname, "../../contracts/out");

const CREATE2_PROXY = "0x4e59b44847b379578588920cA78FbF26c0B4956C" as const;
// CalloutHook flags from Hooks.sol:
// BEFORE_ADD_LIQUIDITY (1<<11) | BEFORE_SWAP (1<<7) | BEFORE_SWAP_RETURNS_DELTA (1<<3)
const HOOK_MASK = (1n << 14n) - 1n;
const EXPECTED_HOOK_FLAGS = (1n << 11n) | (1n << 7n) | (1n << 3n);

// Default Anvil deterministic accounts
const DEPLOYER_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const;
const BOT_KEY =
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const;
const USER1_KEY =
  "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a" as const;
const USER2_KEY =
  "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6" as const;

type FoundryArtifact = {
  abi: Abi;
  bytecode: { object: Hex };
};

function loadArtifact(solFile: string, contractName: string): FoundryArtifact {
  const filePath = path.join(CONTRACTS_OUT, solFile, `${contractName}.json`);
  return JSON.parse(readFileSync(filePath, "utf8")) as FoundryArtifact;
}

function findAnvilBinary(): string | null {
  if (process.env.ANVIL_BIN && existsSync(process.env.ANVIL_BIN)) {
    return process.env.ANVIL_BIN;
  }
  const foundryDefault = path.join(homedir(), ".foundry", "bin", "anvil");
  if (existsSync(foundryDefault)) {
    return foundryDefault;
  }
  return null;
}

async function startAnvil(port: number): Promise<{
  rpcUrl: string;
  stop: () => void;
} | null> {
  if (process.env.ANVIL_RPC_URL) {
    return { rpcUrl: process.env.ANVIL_RPC_URL, stop: () => {} };
  }

  const bin = findAnvilBinary();
  if (!bin) return null;

  let proc: ChildProcessWithoutNullStreams;
  try {
    proc = spawn(bin, ["--port", String(port), "--silent"], { stdio: "pipe" });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EPERM" || code === "EACCES" || code === "ENOENT") {
      return null;
    }
    throw error;
  }

  let spawnError: NodeJS.ErrnoException | null = null;
  proc.once("error", (err) => {
    spawnError = err as NodeJS.ErrnoException;
  });

  const rpcUrl = `http://127.0.0.1:${port}`;
  const client = createPublicClient({ chain: foundry, transport: http(rpcUrl) });

  for (let i = 0; i < 40; i++) {
    const err = spawnError as NodeJS.ErrnoException | null;
    if (err) {
      if (err.code === "EPERM" || err.code === "EACCES" || err.code === "ENOENT") {
        return null;
      }
      throw err;
    }
    try {
      await client.getBlockNumber();
      return {
        rpcUrl,
        stop: () => {
          proc.kill("SIGTERM");
        },
      };
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  proc.kill("SIGTERM");
  throw new Error("Anvil failed to become ready in time");
}

function mineCreate2Salt(initCode: Hex): { salt: Hex; address: Address } {
  for (let n = 0n; n < 200_000n; n++) {
    const salt = toHex(n, { size: 32 });
    const addr = getContractAddress({
      opcode: "CREATE2",
      from: CREATE2_PROXY,
      bytecode: initCode,
      salt,
    });
    if ((BigInt(addr) & HOOK_MASK) === EXPECTED_HOOK_FLAGS) {
      return { salt, address: addr };
    }
  }
  throw new Error("Failed to mine CalloutHook CREATE2 salt");
}

test("Anvil E2E: mention -> createEscrowMarket -> accept 1 -> accept 2 -> MarketCreated", async (t) => {
  const anvil = await startAnvil(18545);
  if (!anvil) {
    t.skip("Anvil binary not accessible in current environment");
    return;
  }

  try {
    const publicClient = createPublicClient({
      chain: foundry,
      transport: http(anvil.rpcUrl),
    });

    const deployerWallet = createWalletClient({
      account: privateKeyToAccount(DEPLOYER_KEY),
      chain: foundry,
      transport: http(anvil.rpcUrl),
    });
    const botWallet = createWalletClient({
      account: privateKeyToAccount(BOT_KEY),
      chain: foundry,
      transport: http(anvil.rpcUrl),
    });
    const user1Wallet = createWalletClient({
      account: privateKeyToAccount(USER1_KEY),
      chain: foundry,
      transport: http(anvil.rpcUrl),
    });
    const user2Wallet = createWalletClient({
      account: privateKeyToAccount(USER2_KEY),
      chain: foundry,
      transport: http(anvil.rpcUrl),
    });

    // 1. Deploy PoolManager
    const poolManagerArt = loadArtifact("PoolManager.sol", "PoolManager");
    const pmTx = await deployerWallet.deployContract({
      abi: poolManagerArt.abi,
      bytecode: poolManagerArt.bytecode.object,
      args: [deployerWallet.account.address],
    });
    const pmReceipt = await publicClient.waitForTransactionReceipt({ hash: pmTx });
    const poolManagerAddr = pmReceipt.contractAddress!;

    // 2. Deploy MarketplaceFactory with bot account
    const factoryArt = loadArtifact("MarketplaceFactory.sol", "MarketplaceFactory");
    const factoryTx = await deployerWallet.deployContract({
      abi: factoryArt.abi,
      bytecode: factoryArt.bytecode.object,
      args: [
        poolManagerAddr,
        deployerWallet.account.address,
        deployerWallet.account.address,
        botWallet.account.address,
      ],
    });
    const factoryReceipt = await publicClient.waitForTransactionReceipt({
      hash: factoryTx,
    });
    const factoryAddr = factoryReceipt.contractAddress!;

    // 3. Deploy CalloutHook via CREATE2 proxy with required flag bits and wire it
    const hookArt = loadArtifact("CalloutHook.sol", "CalloutHook");
    const hookInitCode = encodeDeployData({
      abi: hookArt.abi,
      bytecode: hookArt.bytecode.object,
      args: [poolManagerAddr, factoryAddr],
    });
    const { salt, address: hookAddr } = mineCreate2Salt(hookInitCode);
    const create2Tx = await deployerWallet.sendTransaction({
      to: CREATE2_PROXY,
      data: `${salt}${hookInitCode.slice(2)}` as Hex,
    });
    const create2Receipt = await publicClient.waitForTransactionReceipt({ hash: create2Tx });
    assert.equal(create2Receipt.status, "success", "CalloutHook CREATE2 failed");
    const hookCode = await publicClient.getCode({ address: hookAddr });
    assert.ok(hookCode && hookCode !== "0x", "CalloutHook code not deployed");

    const setHookTx = await deployerWallet.writeContract({
      address: factoryAddr,
      abi: parseAbi(["function setHookAddress(address _hookAddress) external"]),
      functionName: "setHookAddress",
      args: [hookAddr],
    });
    const setHookReceipt = await publicClient.waitForTransactionReceipt({ hash: setHookTx });
    assert.equal(setHookReceipt.status, "success", "setHookAddress failed");

    // 4. Wire bot services with in-memory DB & captured Farcaster replies
    const debateStore = createInMemoryDebateStore();
    const notificationStore = createInMemoryNotificationStore();
    const replies: string[] = [];
    let checkpoint: bigint | null = 0n;

    const replyToCast = async (_parent: string, text: string) => {
      replies.push(text);
      return `0xcast_${replies.length}`;
    };
    const wrappedNotify: typeof notifyOnce = (p) =>
      notifyOnce({ ...p, store: notificationStore });

    const escrowService = createEscrowService({
      publicClient,
      walletClient: botWallet,
      factoryAddress: factoryAddr,
    });

    const handleMention = createMentionHandler({
      botFid: 9999,
      appUrl: "http://localhost:3000",
      debateStore,
      createEscrow: escrowService.createEscrow,
      recoverEscrowFromTx: escrowService.recoverEscrowFromTx,
      replyToCast,
      notifyOnce: wrappedNotify,
    });

    const watcher = createFactoryWatcher({
      publicClient,
      factoryAddress: factoryAddr,
      confirmations: 0n,
      initialFromBlock: 0n,
      getCheckpoint: async () => checkpoint,
      setCheckpoint: async (b) => {
        checkpoint = b;
      },
      eventDeps: {
        ...createProdEventDeps({
          publicClient,
          factoryAddress: factoryAddr,
          appUrl: "http://localhost:3000",
        }),
        debateStore,
        replyToCast,
        formatParticipant: async (addr) => addr.slice(0, 8),
        notifyOnce: wrappedNotify,
      },
    });

    // 5. Simulate Farcaster mention webhook
    await handleMention({
      hash: "0xmention_1",
      text: "@0xcallout ETH closes above 10k by 2027-12-31 for 0.01 ETH",
      author: { fid: 42 },
      mentioned_profiles: [{ fid: 9999, username: "0xcallout" }],
    });

    assert.equal(debateStore.rows.length, 1);
    assert.equal(debateStore.rows[0]!.chainEscrowId, 1n);
    assert.equal(debateStore.rows[0]!.status, "open");
    assert.match(replies[0]!, /\/markets\/escrow\/1/);

    // 6. User 1 accepts YES (0.01 bet + 0.005 seed)
    const acceptAbi = parseAbi([
      "function acceptEscrowMarket(uint256 _eMarketplaceID, bool _decision) external payable",
    ]);
    const accept1Tx = await user1Wallet.writeContract({
      address: factoryAddr,
      abi: acceptAbi,
      functionName: "acceptEscrowMarket",
      args: [1n, true],
      value: parseEther("0.015"),
    });
    const accept1Receipt = await publicClient.waitForTransactionReceipt({ hash: accept1Tx });
    assert.equal(accept1Receipt.status, "success", "accept1Tx failed");

    await watcher.scanOnce();
    assert.equal(debateStore.rows[0]!.status, "accepted");
    assert.equal(debateStore.rows[0]!.user1Decision, true);
    assert.match(replies[1]!, /took YES for 0\.01 ETH/);

    // 7. User 2 accepts NO (0.01 bet) -> opens live market
    const accept2Tx = await user2Wallet.writeContract({
      address: factoryAddr,
      abi: acceptAbi,
      functionName: "acceptEscrowMarket",
      args: [1n, false],
      value: parseEther("0.01"),
    });
    const accept2Receipt = await publicClient.waitForTransactionReceipt({ hash: accept2Tx });
    assert.equal(accept2Receipt.status, "success", "accept2Tx failed");

    await watcher.scanOnce();
    assert.equal(debateStore.rows[0]!.status, "live");
    assert.equal(debateStore.rows[0]!.marketId, 1n);
    assert.match(replies[2]!, /Market #1 is LIVE!/);
    assert.match(replies[2]!, /http:\/\/localhost:3000\/markets\/1/);

    // Verify on-chain market exists and matches
    const market = (await publicClient.readContract({
      address: factoryAddr,
      abi: marketplaceFactoryAbi,
      functionName: "getMarket",
      args: [1n],
    })) as { title: string; balance: bigint };
    assert.equal(market.title, "ETH closes above 10k");
    assert.equal(market.balance, parseEther("0.025"));
  } finally {
    anvil.stop();
  }
});
