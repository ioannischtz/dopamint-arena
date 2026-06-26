import { test } from "node:test";
import assert from "node:assert/strict";
import { PaymentsProtocol } from "../../../../../sui-tunnel-ts/src/protocol/payments.ts";
import { OffchainTunnel } from "../../../../../sui-tunnel-ts/src/core/tunnel.ts";
import { createParticipant } from "../../../../../sui-tunnel-ts/src/core/keys.ts";
import { mtps } from "../../../onchain/mtps.ts";
import {
  amountForNextTick,
  cartTotal,
  stepPaymentStream,
  streamDurationMs,
  ticksForTotal,
} from "./sessionCore.ts";
import {
  DEPOSIT_B_DUST,
  DEPOSIT_BUDGET,
  MICRO_UNIT,
  STREAM_DURATION_MS,
} from "./constants.ts";

function freshPaymentsTunnel() {
  const a = createParticipant("shopper-a");
  const b = createParticipant("shop-pos-b");
  const protocol = new PaymentsProtocol();
  const tunnel = OffchainTunnel.selfPlay(
    protocol,
    "0xfeed",
    a.keyPair,
    b.keyPair,
    a.address,
    b.address,
    { a: DEPOSIT_BUDGET, b: DEPOSIT_B_DUST },
  );
  return { protocol, tunnel };
}

test("cartTotal sums line qty × price", () => {
  const total = cartTotal([
    {
      id: "milk",
      category: "fresh",
      name: "Milk",
      priceMtps: mtps(2n),
      emoji: "🥛",
      qty: 2,
    },
    {
      id: "bread",
      category: "fresh",
      name: "Bread",
      priceMtps: mtps(1n),
      emoji: "🍞",
      qty: 1,
    },
  ]);
  assert.equal(total, mtps(5n));
});

test("ticksForTotal uses ceil division", () => {
  assert.equal(ticksForTotal(mtps(3n), MICRO_UNIT), 150);
  assert.equal(ticksForTotal(1n, MICRO_UNIT), 1);
  assert.equal(ticksForTotal(0n, MICRO_UNIT), 0);
});

test("amountForNextTick sums to exact cart total", () => {
  const target = mtps(1n) + mtps(1n) / 5n;
  let paid = 0n;
  let guard = 0;
  while (paid < target && guard++ < 10_000) {
    const tick = amountForNextTick(paid, target, MICRO_UNIT, DEPOSIT_BUDGET);
    assert.ok(tick);
    paid += tick;
  }
  assert.equal(paid, target);
});

test("stepPaymentStream conserves total and reaches cart target", () => {
  const { protocol, tunnel } = freshPaymentsTunnel();
  const target = mtps(3n);
  let paid = 0n;
  let ts = 1n;
  let guard = 0;

  while (paid < target && guard++ < 10_000) {
    const burst = stepPaymentStream(protocol, tunnel, {
      paidSoFar: paid,
      targetTotal: target,
      microUnit: MICRO_UNIT,
      maxSteps: 8,
      timestamp: ts,
    });
    ts = burst.nextTimestamp;
    paid += burst.paidDelta;
    if (burst.done) break;
  }

  assert.equal(paid, target);
  assert.equal(
    tunnel.state.balanceA + tunnel.state.balanceB,
    DEPOSIT_BUDGET + DEPOSIT_B_DUST,
  );
  assert.equal(tunnel.state.balanceB, DEPOSIT_B_DUST + target);
});

test("streamDurationMs scales with cart share of deposit budget", () => {
  assert.equal(
    streamDurationMs(DEPOSIT_BUDGET, DEPOSIT_BUDGET, STREAM_DURATION_MS),
    STREAM_DURATION_MS,
  );
  assert.equal(
    streamDurationMs(DEPOSIT_BUDGET / 2n, DEPOSIT_BUDGET, STREAM_DURATION_MS),
    STREAM_DURATION_MS / 2,
  );
});
