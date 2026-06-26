import { cn } from "@/lib/utils";
import { formatMtps } from "../../utils";
import { useRegularPaymentsSession } from "../../hooks/useRegularPaymentsSession";

interface PaymentsShopHeaderProps {
  session: ReturnType<typeof useRegularPaymentsSession>;
}

export function PaymentsShopHeader({ session }: PaymentsShopHeaderProps) {
  const progressPct =
    session.busy && session.payTarget > 0n
      ? Math.min(
          100,
          (Number(session.paidSoFar) / Number(session.payTarget)) * 100,
        )
      : 0;

  return (
    <header
      className={cn(
        "shrink-0 border-b border-dashed border-(--sketch-ink)/15",
        "px-[clamp(8px,2.4cqmin,14px)] py-[clamp(8px,2cqmin,12px)]",
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <button
          className={cn("sketch-btn sketch-btn--ghost")}
          disabled={session.busy}
          onClick={session.goLobby}
        >
          ← Back
        </button>
        <div className="flex items-center gap-2">
          <span className="sketch-note text-[clamp(10px,2.4cqmin,12px)]">
            {`${formatMtps(session.budgetRemaining)} / ${formatMtps(session.depositBudget)} MTPS`}
          </span>
          <span className="sketch-timer text-[clamp(10px,2.4cqmin,12px)]">
            {session.busy ? `TPS ${session.rollingTps}` : "TPS —"}
          </span>
        </div>
      </div>

      {session.busy && session.payTarget > 0n && (
        <div className="mt-2">
          <div
            className={cn(
              "h-2 overflow-hidden rounded-sm border border-(--sketch-ink)/20",
              "bg-(--sketch-paper)",
            )}
          >
            <div
              className="h-full bg-(--sketch-felt) transition-[width] duration-75"
              style={{ width: `${progressPct}%` }}
            />
          </div>
          <p className="sketch-note mt-1 text-[clamp(9px,2.2cqmin,11px)]">
            Paid {formatMtps(session.paidSoFar)} /{" "}
            {formatMtps(session.payTarget)} MTPS
          </p>
        </div>
      )}

      {session.busy && (
        <p className="sketch-note mt-2 text-[clamp(10px,2.4cqmin,12px)]">
          Settling on-chain…
        </p>
      )}
    </header>
  );
}
