import { cn } from "@/lib/utils";
import { formatMtps } from "../../utils";

interface PaymentsLobbyProps {
  depositBudget: bigint;
  walletConnected: boolean;
  opening: boolean;
  error: string | null;
  onGoShop: () => void;
}

export function PaymentsLobby({
  depositBudget,
  walletConnected,
  opening,
  error,
  onGoShop,
}: PaymentsLobbyProps) {
  const disabled = !walletConnected || opening;

  return (
    <div className="sketch-welcome h-full min-h-0">
      <div
        className={cn(
          "sketch-welcome__card sketch-panel sketch-stroke",
          "w-full max-w-sm",
        )}
      >
        <div className="sketch-welcome__head">
          <span className="sketch-eyebrow">Off-chain checkout</span>
          <h1 className="sketch-title">Tunnel Mart</h1>
        </div>

        <p className="sketch-note">
          Link your wallet, pick groceries from the aisles, and pay with
          co-signed micro-payments over a Sui tunnel — one open, one settle.
        </p>

        <p className="sketch-note">
          Demo budget: {formatMtps(depositBudget)} MTPS
        </p>

        {!walletConnected && (
          <p className="sketch-note text-(--sketch-felt)">
            Connect your wallet to go shopping.
          </p>
        )}

        {error && <p className="sketch-note text-(--sketch-felt)">{error}</p>}

        <div className="sketch-welcome__actions w-full max-w-none">
          <button
            className={cn("sketch-btn sketch-btn--go w-full py-3 font-bold")}
            disabled={disabled}
            onClick={onGoShop}
          >
            {opening ? "Opening tunnel…" : "Go shop"}
          </button>
        </div>
      </div>
    </div>
  );
}
