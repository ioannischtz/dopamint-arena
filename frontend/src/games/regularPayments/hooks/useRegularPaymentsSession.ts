/**
 * Regular Payments tunnel session — open on Go shop, stream A→B micro-payments on Pay now,
 * settle once, then thank-you. Kept out of React (per windowId) so minimize/reflow does not
 * abort an in-flight pay stream (ADR-0003).
 */
import { useCallback, useSyncExternalStore } from "react";
import {
  useCurrentAccount,
  useSignAndExecuteTransaction,
  useSuiClient,
} from "@mysten/dapp-kit";
import { PaymentsProtocol } from "sui-tunnel-ts/protocol/payments";
import type {
  PaymentMove,
  PaymentsState,
} from "sui-tunnel-ts/protocol/payments";
import { createParticipant } from "sui-tunnel-ts/core/keys";
import { OffchainTunnel } from "sui-tunnel-ts/core/tunnel";
import { Transcript } from "sui-tunnel-ts/proof/transcript";
import { registerWindowDisposer } from "@/lib/windowSessions";
import { useTelemetry } from "@/telemetry/TelemetryProvider";
import {
  getControlPlaneClient,
  type RegisterSessionResult,
} from "@/backend/controlPlane";
import { settleViaBackend } from "@/backend/settle";
import {
  closeCooperativeWithRoot,
  readCreatedAt,
  type SuiReads,
} from "@/onchain/tunnelTx";
import { useSponsoredSignExec } from "@/onchain/useSponsoredSignExec";
import { MTPS_COIN_TYPE, isMtpsConfigured } from "@/onchain/mtps";
import {
  configureSharedBatcher,
  requestTunnelOpen,
} from "@/onchain/sharedTunnelOpenBatcher";
import type { CartLine, Product, Screen, SessionPhase } from "../types";
import {
  DEPOSIT_B_DUST,
  DEPOSIT_BUDGET,
  MICRO_UNIT,
  STREAM_DURATION_MS,
} from "../utils/constants";
import {
  cartTotal,
  stepPaymentStream,
  streamDurationMs,
} from "../utils/sessionCore";

const FRAME_BUDGET_MS = 10;
const MAX_STEPS_PER_FRAME = 8;
const SETTLE_URL = (digest: string) =>
  `https://suiscan.xyz/testnet/tx/${digest}`;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function addLine(cart: CartLine[], product: Product): CartLine[] {
  const idx = cart.findIndex((l) => l.id === product.id);
  if (idx === -1) return [...cart, { ...product, qty: 1 }];
  return cart.map((l, i) => (i === idx ? { ...l, qty: l.qty + 1 } : l));
}

interface SessionDeps {
  report: ReturnType<typeof useTelemetry>["report"];
  account: string | undefined;
  client: unknown;
  sponsoredSignExec: ReturnType<typeof useSponsoredSignExec>["signExec"];
  signExec: ReturnType<typeof useSponsoredSignExec>["signExec"];
  ensureStakeBalance: ReturnType<
    typeof useSponsoredSignExec
  >["ensureStakeBalance"];
  prepareStake: ReturnType<typeof useSponsoredSignExec>["prepareStake"];
  selectStakeCoin: ReturnType<typeof useSponsoredSignExec>["selectStakeCoin"];
}

interface RegularPaymentsSnapshot {
  screen: Screen;
  phase: SessionPhase;
  cart: CartLine[];
  balanceA: bigint;
  paidSoFar: bigint;
  payTarget: bigint;
  rollingTps: number;
  settleDigest: string | null;
  settleUrl: string | null;
  error: string | null;
}

class RegularPaymentsSession {
  deps: SessionDeps | null = null;
  private gen = 0;
  private listeners = new Set<() => void>();

  private screen: Screen = "lobby";
  private phase: SessionPhase = "idle";
  private cart: CartLine[] = [];
  private balanceA = DEPOSIT_BUDGET;
  private paidSoFar = 0n;
  private payTarget = 0n;
  private rollingTps = 0;
  private settleDigest: string | null = null;
  private settleUrl: string | null = null;
  private error: string | null = null;

  private opening = false;
  private paying = false;

  private tunnel: OffchainTunnel<PaymentsState, PaymentMove> | null = null;
  private protocol: PaymentsProtocol | null = null;
  private transcript: Transcript | null = null;
  private tunnelId = "";
  private createdAt = 0n;
  private moveTs = 1n;

  private cpSession: RegisterSessionResult | null = null;
  private moveCount = 0;
  private actions = 0;
  private lastHeartbeat = Date.now();
  private tpsWindowStart = Date.now();
  private tpsWindowSteps = 0;

