export const ORDER_STATUSES = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED",
] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

export interface OrderTimestamps {
  statusOverride: string | null;
  placedAt: Date;
  acceptedAt: Date;
  preparingAt: Date;
  outForDeliveryAt: Date;
  deliveredAt: Date;
  cancelledAt: Date | null;
}

export function getTimeScale(): number {
  const raw = Number(process.env.TIME_SCALE);
  return Number.isFinite(raw) && raw > 0 ? raw : 1;
}

/**
 * Generates stage timestamps from placedAt and etaMinutes so status derives
 * purely from Postgres timestamps (serverless-friendly, no background timers).
 * TIME_SCALE speeds up transitions for demos and tests (e.g. 60 = 1 min per sec).
 */
export function buildOrderTimestamps(
  placedAt: Date,
  etaMinutes: number,
  timeScale = getTimeScale()
) {
  const scale = Number.isFinite(timeScale) && timeScale > 0 ? timeScale : 1;
  const safeEta = Math.max(10, Math.round(etaMinutes));
  const acceptedMs = (60 * 1000) / scale; // +1 min / scale
  const preparingMs = (3 * 60 * 1000) / scale; // +3 min / scale
  const outForDeliveryMin = Math.max(5, Math.round(safeEta * 0.5));
  const outForDeliveryMs = (outForDeliveryMin * 60 * 1000) / scale;
  const deliveredMs = (safeEta * 60 * 1000) / scale;

  return {
    placedAt,
    acceptedAt: new Date(placedAt.getTime() + acceptedMs),
    preparingAt: new Date(placedAt.getTime() + preparingMs),
    outForDeliveryAt: new Date(placedAt.getTime() + outForDeliveryMs),
    deliveredAt: new Date(placedAt.getTime() + deliveredMs),
  };
}

export function deriveOrderStatus(
  order: OrderTimestamps,
  now: Date = new Date()
): OrderStatus {
  if (order.statusOverride === "CANCELLED") {
    return "CANCELLED";
  }

  const t = now.getTime();
  if (t >= order.deliveredAt.getTime()) return "DELIVERED";
  if (t >= order.outForDeliveryAt.getTime()) return "OUT_FOR_DELIVERY";
  if (t >= order.preparingAt.getTime()) return "PREPARING";
  if (t >= order.acceptedAt.getTime()) return "ACCEPTED";
  return "PLACED";
}

export function canCancelStatus(status: OrderStatus): boolean {
  return status === "PLACED" || status === "ACCEPTED";
}
