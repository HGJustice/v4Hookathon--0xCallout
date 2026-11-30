import type { Address, Hash, PublicClient, WalletClient } from "viem";
import { marketplaceFactoryAbi, type OnChainEscrow } from "./factory-abi.js";

export type CreateEscrowInput = {
  title: string;
  betAmountWei: bigint;
  deadlineUnix: bigint;
};

export type CreatedEscrow = {
  eMarketplaceID: bigint;
  escrowExpiry: bigint;
  txHash: Hash;
};

const RECOVERY_SCAN_LIMIT = 20n;

export function createEscrowService(deps: {
  publicClient: PublicClient;
  walletClient: WalletClient;
  factoryAddress: Address;
}) {
  const { publicClient, walletClient, factoryAddress } = deps;

  // Serialize bot writes so eMarketplaceID() read + tx submission cannot race
  // (EscrowMarketCreated emits zero arguments in the current contract).
  let queue: Promise<unknown> = Promise.resolve();

  function enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = queue.then(fn, fn);
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async function createEscrow(
    input: CreateEscrowInput,
    hooks?: { onTxSubmitted?: (txHash: Hash) => Promise<void> },
  ): Promise<CreatedEscrow> {
    return enqueue(async () => {
      const account = walletClient.account;
      if (!account) {
        throw new Error("Bot walletClient has no configured account");
      }

      const expectedId = (await publicClient.readContract({
        address: factoryAddress,
        abi: marketplaceFactoryAbi,
        functionName: "eMarketplaceID",
      })) as bigint;

      const { request } = await publicClient.simulateContract({
        address: factoryAddress,
        abi: marketplaceFactoryAbi,
        functionName: "createEscrowMarket",
        args: [input.title, input.betAmountWei, input.deadlineUnix],
        account,
      });

      const txHash = await walletClient.writeContract(request);
      if (hooks?.onTxSubmitted) {
        await hooks.onTxSubmitted(txHash);
      }

      const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
      if (receipt.status !== "success") {
        throw new Error(`createEscrowMarket reverted in tx ${txHash}`);
      }

      const escrow = (await publicClient.readContract({
        address: factoryAddress,
        abi: marketplaceFactoryAbi,
        functionName: "getEscrowMarket",
        args: [expectedId],
      })) as OnChainEscrow;

      if (
        escrow.eMarketplaceID !== expectedId ||
        escrow.title !== input.title ||
        escrow.betAmount !== input.betAmountWei
      ) {
        throw new Error(
          `Escrow state mismatch for eMarketplaceID=${expectedId.toString()} in tx ${txHash}`,
        );
      }

      return {
        eMarketplaceID: expectedId,
        escrowExpiry: escrow.escrowExpiry,
        txHash,
      };
    });
  }

  /**
   * Recovers an already-broadcast createEscrowMarket tx after a crash or retry
   * so we never create a duplicate escrow on-chain.
   */
  async function recoverEscrowFromTx(
    txHash: Hash,
    expected: CreateEscrowInput,
  ): Promise<CreatedEscrow | null> {
    const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
    if (receipt.status !== "success") {
      return null;
    }

    const nextId = (await publicClient.readContract({
      address: factoryAddress,
      abi: marketplaceFactoryAbi,
      functionName: "eMarketplaceID",
    })) as bigint;

    const minId = nextId > RECOVERY_SCAN_LIMIT ? nextId - RECOVERY_SCAN_LIMIT : 1n;
    for (let id = nextId - 1n; id >= minId; id--) {
      const escrow = (await publicClient.readContract({
        address: factoryAddress,
        abi: marketplaceFactoryAbi,
        functionName: "getEscrowMarket",
        args: [id],
      })) as OnChainEscrow;

      if (
        escrow.title === expected.title &&
        escrow.betAmount === expected.betAmountWei &&
        escrow.deadline === expected.deadlineUnix
      ) {
        return {
          eMarketplaceID: id,
          escrowExpiry: escrow.escrowExpiry,
          txHash,
        };
      }
    }

    throw new Error(`Confirmed tx ${txHash} but could not match escrow on-chain`);
  }

  return { createEscrow, recoverEscrowFromTx };
}