  /** Cached snapshot — useSyncExternalStore requires referential stability between emits. */
  private snap: RegularPaymentsSnapshot = {
    screen: "lobby",
    phase: "idle",
    cart: [],
    balanceA: DEPOSIT_BUDGET,
    paidSoFar: 0n,
    payTarget: 0n,
    rollingTps: 0,
    settleDigest: null,
    settleUrl: null,
    error: null,
  };

  subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  };

  getSnapshot = (): RegularPaymentsSnapshot => this.snap;

  private emit() {
    this.snap = {
      screen: this.screen,
      phase: this.phase,
      cart: this.cart,
      balanceA: this.balanceA,
      paidSoFar: this.paidSoFar,
      payTarget: this.payTarget,
      rollingTps: this.rollingTps,
      settleDigest: this.settleDigest,
      settleUrl: this.settleUrl,
      error: this.error,
    };
    for (const l of this.listeners) l();
  }

  private patch(p: Partial<RegularPaymentsSnapshot>) {
    if (p.screen !== undefined) this.screen = p.screen;
    if (p.phase !== undefined) this.phase = p.phase;
    if (p.cart !== undefined) this.cart = p.cart;
    if (p.balanceA !== undefined) this.balanceA = p.balanceA;
    if (p.paidSoFar !== undefined) this.paidSoFar = p.paidSoFar;
    if (p.payTarget !== undefined) this.payTarget = p.payTarget;
    if (p.rollingTps !== undefined) this.rollingTps = p.rollingTps;
    if (p.settleDigest !== undefined) this.settleDigest = p.settleDigest;
    if (p.settleUrl !== undefined) this.settleUrl = p.settleUrl;
    if (p.error !== undefined) this.error = p.error;
    this.emit();
  }

  private syncBalance() {
    if (this.tunnel) this.balanceA = this.tunnel.state.balanceA;
  }

  private flushHeartbeat(force: boolean) {
    const s = this.cpSession;
    if (!s || this.actions === 0) return;
    const now = Date.now();
    const windowMs = now - this.lastHeartbeat;
    if (!force && windowMs < 1000) return;
    const actionsDelta = this.actions;
    this.actions = 0;
    this.lastHeartbeat = now;
    getControlPlaneClient()
      .sendHeartbeat(s.sessionId, s.statsToken, {
        tunnelId: this.tunnelId,
        nonce: String(this.moveCount),
        actionsDelta,
        windowMs: Math.max(1, windowMs),
      })
      .catch((e) => console.error("[regular-payments] heartbeat failed:", e));
  }

  private bumpTps(steps: number) {
    this.tpsWindowSteps += steps;
    const now = Date.now();
    const elapsed = now - this.tpsWindowStart;
    if (elapsed >= 1000) {
      this.rollingTps = Math.round((this.tpsWindowSteps * 1000) / elapsed);
      this.tpsWindowStart = now;
      this.tpsWindowSteps = 0;
      this.patch({ rollingTps: this.rollingTps });
    }
  }

  private abandonTunnel() {
    this.tunnel = null;
    this.protocol = null;
    this.transcript = null;
    this.tunnelId = "";
    this.createdAt = 0n;
    this.moveTs = 1n;
    this.cpSession = null;
    this.moveCount = 0;
    this.actions = 0;
    this.paidSoFar = 0n;
    this.payTarget = 0n;
    this.balanceA = DEPOSIT_BUDGET;
    this.rollingTps = 0;
    this.tpsWindowStart = Date.now();
    this.tpsWindowSteps = 0;
  }

  dispose = () => {
    this.gen += 1;
    this.opening = false;
    this.paying = false;
    this.abandonTunnel();
    this.listeners.clear();
    this.deps?.report.setActive(0);
  };

  goLobby = () => {
    if (this.tunnel) this.syncBalance();
    this.patch({
      screen: "lobby",
      phase: this.tunnel ? "shopping" : "idle",
      cart: [],
      paidSoFar: 0n,
      payTarget: 0n,
      rollingTps: 0,
      error: null,
      settleDigest: null,
      settleUrl: null,
      ...(this.tunnel ? { balanceA: this.balanceA } : {}),
    });
  };

  addToCart = (product: Product) => {
    if (this.phase !== "shopping") return;
    this.patch({ cart: addLine(this.cart, product) });
  };

  goShop = () => {
    const deps = this.deps;
    if (!deps?.account) {
      this.patch({
        phase: "error",
        error: "Connect a wallet to open the shopping tunnel.",
      });
      return;
    }
    if (this.opening || this.paying) return;
    if (this.phase === "paying" || this.phase === "settling") return;

    if (this.tunnel && this.phase === "shopping") {
      this.syncBalance();
      this.patch({
        screen: "shop",
        cart: [],
        error: null,
        paidSoFar: 0n,
        payTarget: 0n,
        balanceA: this.tunnel.state.balanceA,
      });
      return;
    }

    this.gen += 1;
    const myGen = this.gen;
    this.opening = true;
    this.abandonTunnel();
    this.patch({
      phase: "opening",
      error: null,
      cart: [],
      settleDigest: null,
      settleUrl: null,
      paidSoFar: 0n,
      payTarget: 0n,
      rollingTps: 0,
    });

    void (async () => {
      try {
        const a = createParticipant("shopper-a");
        const b = createParticipant("shop-pos-b");
        const reads = deps.client as unknown as SuiReads;
        const partyA = { address: a.address, publicKey: a.keyPair.publicKey };
        const partyB = { address: b.address, publicKey: b.keyPair.publicKey };

        const tunnelId = await requestTunnelOpen({
          partyA,
          partyB,
          aAmount: DEPOSIT_BUDGET,
          bAmount: DEPOSIT_B_DUST,
          coinType: isMtpsConfigured ? MTPS_COIN_TYPE : undefined,
          usesAddressBalance: true,
        });
        if (this.gen !== myGen) return;

        const createdAt = await readCreatedAt(reads, tunnelId);
        if (this.gen !== myGen) return;

        const protocol = new PaymentsProtocol();
        const tunnel = OffchainTunnel.selfPlay(
          protocol,
          tunnelId,
          a.keyPair,
          b.keyPair,
          a.address,
          b.address,
          { a: DEPOSIT_BUDGET, b: DEPOSIT_B_DUST },
        );
        const transcript = new Transcript(tunnelId);
        tunnel.onUpdate = (u, bytes) => {
          transcript.append(u);
          this.moveCount += 1;
          this.actions += 1;
          deps.report.bumpCounters({
            updates: 1,
            signatures: 2,
            verifications: 2,
            bytes,
          });
          this.flushHeartbeat(false);
        };

        this.tunnel = tunnel;
        this.protocol = protocol;
        this.transcript = transcript;
        this.tunnelId = tunnelId;
        this.createdAt = createdAt;
        this.moveTs = 1n;
        this.cpSession = null;
        this.moveCount = 0;
        this.actions = 0;
        this.lastHeartbeat = Date.now();

        getControlPlaneClient()
          .registerSession({
            userAddress: deps.account!,
            game: "regular-payments",
            tunnels: [{ tunnelId, partyA: a.address, partyB: b.address }],
          })
          .then((s) => {
            this.cpSession = s;
          })
          .catch((e) =>
            console.error("[regular-payments] registerSession failed:", e),
          );

        deps.report.bumpCounters({ tunnelsOpened: 1 });
        deps.report.setActive(2);
        this.syncBalance();
        this.opening = false;
        this.patch({
          screen: "shop",
          phase: "shopping",
          balanceA: tunnel.state.balanceA,
        });
      } catch (e) {
        if (this.gen !== myGen) return;
        this.opening = false;
        deps.report.setActive(0);
        this.abandonTunnel();
        this.patch({
          phase: "error",
          screen: "lobby",
          error: String((e as Error)?.message ?? e),
        });
      }
    })();
  };

  payNow = () => {
    const deps = this.deps;
    const tunnel = this.tunnel;
    const protocol = this.protocol;
    const transcript = this.transcript;
    if (!deps || !tunnel || !protocol || !transcript) return;
    if (this.paying || this.phase !== "shopping") return;

    const target = cartTotal(this.cart);
    if (target <= 0n) return;
    if (target > tunnel.state.balanceA) {
      this.patch({
        error: "Cart total exceeds your tunnel budget.",
      });
      return;
    }

    this.gen += 1;
    const myGen = this.gen;
    this.paying = true;
    this.patch({
      phase: "paying",
      payTarget: target,
      paidSoFar: 0n,
      error: null,
      rollingTps: 0,
    });
    this.tpsWindowStart = Date.now();
    this.tpsWindowSteps = 0;

    void (async () => {
      try {
        let paid = 0n;
        const targetMs = streamDurationMs(
          target,
          DEPOSIT_BUDGET,
          STREAM_DURATION_MS,
        );
        const streamStart = Date.now();

        while (paid < target) {
          if (this.gen !== myGen) return;
          const deadline = performance.now() + FRAME_BUDGET_MS;
          let burstSteps = 0;
          while (performance.now() < deadline && paid < target) {
            const burst = stepPaymentStream(protocol, tunnel, {
              paidSoFar: paid,
              targetTotal: target,
              microUnit: MICRO_UNIT,
              maxSteps: MAX_STEPS_PER_FRAME,
              timestamp: this.moveTs,
            });
            this.moveTs = burst.nextTimestamp;
            paid += burst.paidDelta;
            burstSteps += burst.stepped;
            if (burst.done || burst.stepped === 0) break;
          }

          if (burstSteps > 0) {
            this.bumpTps(burstSteps);
            this.syncBalance();
            this.patch({ paidSoFar: paid, balanceA: tunnel.state.balanceA });
            // Yield so React can paint progress between bursts (sync loop otherwise
            // finishes in one frame and the bar jumps 0→100%).
            await sleep(0);
          }

          if (paid >= target) break;
          if (burstSteps === 0) {
            throw new Error("Payment stream stalled — insufficient balance.");
          }

          const progress = Number(paid) / Number(target);
          const wantElapsed = targetMs * progress;
          const elapsed = Date.now() - streamStart;
          const wait = wantElapsed - elapsed;
          if (wait > 0) await sleep(wait);
        }

        if (this.gen !== myGen) return;

        this.patch({ phase: "settling", paidSoFar: paid });
        this.flushHeartbeat(true);
        deps.report.bumpCounters({ tunnelsClosed: 1, settlements: 1 });
        deps.report.setActive(0);

        const settlement = tunnel.buildSettlementWithRoot(
          this.createdAt,
          transcript.root(),
          0n,
        );
        const coinType = isMtpsConfigured ? MTPS_COIN_TYPE : undefined;
        const digest = await settleViaBackend({
          tunnelId: this.tunnelId,
          settlement,
          transcript: transcript.rawEntries(),
          label: "regular-payments",
          fallbackClose: () =>
            closeCooperativeWithRoot({
              signExec: (isMtpsConfigured
                ? deps.sponsoredSignExec
                : deps.signExec) as never,
              tunnelId: this.tunnelId,
              settlement,
              coinType,
            }),
        });

        if (this.gen !== myGen) return;

        const receiptCart = [...this.cart];
        const receiptTotal = paid;
        this.abandonTunnel();
        this.paying = false;
        this.patch({
          screen: "thankYou",
          phase: "idle",
          cart: receiptCart,
          paidSoFar: receiptTotal,
          payTarget: receiptTotal,
          settleDigest: digest ?? null,
          settleUrl: digest ? SETTLE_URL(digest) : null,
          balanceA: DEPOSIT_BUDGET,
        });
      } catch (e) {
        if (this.gen !== myGen) return;
        this.paying = false;
        this.syncBalance();
        this.patch({
          phase: "shopping",
          error: String((e as Error)?.message ?? e),
        });
      }
    })();
  };
}

