import assert from "node:assert/strict";
import test from "node:test";
import { parseEther } from "viem";
import { parseCast, USAGE_HINT } from "../src/parser/parse.js";

const NOW = new Date("2026-11-30T12:00:00Z");

test("parseCast parses valid callout with bot and opponent mentions", () => {
  const result = parseCast(
    "@0xcallout @alice.eth ETH will close above 10k by 2026-12-31 for 0.05 ETH",
    NOW,
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;

  assert.equal(result.claim, "ETH will close above 10k");
  assert.equal(result.deadline.toISOString(), "2026-12-31T23:59:59.000Z");
  assert.equal(result.betAmountWei, parseEther("0.05"));
  assert.equal(result.betAmountEth, "0.05");
});

test("parseCast accepts open callouts without opponent, trailing punctuation, and lowercase eth", () => {
  const result = parseCast(
    "@0xcallout BTC hits 200k by 2026-12-15 for 0.1 eth?",
    NOW,
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;

  assert.equal(result.claim, "BTC hits 200k");
  assert.equal(result.betAmountWei, parseEther("0.1"));
});

test("parseCast strips trailing mentions", () => {
  const result = parseCast(
    "@0xcallout Solana flips ETH TVL by 2026-12-20 for 0.02 ETH @bob",
    NOW,
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;

  assert.equal(result.claim, "Solana flips ETH TVL");
  assert.equal(result.betAmountWei, parseEther("0.02"));
});

test("parseCast rejects missing amount", () => {
  const result = parseCast("@0xcallout ETH hits 10k by 2026-12-31", NOW);
  assert.deepEqual(result, { ok: false, reason: USAGE_HINT });
});

test("parseCast rejects zero ETH amount", () => {
  const result = parseCast(
    "@0xcallout ETH hits 10k by 2026-12-31 for 0 ETH",
    NOW,
  );
  assert.equal(result.ok, false);
});

test("parseCast rejects short claims (< 10 bytes)", () => {
  const result = parseCast("@0xcallout Too short by 2026-12-31 for 0.01 ETH", NOW);
  assert.equal(result.ok, false);
});

test("parseCast rejects invalid calendar date", () => {
  const result = parseCast(
    "@0xcallout Valid claim length here by 2026-02-30 for 0.01 ETH",
    NOW,
  );
  assert.deepEqual(result, { ok: false, reason: "That date isn't valid." });
});

test("parseCast rejects deadlines less than 24h away", () => {
  const result = parseCast(
    "@0xcallout Valid claim length here by 2026-11-30 for 0.01 ETH",
    NOW,
  );
  assert.deepEqual(result, {
    ok: false,
    reason: "The deadline must be at least 24 hours away.",
  });
});
