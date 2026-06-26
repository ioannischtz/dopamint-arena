# Regular Payments — Tunnel Mart (VinMart-style grocery checkout)

> **Status:** Approved (design)  
> **Date:** 2026-06-26  
> **Scope:** Replace **Micro Payments** with **Regular Payments** — a consumer checkout app in the arena payment workspace.  
> **Package:** `frontend/src/games/regularPayments/`  
> **Register id:** `regular-payments` (retire `micro-payments`)  
> **Does NOT cover:** Agent micropayments (app #2), agent allowance / subscriptions (app #3), relay-routed merchant bot (v2).

---

## 1. Problem & goals

The arena needs a **payment-first showcase** that reads as everyday commerce (grocery / GoPay-style checkout), not NFT vending or arcade games. Regular Payments demonstrates:

- **Deposit-first wallet** — shopper locks a budget in a bilateral tunnel.
- **Catalog shopping** — pick items by category, pay once from a cart.
- **High off-chain throughput** — each micro-payment tick is one dual-signed tunnel step (effective TPS).
- **Minimal on-chain surface** — open + settle only; no per-tick chain txs.

### Goals

| Goal | Detail |
|------|--------|
| Product truth | VinMart / GoPay mental model: link wallet → shop → pay → receipt |
| TPS metering | 1 verified `tunnel.step` = 1 action (heartbeat contract, ADR-0002) |
| Arena consistency | Shared arena sketch skin (`games/sketch/`, Gochi Hand) — same family as Blackjack / Chicken Cross |
| Clean codebase | New `regularPayments` package; **do not extend** `microrPayments` patterns (NFT, machine grid, auto-mint) |

### Non-goals (v1)

- NFT mint or gacha rewards
- New Move module deploy (`example_payment_channel` wrapper) — use core `tunnel::Tunnel<T>`
- Server-side merchant co-signer / relay PvP (v2 demo scale)
- Multi-tunnel machine grid as primary UX
- Subscription / allowance flows (separate future apps)

---

## 2. Core concept

**Tunnel Mart** is a floating arena widget (`workspace: "payment"`, `catalog: false`).

```
Party A  =  Shopper (customer wallet + ephemeral move key)
Party B  =  Store POS (ephemeral shop key; self-play v1 holds both keys in browser)
```

Each shopping trip:

1. **Lobby** — user reads intro; **Go shop** opens tunnel + deposits budget (on-chain).
2. **Shop** — browse catalog, build cart, **Pay now** streams micro-payments A→B off-chain, then settles.
3. **Thank you** — receipt message; auto-return to lobby after 3s (UI only).

Browsing and cart are **local UI state**. TPS accrues only while the payment stream runs after **Pay now**.

---

## 3. Architecture

### 3.1 Layers

| Layer | Responsibility | v1 choice |
|-------|----------------|-----------|
| **UI** | Lobby / Shop / Thank you screens | New `regularPayments` components |
| **Hook** | Session lifecycle, screen routing, telemetry | `hooks/useRegularPaymentsSession.ts` |
| **Session core** | Pure step driver, cart math, view derivation | `utils/sessionCore.ts` (+ tests) |
| **Protocol** | Off-chain state transitions | Reuse `sui-tunnel-ts` **`payments.v1`** |
| **Engine** | Co-signed steps | `OffchainTunnel.selfPlay` (v1) |
| **Open** | On-chain fund | `openAndFundSelfPlay` → `tunnel::create_and_fund_with_id` |
| **Settle** | Close + transcript | `close_cooperative_with_root` via `/settle` |
| **Telemetry** | TPS heartbeats | `registerSession` + `sendHeartbeat` (`game: "regular-payments"`) |

### 3.2 On-chain vs off-chain

| Phase | Chain | Who | Count per trip |
|-------|-------|-----|----------------|
| Go shop (lobby) | On-chain | User wallet | 1 open tx |
| Add to cart | Off-chain UI | Browser | 0 |
| Pay now (stream) | Off-chain | Browser self-play | N dual-signed steps |
| Settle | On-chain | `/settle` or wallet fallback | 1 close tx |

**Move module:** core `sui_tunnel::tunnel` — **not** `example_payment_channel.move`. That example is the same _idea_; the arena already wires the generic `Tunnel<T>` primitive.

Conceptual reference for deposit + usage + settle: `example_api_credits.move` / `example_payment_channel.move` (read-only; no deploy in v1).

### 3.3 Economics (defaults)

| Field | Value | Notes |
|-------|-------|-------|
| `depositBudget` (party A) | **10 MTPS** | Funded at **Go shop** |
| `depositB` (activation dust) | **1** base unit | Same wallet; not shop capital |
| `microUnit` | `depositBudget / tickCount` | Per co-signed tick |
| `tickCount` | **500** | Full-budget stream if cart = max budget |
| Stream duration target | **~5 s** | Pacing for progress UX; TPS = ticks / duration |

Cart total ≤ remaining budget. Partial cart → fewer ticks (`ceil(cartTotal / microUnit)`).

---

## 4. Screen flow & UI states

### 4.1 Screen machine

```
lobby ──(Go shop, open tx)──► shop ──(Pay now, stream+settle)──► thankYou ──(3s|Go lobby)──► lobby
  ▲                              │
  └──────── Back (UI only) ────────┘
```

| Screen | Purpose |
|--------|---------|
| `lobby` | Heading, introduction, **Go shop** (opens tunnel + deposit) |
| `shop` | Catalog, cart, pay |
| `thankYou` | Thank-you copy, **Go lobby**, 3s auto-return |

### 4.2 Lobby

- Eyebrow + title (**Tunnel Mart** / Regular Payments)
- Short blurb: link wallet, shop aisles, pay off-chain, settle once
- **Go shop** — disabled until wallet connected; triggers `openTunnel` + transition to `shop` on success
- Loading / error states on the button row

### 4.3 Shop

**Header (`PaymentsShopHeader`)**

- ← **Back** → `lobby` screen (**UI navigation only** — no settle, no chain tx)
- Category chips: **Fresh** | **Snacks** | **Drinks**
- **Budget** remaining / deposited (`font-mono`)
- **TPS** chip (rolling 1s window; active during pay stream)

**Body (`PaymentsShopBody`)**

- Product grid for active category
- Card: image, name, price
- Tap → add line to cart (local state)

**Bottom (`PaymentsShopCart` — sticky, collapsible)**

- Collapsed: item count, cart total, **Pay now**
- Expanded: ~3 visible rows (scroll for more) — image, name, price per line
- **Pay now** → payment stream for cart total → settle → `thankYou`

**Back behavior (locked decision):** Returning to lobby **only changes rendered screen**. The open tunnel may remain in memory until the user starts a new **Go shop** trip or the window disposes. No settle on back. Cart clears on back.

### 4.4 Thank you

- Message: e.g. “Thank you for shopping at Tunnel Mart”
- Optional receipt summary (items, total, settle digest link)
- **Go lobby** button
- **3s countdown** → auto `lobby`
- New **Go shop** from lobby opens a **fresh** tunnel (new trip)

### 4.5 Pay stream UX (during Pay now)

- Disable catalog + cart edits
- Show progress: `paid / cartTotal` bar
- Header TPS live
- On success → `thankYou`; on failure → stay on `shop` with error

---

## 5. Sequence diagrams

### 5.1 Happy path

```mermaid
sequenceDiagram
    participant U as Shopper UI
    participant W as Wallet
    participant OC as OffchainTunnel
    participant B as Backend /settle
    participant C as tunnel::Tunnel

    U->>U: lobby
    U->>W: Go shop
    W->>C: create_and_fund (budget A + dust B)
    U->>U: shop — browse, add to cart

    U->>OC: Pay now — micro-pay loop
    loop each microUnit tick
        OC->>OC: PAY A→B dual-sign
        Note over U: TPS++
    end

    U->>B: POST /settle (transcript)
    B->>C: close_cooperative_with_root
    U->>U: thankYou → lobby (3s)
```

### 5.2 Back without pay

```mermaid
sequenceDiagram
    participant U as Shopper UI

    U->>U: shop (tunnel may be open in memory)
    U->>U: Back → lobby (render only)
    Note over U: No settle. Cart cleared. Intro shown again.
```

---

## 6. TPS analytics

### 6.1 Unit of work

Per [adding-a-tunnel-game.md](../guide/adding-a-tunnel-game.md) § Reporting TPS:

- **1 action** = 1 verified `tunnel.step(...)` after `r.verified`
- Bump counter **after** verification, not per render or timer tick
- Heartbeat: throttled `sendHeartbeat` with `actionsDelta` (never send a rate)

### 6.2 Registration

```typescript
registerSession({
  userAddress,
  game: "regular-payments",
  tunnels: [{ tunnelId, partyA, partyB }],
});
```

Best-effort `.catch` — backend is not in the move loop.

### 6.3 Display

| Surface | Metric |
|---------|--------|
| Shop header chip | Rolling 1s TPS during pay stream |
| Telemetry panel | Same heartbeat path as other arena apps |
| Optional footer | Last N co-signed ticks (mono log) |

### 6.4 Target math (indicative)

```
effective TPS (single trip) ≈ tickCount / streamDurationSeconds
例: 500 ticks / 5 s ≈ 100 TPS (single browser lane)
```

**v1 honesty label:** self-play co-sign (both keys local). Headline fleet TPS is a **v2** concern (relay + agent fleet). Do not claim network TPS for v1 self-play without labeling.

### 6.5 Scaling levers (future)

- Shorter `streamDurationMs` → higher instantaneous TPS (UI cap)
- Fleet: many agent shoppers × merchant bots over relay
- Pre-opened tunnels before demo window (chain op-rate, not TPS)

---

## 7. Protocol & session core

### 7.1 Protocol — reuse `payments.v1`

No new SDK protocol for v1.

```typescript
// Move per pay stream tick
{ from: "A", amount: microUnit }
```

Invariants (from `PaymentsProtocol`):

- `balanceA + balanceB === total` at every step
- Only party A initiates payments in the shop model
- Shop bot / seat B co-signs only

### 7.2 Session core (pure)

| Function | Role |
|----------|------|
| `cartTotal(cart)` | Sum line prices |
| `ticksForTotal(total, microUnit)` | `ceil(total / microUnit)` |
| `remainingBudget(state)` | From `PaymentsState.balanceA` |
| `deriveShopView(...)` | Budget, cart, category, phase for UI |
| `stepPaymentStream(...)` | One burst frame of tunnel steps |

Co-locate `sessionCore.test.ts` (tsx / node:test).

### 7.3 Catalog

Static catalog in `utils/catalog.ts`:

```typescript
export type ProductCategory = "fresh" | "snacks" | "drinks";

export interface Product {
  id: string;
  category: ProductCategory;
  name: string;
  priceMtps: bigint;
  emoji: string;
}

export interface CartLine extends Product {
  qty: number;
}
```

Prices chosen so demo carts fit default 10 MTPS budget.

---

## 8. Development principles

These rules govern all Regular Payments implementation. **Micro Payments code is not a template** (no machine grid, NFT, sketch palette, auto-mint).

### 8.1 Package layout

```
frontend/src/games/regularPayments/
├── index.ts                 # register({ id: "regular-payments", ... })
├── types/
│   └── index.ts             # Screen, Product, CartLine, SessionPhase, ...
├── utils/
│   ├── catalog.ts
│   ├── formatMtps.ts
│   └── sessionCore.ts
├── hooks/
│   └── useRegularPaymentsSession.ts
└── components/
    ├── PaymentsWindow/
    │   └── index.tsx        # .sketch root + SketchDefs from ../sketch
    ├── PaymentsLobby/
    │   └── index.tsx
    ├── Category/
    │   └── index.tsx        # sketch-btn + cn()
    ├── ProductCard/
    │   └── index.tsx        # sketch-panel + Tailwind layout
    ├── PaymentsShop/
    │   ├── index.tsx        # composes header + body + cart
    │   ├── PaymentsShopHeader.tsx
    │   ├── PaymentsShopBody.tsx
    │   └── PaymentsShopCart.tsx
    └── PaymentsThankYou/
        └── index.tsx
```

**Order of concern:** `utils` → `hooks` → `components` → `types` (types may be imported everywhere; folder exists for shared shapes).

**No per-game `.css` unless necessary.** Styling is **Tailwind `className` + shared sketch utilities** from `frontend/src/games/sketch/` (import `{ SketchDefs } from "../sketch"` — loads `sketch.css`). Add a local `.css` file only for **global keyframes** or animations that Tailwind cannot express; otherwise omit `styles/` entirely.

### 8.2 Component decisions

| Decision | Rule |
|----------|------|
| Screen separation | One folder per screen; sub-parts split inside `PaymentsShop/` |
| Main logic | `PaymentsShop/index.tsx` wires children; heavy logic in `hooks/` + `utils/` |
| Window shell | `PaymentsWindow/index.tsx` only routes on `screen` enum |
| Unused a11y attrs | **Do not add** `role`, `aria-label`, `type`, etc. unless required for behavior |
| Styling | Shared `sketch` classes + Tailwind + `cn()` (§8.3–§8.4) |
| Buttons | `sketch-btn` variants — **not** shadcn `Button` |
| Sketch filter | `import { SketchDefs } from "../sketch"` — **not** a local copy |
| TypeScript shapes | **`interface`** for objects and component props (§8.5); `type` only for unions / aliases interfaces cannot express |
### 8.3 Sketch skin — shared `games/sketch` (required)

Match the arena hand-drawn look (Blackjack / Chicken Cross / World Canvas). Implementation:

```tsx
import { cn } from "@/lib/utils";
import { SketchDefs } from "../sketch";

export function PaymentsWindow() {
  return (
    <div className={cn("sketch flex h-full min-h-0 w-full flex-col")}>
      <SketchDefs />
      …
    </div>
  );
}
```

- **Root:** `className="sketch"` on `PaymentsWindow` (dot-grid paper + Gochi Hand via `sketch.css`)
- **Filter:** reuse `SketchDefs` from `frontend/src/games/sketch` (`#skRough`) — no local copy
- **Font:** Gochi Hand only (inherited from `.sketch`) — prices and TPS too; no Outfit / mono
- **Palette:** CSS variables on `.sketch` (`--sketch-ink`, `--sketch-accent`, `--sketch-felt`, …)

| UI piece | Classes |
|----------|---------|
| Lobby / thanks shell | `sketch-welcome`, `sketch-welcome__card sketch-panel sketch-stroke` |
| Title / copy | `sketch-title`, `sketch-eyebrow`, `sketch-note` |
| Primary CTA | `sketch-btn sketch-btn--go` |
| Back | `sketch-btn sketch-btn--ghost` |
| Secondary CTA | `sketch-btn sketch-btn--call` |
| Active category | `cn("sketch-btn", active && "sketch-btn--go")` |
| Product tile | `sketch-panel sketch-stroke` + Tailwind flex/grid |
| TPS / budget chip | `sketch-timer` or `sketch-note` |
| Cart bar | Tailwind layout + `border-[var(--sketch-felt)]` |

Reference: `frontend/src/games/sketch/sketch.css`, `frontend/src/games/blackjack/app/pages/Home.tsx`.

#### When to add a local `.css` file

| OK | Not OK |
|----|--------|
| `@keyframes` for a one-off animation | Duplicating sketch button/panel rules |
| Global `@container` quirk the game needs | Per-component color overrides already in `sketch.css` |

Otherwise: **Tailwind utilities in `className` only.**

### 8.4 Class names — `cn()` + Tailwind

Import:

```typescript
import { cn } from "@/lib/utils";
```

Merge sketch utilities, Tailwind layout, and conditional modifiers with `cn()`.

#### Default pattern

```tsx
// components/Category/index.tsx
import { cn } from "@/lib/utils";

export function Category({ label, active, onClick }: CategoryProps) {
  return (
    <button
      className={cn("sketch-btn", active && "sketch-btn--go")}
      onClick={onClick}
    >
      {label}
    </button>
  );
}
```

#### Long static layout

Put layout/spacing in Tailwind strings; keep ink chrome on sketch classes:

```tsx
<button
  className={cn(
    "sketch-panel sketch-stroke flex flex-col items-center gap-2 p-3",
    "transition-transform hover:-translate-y-0.5",
    disabled && "pointer-events-none opacity-45",
  )}
/>
```

#### Reusable styled UI → component folder

| UI piece | Component |
|----------|-----------|
| Category chip | `components/Category/` |
| Product tile | `components/ProductCard/` |
| Cart shell | `PaymentsShopCart.tsx` |

#### Anti-patterns (do not)

```tsx
// ❌ Per-game regularPayments.css duplicating sketch.css

// ❌ Local SketchDefs / custom rough filter id

// ❌ shadcn Button / Walrus text-arena-* tokens

// ❌ Long chained template literals — use cn()
className={`a ${b ? "x" : "y"} ${c ? "z" : "w"}`}
```

#### Decision checklist

| Situation | Use |
|-----------|-----|
| Conditional classes | `cn("base", flag && "modifier")` |
| Layout / spacing | Tailwind utilities |
| Ink chrome (buttons, panels, strokes) | `sketch-*` from `games/sketch` |
| Reused control | `components/<Name>/index.tsx` |
| Keyframe animation | Local `.css` only if Tailwind cannot do it |

### 8.5 Coding patterns

#### TypeScript — prefer `interface`

Use **`interface`** for every object shape and component props bag:

```typescript
// types/index.ts — unions stay `type` (interfaces cannot model these)
export type Screen = "lobby" | "shop" | "thankYou";
export type ProductCategory = "fresh" | "snacks" | "drinks";

export interface Product { … }
export interface CartLine extends Product { qty: number; }

// components/ProductCard/index.tsx
interface ProductCardProps {
  product: Product;
  onAdd: (product: Product) => void;
  disabled?: boolean;
}
```

| Use | Keyword |
|-----|---------|
| Object / props / extendable domain model | `interface` |
| String/number literal unions (`Screen`, `ProductCategory`) | `type` |
| Utility compositions interfaces cannot express (`Pick`, mapped types) | `type` |

Do **not** use `type Foo = { … }` for props or domain objects when an `interface` works.

- SDK imports in session utils: `import type` only where tests must stay React-free
- Hook owns: tunnel instance, transcript, screen state, telemetry refs, dispose on unmount
- `registerWindowDisposer` on window close
- Errors: user-visible string on shop/lobby; `console.error` for heartbeat failures
- No drive-by refactors outside `regularPayments/` + registry entry swap
- Conditional `className`: use `cn()` per §8.4

### 8.6 Registry migration

| Before | After |
|--------|-------|
| `id: "micro-payments"` | `id: "regular-payments"` |
| `name: "Micro Payments"` | `name: "Regular Payments"` |
| `microrPayments/` | `regularPayments/` (new); remove old package when shipped |

Update `frontend/src/games/index.ts` import. Retire NFT assets/copy.

---

## 9. On-chain API reference (v1)

### Open (lobby → Go shop)

```
Frontend: openRegularPaymentTunnel()
  → openAndFundSelfPlay()
  → buildOpenAndFundMany()
  → tunnel::create_and_fund_with_id<T>()
```

Parties: ephemeral shopper A + ephemeral shop B; user wallet funds `DEPOSIT_A + DEPOSIT_B`.

### Settle (shop → Pay now → done)

```
settleRegularPaymentTunnel()
  → tunnel.buildSettlementWithRoot(createdAt, transcript.root(), 0n)
  → POST /settle (label: "regular-payments")
  → fallback: closeCooperativeWithRoot()
```

### Off-chain

```
new PaymentsProtocol()
OffchainTunnel.selfPlay(protocol, tunnelId, userKey, shopKey, ...)
tunnel.step({ from: "A", amount: microUnit }, "A", { timestamp })
```

---

## 10. Testing

| Layer | File | Proves |
|-------|------|--------|
| Session core | `utils/sessionCore.test.ts` | Cart total, tick count, budget guards |
| Catalog | optional | Prices > 0, valid categories |
| Hook | manual / integration | Lobby open → shop → pay → thank you |
| Protocol | SDK existing `payments.test.ts` | Conservation (no duplicate) |

Run: `cd frontend && pnpm test` (project runner) + `cd sui-tunnel-ts && pnpm test`.

---

## 11. Implementation phases

| Phase | Deliverable | Gate |
|-------|-------------|------|
| **P0** | This design doc + registry id `regular-payments` | Reviewed |
| **P1** | `types`, `utils`, `hooks` skeleton | Tests pass |
| **P2** | `PaymentsLobby` + open tunnel | Go shop opens on testnet |
| **P3** | `PaymentsShop` full layout | Cart + categories |
| **P4** | Pay stream + settle + `PaymentsThankYou` | E2E receipt |
| **P5** | Telemetry + remove `microrPayments` | Arena TPS chart shows `regular-payments` |

---

## 12. Locked decisions

| Question | Decision |
|----------|----------|
| App id | `regular-payments` |
| Replace micro payments | Yes — new package, no NFT/machine UX |
| Open timing | **Lobby / Go shop** (not Pay now) |
| Back from shop | **UI only** → lobby; no settle |
| Protocol | **`payments.v1`** — no new Move in v1 |
| On-chain open/close | **`tunnel::create_and_fund`** + **`close_cooperative_with_root`** |
| `example_payment_channel` | Conceptual reference only; do not wire |
| Theme | Shared `games/sketch` + Tailwind + `cn()` (Gochi Hand) |
| Component layout | Separate files per §8.1 |
| Thank you | 3s auto-return + Go lobby button |
| v1 engine | `OffchainTunnel.selfPlay` |
| v2 | Relay merchant bot + honest network TPS label |

---

## 13. Related docs

- [adding-a-tunnel-game.md](../guide/adding-a-tunnel-game.md) — protocol contract, TPS heartbeat
- [ARCHITECTURE.md](./ARCHITECTURE.md) — arena baseline
- `sui-tunnel-ts/src/protocol/payments.ts` — protocol reference
- `sui_tunnel/sources/examples/example_api_credits.move` — usage → settle pattern
- `sui_tunnel/sources/examples/example_payment_channel.move` — channel mental model
- ADR-0010 (MTPS), ADR-0007 (settle), ADR-0013 (address balance stake)

---

## 14. Payment app roadmap (context)

Regular Payments is **app #1** of three planned payment-category apps:

| App | Example module | Co-sign per charge |
|-----|----------------|-------------------|
| **Regular Payments** (this) | `tunnel` + `payments.v1` | Yes |
| Agent micropayments | `example_agent_micropayments` | Yes (M2M) |
| Agent allowance | `example_agent_allowance` | No (pull / cap) |

Do not merge these into one UI.