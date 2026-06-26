/**
 * Pure driver for Regular Payments tunnel steps. No React — unit-tested under tsx.
 * The session hook owns keys, on-chain open/close, pacing, and telemetry.
 */
import type { OffchainTunnel } from "sui-tunnel-ts/core/tunnel";
import type {
  PaymentMove,
  PaymentsProtocol,
  PaymentsState,
} from "sui-tunnel-ts/protocol/payments";
import type { CartLine } from "../types";

export function cartTotal(lines: CartLine[]): bigint {
  return lines.reduce(
    (sum, line) => sum + line.priceMtps * BigInt(line.qty),
    0n,
  );
}

/** Co-signed ticks needed when each tick pays up to `microUnit` (last tick may be smaller). */
export function ticksForTotal(total: bigint, microUnit: bigint): number {
  if (total <= 0n || microUnit <= 0n) return 0;
  return Number((total + microUnit - 1n) / microUnit);
}

export function remainingBudget(balanceA: bigint): bigint {
  return balanceA;
}

/** Next A→B payment amount for an in-flight stream (exact cart total, variable last tick). */
export function amountForNextTick(
  paidSoFar: bigint,
  targetTotal: bigint,
  microUnit: bigint,
  balanceA: bigint,
): bigint | null {
  const left = targetTotal - paidSoFar;
  if (left <= 0n) return null;
  const amount = left < microUnit ? left : microUnit;
  if (amount <= 0n || amount > balanceA) return null;
  return amount;
}

export interface PaymentStreamBurst {
  stepped: number;
  paidDelta: bigint;
  done: boolean;
  nextTimestamp: bigint;
}

/**
 * Co-sign up to `maxSteps` payment ticks in one burst. Returns how much was paid and whether
 * `targetTotal` has been fully transferred from A to B.
 */
export function stepPaymentStream(
  _protocol: PaymentsProtocol,
  tunnel: OffchainTunnel<PaymentsState, PaymentMove>,
  opts: {
    paidSoFar: bigint;
    targetTotal: bigint;
    microUnit: bigint;
    maxSteps: number;
    timestamp: bigint;
  },
): PaymentStreamBurst {
  let stepped = 0;
  let paidDelta = 0n;
  let ts = opts.timestamp;
  let paid = opts.paidSoFar;

  for (let n = 0; n < opts.maxSteps; n++) {
    const amount = amountForNextTick(
      paid,
      opts.targetTotal,
      opts.microUnit,
      tunnel.state.balanceA,
    );
    if (!amount) break;
    tunnel.step({ from: "A", amount }, "A", { timestamp: ts++ });
    stepped += 1;
    paid += amount;
    paidDelta += amount;
  }

  return {
    stepped,
    paidDelta,
    done: paid >= opts.targetTotal,
    nextTimestamp: ts,
  };
}

export function streamDurationMs(
  cartTotal: bigint,
  depositBudget: bigint,
  fullStreamMs: number,
): number {
  if (cartTotal <= 0n || depositBudget <= 0n) return 0;
  return (fullStreamMs * Number(cartTotal)) / Number(depositBudget);
}
