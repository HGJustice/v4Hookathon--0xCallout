import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { buildEscrowLink, buildMarketLink } from "../src/farcaster/links.js";
import { isValidSignature } from "../src/webhook/verify.js";

test("isValidSignature accepts valid HMAC-SHA512 hex signature", () => {
  const body = JSON.stringify({ type: "cast.created", data: { hash: "0xabc" } });
  const secret = "test-webhook-secret";
  const sig = createHmac("sha512", secret).update(body).digest("hex");

  assert.equal(isValidSignature(body, sig, secret), true);
  assert.equal(isValidSignature(body, "0".repeat(sig.length), secret), false);
  assert.equal(isValidSignature(body, undefined, secret), false);
  assert.equal(isValidSignature(body, "short", secret), false);
});

test("link builders normalize trailing slashes", () => {
  assert.equal(
    buildEscrowLink("https://0xcallout.xyz/", 7n),
    "https://0xcallout.xyz/markets/escrow/7",
  );
  assert.equal(
    buildMarketLink("https://0xcallout.xyz", 12n),
    "https://0xcallout.xyz/markets/12",
  );
});
