import { describe, expect, it } from "vitest";
import {
  calculateCartEtaMinutes,
  calculateDishEtaMinutes,
  calculateTravelMinutes,
  haversineDistanceKm,
} from "@/lib/eta";
import { checkRestaurantOpen, isWithinOpenHoursIst } from "@/lib/hours";
import {
  buildOrderTimestamps,
  canCancelStatus,
  deriveOrderStatus,
} from "@/lib/order-lifecycle";
import {
  buildEffectiveConstraints,
  checkDishSafety,
  computeCartHash,
  isDishAllowedForDiet,
  strictestDiet,
} from "@/lib/safety";

describe("diet & allergen safety rules", () => {
  const vegPlain = { id: "D1", name: "Dal", vegType: "veg", jainFriendly: false, allergens: [] };
  const vegJain = { id: "D2", name: "Jain Dal", vegType: "veg", jainFriendly: true, allergens: [] };
  const eggDish = { id: "D3", name: "Egg Curry", vegType: "egg", jainFriendly: false, allergens: ["egg"] };
  const nonvegDish = { id: "D4", name: "Chicken", vegType: "nonveg", jainFriendly: false, allergens: [] };
  const peanutDish = { id: "D5", name: "Satay", vegType: "veg", jainFriendly: true, allergens: ["peanut"] };

  it("enforces exact diet rules for all four diets", () => {
    expect(isDishAllowedForDiet(vegPlain, "veg")).toBe(true);
    expect(isDishAllowedForDiet(vegJain, "veg")).toBe(true);
    expect(isDishAllowedForDiet(eggDish, "veg")).toBe(false);
    expect(isDishAllowedForDiet(nonvegDish, "veg")).toBe(false);

    expect(isDishAllowedForDiet(vegJain, "jain")).toBe(true);
    expect(isDishAllowedForDiet(vegPlain, "jain")).toBe(false);
    expect(isDishAllowedForDiet(eggDish, "jain")).toBe(false);
    expect(isDishAllowedForDiet(nonvegDish, "jain")).toBe(false);

    expect(isDishAllowedForDiet(vegPlain, "eggetarian")).toBe(true);
    expect(isDishAllowedForDiet(eggDish, "eggetarian")).toBe(true);
    expect(isDishAllowedForDiet(nonvegDish, "eggetarian")).toBe(false);

    expect(isDishAllowedForDiet(nonvegDish, "nonveg")).toBe(true);
  });

  it("blocks allergens regardless of diet", () => {
    const res = checkDishSafety(peanutDish, { diet: "jain", excludedAllergens: ["peanut"] });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe("ALLERGEN_VIOLATION");
      expect(res.message).toContain("peanut");
    }
  });

  it("always picks the strictest diet and merges allergens", () => {
    expect(strictestDiet("veg", "nonveg")).toBe("veg");
    expect(strictestDiet("veg", "jain")).toBe("jain");
    expect(strictestDiet("eggetarian", "nonveg")).toBe("eggetarian");

    const eff = buildEffectiveConstraints(
      { diet: "veg", allergens: ["dairy"] },
      { sessionDiet: "nonveg", excludedAllergens: ["peanut"], maxTotal: 300 }
    );
    expect(eff.diet).toBe("veg");
    expect(eff.excludedAllergens).toEqual(["dairy", "peanut"]);
    expect(eff.maxTotal).toBe(300);
  });

  it("computes order-independent cart hashes sensitive to items, quantities, and prices", () => {
    const h1 = computeCartHash("R001", [
      { dishId: "D0001", quantity: 1, unitPrice: 100 },
      { dishId: "D0002", quantity: 2, unitPrice: 200 },
    ]);
    const h2 = computeCartHash("R001", [
      { dishId: "D0002", quantity: 2, unitPrice: 200 },
      { dishId: "D0001", quantity: 1, unitPrice: 100 },
    ]);
    const hQtyChanged = computeCartHash("R001", [
      { dishId: "D0001", quantity: 2, unitPrice: 100 },
      { dishId: "D0002", quantity: 2, unitPrice: 200 },
    ]);
    const hPriceChanged = computeCartHash("R001", [
      { dishId: "D0001", quantity: 1, unitPrice: 101 },
      { dishId: "D0002", quantity: 2, unitPrice: 200 },
    ]);

    expect(h1).toBe(h2);
    expect(h1).not.toBe(hQtyChanged);
    expect(h1).not.toBe(hPriceChanged);
  });
});

describe("ETA calculations", () => {
  it("computes haversine distance and travel minutes at configurable speed", () => {
    // Roughly 1 degree lat is ~111.19 km
    const dist = haversineDistanceKm(
      { lat: 12.97, lng: 77.59 },
      { lat: 13.0, lng: 77.59 }
    );
    expect(dist).toBeGreaterThan(3.2);
    expect(dist).toBeLessThan(3.5);

    const at20 = calculateTravelMinutes(
      { lat: 12.97, lng: 77.59 },
      { lat: 13.0, lng: 77.59 },
      20
    );
    const at40 = calculateTravelMinutes(
      { lat: 12.97, lng: 77.59 },
      { lat: 13.0, lng: 77.59 },
      40
    );
    expect(at20.travelMinutes).toBe(11);
    expect(at40.travelMinutes).toBe(6);
  });

  it("uses longest prep_minutes plus travel for cart ETA", () => {
    expect(calculateDishEtaMinutes(12, 8)).toBe(20);
    expect(calculateCartEtaMinutes([10, 25, 15], 8)).toBe(33);
    expect(calculateCartEtaMinutes([], 8)).toBe(8);
  });
});

