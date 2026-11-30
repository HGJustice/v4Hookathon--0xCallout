import { formatEther, parseEther } from "viem";

export type ParseResult =
  | {
      ok: true;
      claim: string;
      deadline: Date;
      betAmountWei: bigint;
      betAmountEth: string;
    }
  | { ok: false; reason: string };

const MIN_CLAIM_BYTES = 10;
const MAX_CLAIM_LENGTH = 280;
const MIN_LEAD_TIME_MS = 24 * 60 * 60 * 1000;

export const USAGE_HINT = "Use the form: <claim> by YYYY-MM-DD for <amount> ETH";

/**
 * Parses a Farcaster callout cast of the form:
 * `@bot <claim> by YYYY-MM-DD for <amount> ETH`
 */
export function parseCast(text: string, now = new Date()): ParseResult {
  const body = text
    .replace(/(^|\s)@[a-zA-Z0-9._-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const match = body.match(
    /^(.*?)\s+by\s+(\d{4}-\d{2}-\d{2})\s+for\s+([0-9]+(?:\.[0-9]+)?|\.[0-9]+)\s*eth[.!?]*$/i,
  );
  if (!match) {
    return { ok: false, reason: USAGE_HINT };
  }

  const claim = match[1]!.trim();
  if (Buffer.byteLength(claim, "utf8") < MIN_CLAIM_BYTES) {
    return {
      ok: false,
      reason: `The claim needs at least ${MIN_CLAIM_BYTES} characters.`,
    };
  }
  if (claim.length > MAX_CLAIM_LENGTH) {
    return {
      ok: false,
      reason: `The claim must be ${MAX_CLAIM_LENGTH} characters or fewer.`,
    };
  }

  const iso = match[2]!;
  const deadline = new Date(`${iso}T23:59:59Z`);
  if (Number.isNaN(deadline.getTime()) || deadline.toISOString().slice(0, 10) !== iso) {
    return { ok: false, reason: "That date isn't valid." };
  }
  if (deadline.getTime() - now.getTime() < MIN_LEAD_TIME_MS) {
    return { ok: false, reason: "The deadline must be at least 24 hours away." };
  }

  const rawAmount = match[3]!;
  let betAmountWei: bigint;
  try {
    betAmountWei = parseEther(rawAmount);
  } catch {
    return { ok: false, reason: "That ETH bet amount isn't valid." };
  }
  if (betAmountWei <= 0n) {
    return { ok: false, reason: "The bet amount must be greater than 0 ETH." };
  }

  return {
    ok: true,
    claim,
    deadline,
    betAmountWei,
    betAmountEth: formatEther(betAmountWei),
  };
}
