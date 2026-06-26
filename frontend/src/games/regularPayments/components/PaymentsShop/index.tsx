import { cn } from "@/lib/utils";
import type { useRegularPaymentsSession } from "../../hooks/useRegularPaymentsSession";
import { PaymentsShopBody } from "./PaymentsShopBody";
import { PaymentsShopCart } from "./PaymentsShopCart";
import { PaymentsShopHeader } from "./PaymentsShopHeader";

interface PaymentsShopProps {
  session: ReturnType<typeof useRegularPaymentsSession>;
}

export function PaymentsShop({ session }: PaymentsShopProps) {
  return (
    <div className={cn("flex h-full min-h-0 flex-col")}>
      <PaymentsShopHeader session={session} />

      {session.error && (
        <p
          className={cn(
            "sketch-note shrink-0 px-[clamp(8px,2.4cqmin,14px)]",
            "text-(--sketch-felt)",
          )}
        >
          {session.error}
        </p>
      )}

      <PaymentsShopBody busy={session.busy} addToCart={session.addToCart} />

      <PaymentsShopCart session={session} />
    </div>
  );
}
