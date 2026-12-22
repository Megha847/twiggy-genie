import { and, desc, eq, isNull } from "drizzle-orm";
import { getDb, orderPreviews } from "@/db";
import type { PublicUser } from "./auth";
import { isPreviewStillValid } from "./confirmation";
import { computeCartHash, HIGH_VALUE_THRESHOLD } from "./safety";
import {
  callPlaceOrderViaMcp,
  type ConnectedGenieMcp,
  type McpToolTraceEvent,
} from "./genie-mcp";
import { viewCart, type OrderViewResult } from "@/services/commerce";

export interface PreviewStateView {
  previewId: string;
  restaurantId: string;
  restaurantName: string;
  totalAmount: number;
  etaMinutes: number;
  deliveryAddress: string;
  items: Array<{
    dishId: string;
    dishName: string;
    unitPrice: number;
    quantity: number;
    lineTotal: number;
  }>;
  warnings: string[];
  requiresBudgetAck: boolean;
  requiresHighValueConfirmation: boolean;
  highValueAwaitingSecondConfirm: boolean;
  expiresAt: string;
}

export async function getLatestActivePreview(
  user: PublicUser,
  now: Date = new Date()
): Promise<PreviewStateView | null> {
  const db = getDb();
  const [preview] = await db
    .select()
    .from(orderPreviews)
    .where(
      and(
        eq(orderPreviews.userId, user.id),
        isNull(orderPreviews.usedAt),
        isNull(orderPreviews.dismissedAt)
      )
    )
    .orderBy(desc(orderPreviews.createdAt))
    .limit(1);

  if (!preview) return null;

  const cart = await viewCart(user, { now });
  const cartHash =
    cart.restaurant && cart.items.length > 0
      ? computeCartHash(cart.restaurant.id, cart.items)
      : null;

  const valid = isPreviewStillValid(
    preview,
    {
      restaurantId: cart.restaurant?.id ?? null,
      totalAmount: cart.totalAmount,
      cartHash,
      itemCount: cart.itemCount,
    },
    now
  );

  if (!valid.valid) return null;

  return {
    previewId: preview.id,
    restaurantId: preview.restaurantId,
    restaurantName: cart.restaurant?.name ?? preview.restaurantId,
    totalAmount: preview.totalAmount,
    etaMinutes: preview.etaMinutes,
    deliveryAddress: preview.deliveryAddress,
    items: preview.itemsSnapshot.map((i) => ({
      dishId: i.dishId,
      dishName: i.dishName,
      unitPrice: i.unitPrice,
      quantity: i.quantity,
      lineTotal: i.lineTotal,
    })),
    warnings: preview.warnings,
    requiresBudgetAck: preview.requiresBudgetAck,
    requiresHighValueConfirmation: preview.requiresHighValueConfirmation,
    highValueAwaitingSecondConfirm:
      preview.totalAmount > HIGH_VALUE_THRESHOLD && preview.highValueAckedAt != null,
    expiresAt: preview.expiresAt.toISOString(),
  };
}

export async function dismissPreview(
  user: PublicUser,
  previewId?: string
): Promise<void> {
  const db = getDb();
  if (previewId) {
    await db
      .update(orderPreviews)
      .set({ dismissedAt: new Date() })
      .where(
        and(
          eq(orderPreviews.id, previewId),
          eq(orderPreviews.userId, user.id),
          isNull(orderPreviews.usedAt)
        )
      );
    return;
  }

  await db
    .update(orderPreviews)
    .set({ dismissedAt: new Date() })
    .where(
      and(
        eq(orderPreviews.userId, user.id),
        isNull(orderPreviews.usedAt),
        isNull(orderPreviews.dismissedAt)
      )
    );
}

export type ConfirmExecutionResult =
  | {
      status: "needs_second_confirm";
      message: string;
      preview: PreviewStateView;
    }
  | {
      status: "placed";
      message: string;
      order: OrderViewResult;
      trace: McpToolTraceEvent;
    }
  | {
      status: "rejected";
      message: string;
      code: string;
      trace?: McpToolTraceEvent;
    };

/**
 * Code-only confirmation executor. Called ONLY after a Confirm button click
 * or a strict "confirm" text reply to the latest valid preview.
 * Handles the second explicit confirmation required for orders above ₹2,000.
 */
export async function executeUserConfirmation(
  user: PublicUser,
  mcp: ConnectedGenieMcp,
  options: { previewId?: string; now?: Date } = {}
): Promise<ConfirmExecutionResult> {
  const db = getDb();
  const now = options.now ?? new Date();

  const [preview] = await db
    .select()
    .from(orderPreviews)
    .where(
      options.previewId
        ? and(
            eq(orderPreviews.id, options.previewId),
            eq(orderPreviews.userId, user.id)
          )
        : and(
            eq(orderPreviews.userId, user.id),
            isNull(orderPreviews.usedAt),
            isNull(orderPreviews.dismissedAt)
          )
    )
    .orderBy(desc(orderPreviews.createdAt))
    .limit(1);

  const cart = await viewCart(user, { now });
  const cartHash =
    cart.restaurant && cart.items.length > 0
      ? computeCartHash(cart.restaurant.id, cart.items)
      : null;

  const valid = isPreviewStillValid(
    preview ?? null,
    {
      restaurantId: cart.restaurant?.id ?? null,
      totalAmount: cart.totalAmount,
      cartHash,
      itemCount: cart.itemCount,
    },
    now
  );

  if (!valid.valid || !preview) {
    const reason = !valid.valid ? valid.reason : "No active order preview exists.";
    return {
      status: "rejected",
      code: "PREVIEW_INVALID",
      message: `${reason} Please ask Genie to preview your cart again before confirming.`,
    };
  }

  // Second explicit confirmation required for orders above ₹2,000!
  const isHighValue = preview.totalAmount > HIGH_VALUE_THRESHOLD;
  if (isHighValue && !preview.highValueAckedAt) {
    await db
      .update(orderPreviews)
      .set({ highValueAckedAt: now })
      .where(
        and(eq(orderPreviews.id, preview.id), eq(orderPreviews.userId, user.id))
      );

    const updatedView = await getLatestActivePreview(user, now);
    return {
      status: "needs_second_confirm",
      message: `This is a high-value order of ₹${preview.totalAmount} (above ₹${HIGH_VALUE_THRESHOLD}). Please confirm a **second time** by clicking "Confirm ₹${preview.totalAmount} Order" or replying "yes" again to place it.`,
      preview: updatedView!,
    };
  }

  const res = await callPlaceOrderViaMcp(mcp, {
    confirmationId: preview.id,
    acknowledgeOverBudget: preview.requiresBudgetAck || undefined,
    confirmHighValue: isHighValue || undefined,
  });

  if (res.error || !res.order) {
    return {
      status: "rejected",
      code: res.error?.code ?? "PLACE_ORDER_FAILED",
      message:
        res.error?.message ??
        "Could not place the order. Please preview your cart again.",
      trace: res.trace,
    };
  }

  return {
    status: "placed",
    message: `Order **${res.order.id}** placed at **${res.order.restaurantName}** for **₹${res.order.totalAmount}**!\n\n- Status: ${res.order.status}\n- Estimated ETA: ${res.order.etaMinutes} min\n- Delivery address: ${res.order.deliveryAddress}`,
    order: res.order,
    trace: res.trace,
  };
}