const sessions = new Map<string, RegularPaymentsSession>();

function getSession(windowId: string): RegularPaymentsSession {
  let session = sessions.get(windowId);
  if (!session) {
    session = new RegularPaymentsSession();
    sessions.set(windowId, session);
    const created = session;
    registerWindowDisposer(windowId, "regular-payments", () => {
      created.dispose();
      sessions.delete(windowId);
    });
  }
  return session;
}

export function useRegularPaymentsSession(windowId: string) {
  const { report } = useTelemetry();
  const account = useCurrentAccount();
  const client = useSuiClient();
  const { mutateAsync: signAndExecute } = useSignAndExecuteTransaction();
  const sponsored = useSponsoredSignExec();

  const session = getSession(windowId);
  const walletSignExec = useCallback(
    async (tx: Parameters<typeof signAndExecute>[0]["transaction"]) => {
      const r = await signAndExecute({ transaction: tx });
      return { digest: r.digest };
    },
    [signAndExecute],
  );

  session.deps = {
    report,
    account: account?.address,
    client,
    sponsoredSignExec: sponsored.signExec,
    signExec: walletSignExec as never,
    ensureStakeBalance: sponsored.ensureStakeBalance,
    prepareStake: sponsored.prepareStake,
    selectStakeCoin: sponsored.selectStakeCoin,
  };

  configureSharedBatcher({
    reads: client as never,
    sponsoredSignExec: sponsored.signExec as never,
    signExec: walletSignExec as never,
    ensureStakeBalance: sponsored.ensureStakeBalance,
    prepareStake: sponsored.prepareStake,
    selectStakeCoin: sponsored.selectStakeCoin,
  });

  const snap = useSyncExternalStore(session.subscribe, session.getSnapshot);

  const itemCount = snap.cart.reduce((n, l) => n + l.qty, 0);
  const cartTotalValue = cartTotal(snap.cart);
  const walletConnected = Boolean(account?.address);
  const busy =
    snap.phase === "opening" ||
    snap.phase === "paying" ||
    snap.phase === "settling";

  const budgetRemaining =
    snap.phase === "paying" || snap.phase === "settling"
      ? snap.balanceA
      : cartTotalValue > DEPOSIT_BUDGET
        ? 0n
        : DEPOSIT_BUDGET - cartTotalValue;

  return {
    ...snap,
    cartTotal: cartTotalValue,
    itemCount,
    walletConnected,
    busy,
    depositBudget: DEPOSIT_BUDGET,
    budgetRemaining,

    goShop: session.goShop,
    goLobby: session.goLobby,
    payNow: session.payNow,
    addToCart: session.addToCart,
  };
}
