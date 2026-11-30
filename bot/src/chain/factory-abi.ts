import { parseAbi } from "viem";

export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as const;
export const MIN_SEED_ETH = "0.005";

export const ESCROW_STATUS = {
  Open: 0,
  Closed: 1,
} as const;

export const OUTCOME_LABELS: Record<number, string> = {
  0: "Unresolved",
  1: "YES",
  2: "NO",
  3: "Void",
};

// Mirrors IMarketplaceFactory.sol & MarketplaceFactory.sol.
export const marketplaceFactoryAbi = parseAbi([
  "function createEscrowMarket(string _title, uint256 _betAmount, uint256 _deadline) external",
  "function eMarketplaceID() external view returns (uint256)",
  "function getEscrowMarket(uint256 _eMarketplaceID) external view returns ((uint256 eMarketplaceID, string title, address user1, bool user1Decision, uint256 seedAmount, address user2, uint256 betAmount, uint256 deadline, uint256 escrowExpiry, uint8 status))",
  "function getMarket(uint256 _marketplaceID) external view returns ((uint256 marketplaceID, string title, address initializer, bool resolved, uint256 balance, uint256 deadline, uint8 proposedOutcome, uint256 proposedAt, bool outcomeDisputed, uint8 disputedOutcome, uint8 finalOutcome, (address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) pool, uint256 B, address yesToken, address noToken, uint256 winningSupplyAtResolve, uint256 poolWinningBalanceAtResolve, uint256 yesReserves, uint256 noReserves))",
  "event MarketCreated(uint256 marketplaceID, string title, address initializer, uint256 balance, uint256 deadline, (address,address,uint24,int24,address) pool, address yesToken, address noToken)",
  "event EscrowMarketCreated()",
  "event EscrowMarketAccepted()",
  "event OutcomeProposed(uint256 marketplaceID, uint8 proposedOutcome, address user, uint256 timestamp)",
  "event OutcomeDisputed(uint256 marketplaceID, uint8 disputedOutcome, address user, uint256 timestamp)",
]);

export type OnChainEscrow = {
  eMarketplaceID: bigint;
  title: string;
  user1: `0x${string}`;
  user1Decision: boolean;
  seedAmount: bigint;
  user2: `0x${string}`;
  betAmount: bigint;
  deadline: bigint;
  escrowExpiry: bigint;
  status: number;
};

export type OnChainMarket = {
  marketplaceID: bigint;
  title: string;
  initializer: `0x${string}`;
  resolved: boolean;
  balance: bigint;
  deadline: bigint;
  proposedOutcome: number;
  proposedAt: bigint;
  outcomeDisputed: boolean;
  disputedOutcome: number;
  finalOutcome: number;
};
