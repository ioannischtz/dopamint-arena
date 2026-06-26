import { cn } from "@/lib/utils";
import { formatGrammarLength, formatMtps } from "../../utils";
import { useRegularPaymentsSession } from "../../hooks/useRegularPaymentsSession";
import { useState } from "react";

interface PaymentsShopCartProps {
  session: ReturnType<typeof useRegularPaymentsSession>;
}

export function PaymentsShopCart({ session }: PaymentsShopCartProps) {
  const canPay = session.itemCount > 0 && !session.busy;

  const [expanded, setExpanded] = useState(false);

  return (
    <div
      className={cn(
        "shrink-0 border-t-[3px] border-(--sketch-felt)",
        "bg-[color-mix(in_srgb,var(--sketch-felt-fill)_55%,var(--sketch-paper))]",
        session.busy && "pointer-events-none opacity-80",
      )}
    >
      <button
        onClick={() => setExpanded((prev) => !prev)}
        className={cn(
          "flex w-full items-center gap-2 px-[clamp(10px,2.6cqmin,14px)]",
          "py-[clamp(8px,2cqmin,12px)] text-[clamp(12px,3cqmin,15px)]",
        )}
      >
        <span>🛒</span>

        <span>
          {`${session.itemCount} ${formatGrammarLength("item", session.itemCount)} · ${formatMtps(session.cartTotal)} MTPS`}
        </span>

        <span className="ml-auto">{expanded ? "▼" : "▲"}</span>
      </button>

      <ul
        className={cn(
          "max-h-30 flex-col gap-2 overflow-y-auto px-[clamp(10px,2.6cqmin,14px)]",
          "pb-[clamp(6px,1.6cqmin,10px)]",
          expanded ? "flex" : "hidden",
        )}
      >
        {session.cart.map((line) => (
          <li
            key={line.id}
            className={cn(
              "sketch-panel sketch-stroke flex items-center gap-2",
              "px-2 py-1.5",
            )}
          >
            <span className="text-lg leading-none">{line.emoji}</span>

            <span className="min-w-0 flex-1 truncate text-[clamp(10px,2.6cqmin,12px)]">
              {line.qty}× {line.name}
            </span>

            <span className="sketch-note shrink-0 text-[clamp(10px,2.4cqmin,12px)]">
              {formatMtps(line.priceMtps * BigInt(line.qty))}
            </span>
          </li>
        ))}
      </ul>

      <div
        className={cn(
          "flex gap-2 px-[clamp(10px,2.6cqmin,14px)]",
          "pb-[clamp(10px,2.6cqmin,14px)] pt-1",
        )}
      >
        <button
          className={cn("sketch-btn sketch-btn--go w-full py-3 font-bold")}
          disabled={!canPay}
          onClick={session.payNow}
        >
          {(function () {
            switch (session.phase) {
              case "paying":
                return "Paying…";

              case "settling":
                return "Settling…";

              default:
                return "Pay now";
            }
          })()}
        </button>
      </div>
    </div>
  );
}