describe("open hours (IST) including overnight windows", () => {
  // Helper: construct a Date corresponding to a given IST hour:minute
  function istDate(hour: number, minute: number): Date {
    const utcMs = Date.UTC(2026, 5, 15, hour, minute, 0) - 5.5 * 60 * 60 * 1000;
    return new Date(utcMs);
  }

  it("handles standard daytime windows", () => {
    expect(isWithinOpenHoursIst("10:00-23:00", istDate(10, 0))).toBe(true);
    expect(isWithinOpenHoursIst("10:00-23:00", istDate(22, 59))).toBe(true);
    expect(isWithinOpenHoursIst("10:00-23:00", istDate(23, 0))).toBe(false);
    expect(isWithinOpenHoursIst("10:00-23:00", istDate(9, 30))).toBe(false);
  });

  it("handles overnight windows like 18:00-02:00", () => {
    expect(isWithinOpenHoursIst("18:00-02:00", istDate(17, 59))).toBe(false);
    expect(isWithinOpenHoursIst("18:00-02:00", istDate(18, 0))).toBe(true);
    expect(isWithinOpenHoursIst("18:00-02:00", istDate(23, 30))).toBe(true);
    expect(isWithinOpenHoursIst("18:00-02:00", istDate(0, 45))).toBe(true);
    expect(isWithinOpenHoursIst("18:00-02:00", istDate(1, 59))).toBe(true);
    expect(isWithinOpenHoursIst("18:00-02:00", istDate(2, 0))).toBe(false);
    expect(isWithinOpenHoursIst("18:00-02:00", istDate(12, 0))).toBe(false);
  });

  it("always rejects isOpen: false even when open_hours check is disabled", () => {
    const res = checkRestaurantOpen(
      { isOpen: false, openHours: "10:00-23:00" },
      { now: istDate(13, 0), enforceOpenHours: false }
    );
    expect(res.open).toBe(false);

    const openRes = checkRestaurantOpen(
      { isOpen: true, openHours: "18:00-02:00" },
      { now: istDate(13, 0), enforceOpenHours: false }
    );
    expect(openRes.open).toBe(true);

    const closedByHours = checkRestaurantOpen(
      { isOpen: true, openHours: "18:00-02:00" },
      { now: istDate(13, 0), enforceOpenHours: true }
    );
    expect(closedByHours.open).toBe(false);
  });
});

describe("order lifecycle derived from timestamps", () => {
  it("transitions through all 5 states and only allows cancel in PLACED/ACCEPTED", () => {
    const placedAt = new Date("2026-06-15T12:00:00.000Z");
    const ts = buildOrderTimestamps(placedAt, 30);
    const base = { ...ts, statusOverride: null, cancelledAt: null };

    const sPlaced = deriveOrderStatus(base, new Date(placedAt.getTime() + 10_000));
    const sAccepted = deriveOrderStatus(base, new Date(ts.acceptedAt.getTime()));
    const sPreparing = deriveOrderStatus(base, new Date(ts.preparingAt.getTime()));
    const sOut = deriveOrderStatus(base, new Date(ts.outForDeliveryAt.getTime()));
    const sDelivered = deriveOrderStatus(base, new Date(ts.deliveredAt.getTime()));
    const sCancelled = deriveOrderStatus(
      { ...base, statusOverride: "CANCELLED", cancelledAt: placedAt },
      ts.deliveredAt
    );

    expect(sPlaced).toBe("PLACED");
    expect(sAccepted).toBe("ACCEPTED");
    expect(sPreparing).toBe("PREPARING");
    expect(sOut).toBe("OUT_FOR_DELIVERY");
    expect(sDelivered).toBe("DELIVERED");
    expect(sCancelled).toBe("CANCELLED");

    expect(canCancelStatus("PLACED")).toBe(true);
    expect(canCancelStatus("ACCEPTED")).toBe(true);
    expect(canCancelStatus("PREPARING")).toBe(false);
    expect(canCancelStatus("OUT_FOR_DELIVERY")).toBe(false);
    expect(canCancelStatus("DELIVERED")).toBe(false);
    expect(canCancelStatus("CANCELLED")).toBe(false);
  });

  it("scales stage transition times when TIME_SCALE is set", () => {
    const placedAt = new Date("2026-06-15T12:00:00.000Z");
    const tsFast = buildOrderTimestamps(placedAt, 30, 60);
    // At 60x, 1 min -> 1 sec, 3 min -> 3 sec, 15 min -> 15 sec, 30 min -> 30 sec
    expect(tsFast.acceptedAt.getTime() - placedAt.getTime()).toBe(1000);
    expect(tsFast.preparingAt.getTime() - placedAt.getTime()).toBe(3000);
    expect(tsFast.outForDeliveryAt.getTime() - placedAt.getTime()).toBe(15_000);
    expect(tsFast.deliveredAt.getTime() - placedAt.getTime()).toBe(30_000);
  });
});
