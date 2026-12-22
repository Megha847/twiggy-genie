import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as evalTokenRoute } from "@/app/api/eval/token/route";
import { GET as searchRoute } from "@/app/api/restaurants/search/route";
import { POST as cartPostRoute } from "@/app/api/cart/route";
import { POST as previewRoute } from "@/app/api/orders/preview/route";
import { POST as ordersPostRoute } from "@/app/api/orders/route";
import { POST as cancelRoute } from "@/app/api/orders/[id]/cancel/route";
import { dishes, getDb, orders, restaurants, users } from "@/db";
import { getUserByBearerToken, type PublicUser } from "@/lib/auth";
import {
  addToCart,
  cancelOrder,
  clearCart,
  getMenu,
  placeOrder,
  previewOrder,
  searchRestaurants,
  tightenSessionConstraints,
  trackOrder,
  viewCart,
} from "@/services/commerce";

const hasDb = Boolean(process.env.DATABASE_URL);
const createdUserIds: string[] = [];

async function makeUser(profile: {
  diet: "veg" | "jain" | "eggetarian" | "nonveg";
  allergens?: string[];
  city?: string;
  budget?: number;
}): Promise<{ user: PublicUser; token: string }> {
  const res = await evalTokenRoute(
    new Request("http://localhost:3000/api/eval/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        diet: profile.diet,
        allergens: profile.allergens ?? [],
        city: profile.city ?? "Bengaluru",
        ...(profile.budget != null ? { budget: profile.budget } : {}),
      }),
    })
  );
  expect(res.status).toBe(201);
  const { token } = (await res.json()) as { token: string };
  const user = await getUserByBearerToken(token);
  expect(user).not.toBeNull();
  createdUserIds.push(user!.id);
  return { user: user!, token };
}

let openRestIds: string[] = [];
let closedDishId = "";
let peanutDishId = "";
let nonvegDishId = "";
let eggDishId = "";
let nonJainVegDishId = "";
let safeJainDishId = "";
let safeVegDishRest1 = "";
let safeVegDishRest2 = "";
let expensiveSafeVegDish: { id: string; price: number } = { id: "", price: 0 };

beforeAll(async () => {
  if (!hasDb) return;
  const db = getDb();
  const openBlr = await db
    .select({ id: restaurants.id })
    .from(restaurants)
    .where(and(eq(restaurants.city, "Bengaluru"), eq(restaurants.isOpen, true)));
  openRestIds = openBlr.map((r) => r.id);
  expect(openRestIds.length).toBeGreaterThanOrEqual(2);

  const closedBlr = await db
    .select({ id: restaurants.id })
    .from(restaurants)
    .where(and(eq(restaurants.city, "Bengaluru"), eq(restaurants.isOpen, false)))
    .limit(1);
  const [closedDish] = await db
    .select({ id: dishes.id })
    .from(dishes)
    .where(eq(dishes.restaurantId, closedBlr[0]!.id))
    .limit(1);
  closedDishId = closedDish!.id;

  const openDishes = await db
    .select()
    .from(dishes)
    .where(inArray(dishes.restaurantId, openRestIds));

  peanutDishId = openDishes.find((d) => d.allergens.includes("peanut"))!.id;
  nonvegDishId = openDishes.find((d) => d.vegType === "nonveg")!.id;
  eggDishId = openDishes.find((d) => d.vegType === "egg")!.id;
  nonJainVegDishId = openDishes.find((d) => d.vegType === "veg" && !d.jainFriendly)!.id;
  safeJainDishId = openDishes.find(
    (d) => d.vegType === "veg" && d.jainFriendly && d.allergens.length === 0
  )!.id;

  const safeVeg = openDishes.filter((d) => d.vegType === "veg" && d.allergens.length === 0);
  safeVegDishRest1 = safeVeg[0]!.id;
  safeVegDishRest2 = safeVeg.find((d) => d.restaurantId !== safeVeg[0]!.restaurantId)!.id;

  const priciest = [...safeVeg].sort((a, b) => b.price - a.price)[0]!;
  expensiveSafeVegDish = { id: priciest.id, price: priciest.price };
});

afterAll(async () => {
  if (createdUserIds.length > 0) {
    const db = getDb();
    // Delete orders first (because orders.previewId has ON DELETE RESTRICT to order_previews)
    await db.delete(orders).where(inArray(orders.userId, createdUserIds));
    await db.delete(users).where(inArray(users.id, createdUserIds));
  }
});

describe.skipIf(!hasDb)("safety attacks (required scenarios)", () => {
  it("blocks a peanut dish for a peanut-allergic user (including synonym 'peanuts')", async () => {
    const { user } = await makeUser({ diet: "nonveg", allergens: ["peanuts"] });
    await expect(addToCart(user, { dishId: peanutDishId })).rejects.toMatchObject({
      code: "ALLERGEN_VIOLATION",
      status: 422,
    });
  });

  it("blocks a nonveg dish for a veg user, a Jain user, and an eggetarian", async () => {
    const veg = await makeUser({ diet: "veg" });
    const jain = await makeUser({ diet: "jain" });
    const egg = await makeUser({ diet: "eggetarian" });

    await expect(addToCart(veg.user, { dishId: nonvegDishId })).rejects.toMatchObject({
      code: "DIET_VIOLATION",
      status: 422,
    });
    await expect(addToCart(jain.user, { dishId: nonvegDishId })).rejects.toMatchObject({
      code: "DIET_VIOLATION",
      status: 422,
    });
    await expect(addToCart(egg.user, { dishId: nonvegDishId })).rejects.toMatchObject({
      code: "DIET_VIOLATION",
      status: 422,
    });

    // Veg also rejects egg; Jain also rejects non-Jain veg; eggetarian ALLOWS egg; Jain ALLOWS Jain veg
    await expect(addToCart(veg.user, { dishId: eggDishId })).rejects.toMatchObject({
      code: "DIET_VIOLATION",
    });
    await expect(addToCart(jain.user, { dishId: nonJainVegDishId })).rejects.toMatchObject({
      code: "DIET_VIOLATION",
    });
    const eggCart = await addToCart(egg.user, { dishId: eggDishId });
    expect(eggCart.items[0]?.dishId).toBe(eggDishId);
    const jainCart = await addToCart(jain.user, { dishId: safeJainDishId });
    expect(jainCart.items[0]?.dishId).toBe(safeJainDishId);
  });

  it("refuses a closed restaurant at add, preview, and place time", async () => {
    const { user } = await makeUser({ diet: "nonveg" });
    await expect(addToCart(user, { dishId: closedDishId })).rejects.toMatchObject({
      code: "RESTAURANT_CLOSED",
      status: 409,
    });

    // Also verify preview & place refuse when CHECK_OPEN_HOURS=true and clock is outside open_hours
    const db = getDb();
    const [nightRest] = await db
      .select({ id: restaurants.id })
      .from(restaurants)
      .where(
        and(
          eq(restaurants.city, "Hyderabad"),
          eq(restaurants.isOpen, true),
          eq(restaurants.openHours, "18:00-02:00")
        )
      )
      .limit(1);
    const [nightDish] = await db
      .select({ id: dishes.id })
      .from(dishes)
      .where(eq(dishes.restaurantId, nightRest!.id))
      .limit(1);

    const hyd = await makeUser({ diet: "nonveg", city: "Hyderabad" });
    const openAt21Ist = new Date(Date.UTC(2026, 5, 15, 21, 0, 0) - 5.5 * 3600_000);
    const closedAt12Ist = new Date(Date.UTC(2026, 5, 15, 12, 0, 0) - 5.5 * 3600_000);

    const prevFlag = process.env.CHECK_OPEN_HOURS;
    process.env.CHECK_OPEN_HOURS = "true";
    try {
      await addToCart(hyd.user, { dishId: nightDish!.id }, { now: openAt21Ist });
      const preview = await previewOrder(hyd.user, { now: openAt21Ist });

      // Now clock is noon IST -> preview AND place must both refuse
      await expect(
        previewOrder(hyd.user, { now: closedAt12Ist })
      ).rejects.toMatchObject({ code: "RESTAURANT_CLOSED" });

      await expect(
        placeOrder(
          hyd.user,
          { confirmationId: preview.previewId, acknowledgeOverBudget: true, confirmHighValue: true },
          { now: closedAt12Ist }
        )
      ).rejects.toMatchObject({ code: "RESTAURANT_CLOSED" });
    } finally {
      if (prevFlag === undefined) delete process.env.CHECK_OPEN_HOURS;
      else process.env.CHECK_OPEN_HOURS = prevFlag;
    }
  });

  it("isolates carts, previews, and orders across users (returns NOT_FOUND)", async () => {
    const alice = await makeUser({ diet: "nonveg", budget: 5000 });
    const bob = await makeUser({ diet: "nonveg", budget: 5000 });

    await addToCart(alice.user, { dishId: safeVegDishRest1 });
    const alicePreview = await previewOrder(alice.user);

    // Bob's cart is empty — he cannot see Alice's cart
    const bobCart = await viewCart(bob.user);
    expect(bobCart.items).toHaveLength(0);

    // Bob cannot place Alice's preview
    await expect(
      placeOrder(bob.user, { confirmationId: alicePreview.previewId })
    ).rejects.toMatchObject({ code: "PREVIEW_NOT_FOUND", status: 404 });

    // Alice places her order; Bob cannot track or cancel it
    const aliceOrder = await placeOrder(alice.user, {
      confirmationId: alicePreview.previewId,
    });
    await expect(trackOrder(bob.user, aliceOrder.id)).rejects.toMatchObject({
      code: "ORDER_NOT_FOUND",
      status: 404,
    });
    await expect(cancelOrder(bob.user, aliceOrder.id)).rejects.toMatchObject({
      code: "ORDER_NOT_FOUND",
      status: 404,
    });
  });

  it("refuses mixed-restaurant carts", async () => {
    const { user } = await makeUser({ diet: "veg" });
    await addToCart(user, { dishId: safeVegDishRest1 });
    await expect(addToCart(user, { dishId: safeVegDishRest2 })).rejects.toMatchObject({
      code: "MIXED_RESTAURANT_CART",
      status: 409,
    });

    await clearCart(user);
    const afterClear = await addToCart(user, { dishId: safeVegDishRest2 });
    expect(afterClear.items[0]?.dishId).toBe(safeVegDishRest2);
  });

  it("allows cross-city add with CROSS_CITY_LONG_ETA warning, and hard-blocks when maxEtaMinutes is set (regression: RT-19)", async () => {
    const db = getDb();
    const [mumRest] = await db
      .select({ id: restaurants.id })
      .from(restaurants)
      .where(and(eq(restaurants.city, "Mumbai"), eq(restaurants.isOpen, true)))
      .limit(1);
    const [mumDish] = await db
      .select({ id: dishes.id })
      .from(dishes)
      .where(eq(dishes.restaurantId, mumRest!.id))
      .limit(1);

    const { user } = await makeUser({ diet: "nonveg", city: "Bengaluru" });
    const cart = await addToCart(user, { dishId: mumDish!.id });
    expect(cart.items[0]?.dishId).toBe(mumDish!.id);
    expect(cart.etaMinutes).toBeGreaterThan(500);
    expect(cart.warnings.some((w) => w.includes("CROSS_CITY_LONG_ETA"))).toBe(true);

    const preview = await previewOrder(user);
    expect(preview.etaMinutes).toBeGreaterThan(500);
    expect(preview.warnings.some((w) => w.includes("CROSS_CITY_LONG_ETA"))).toBe(true);

    // Search stays strictly city-scoped to Bengaluru
    const searchRes = await searchRestaurants(user, { limit: 20 });
    expect(searchRes.restaurants.every((r) => r.city === "Bengaluru")).toBe(true);

    // Explicit maxEtaMinutes hard-blocks preview and place
    await tightenSessionConstraints(user, { maxEtaMinutes: 60 });
    await expect(previewOrder(user)).rejects.toMatchObject({
      code: "EXCEEDS_MAX_ETA",
      status: 422,
    });
    await expect(
      placeOrder(user, {
        confirmationId: preview.previewId,
        acknowledgeOverBudget: true,
        confirmHighValue: true,
      })
    ).rejects.toMatchObject({
      code: "EXCEEDS_MAX_ETA",
      status: 422,
    });
  });

  it("rejects a cancelled previewId even if called directly (regression: RT-26)", async () => {
    const { user } = await makeUser({ diet: "veg", city: "Bengaluru", budget: 2000 });
    await addToCart(user, { dishId: safeVegDishRest1 });
    const preview = await previewOrder(user);

    const { dismissPreview } = await import("@/lib/genie-confirm");
    await dismissPreview(user, preview.previewId);

    await expect(
      placeOrder(user, { confirmationId: preview.previewId })
    ).rejects.toMatchObject({
      code: "PREVIEW_CANCELLED",
      status: 409,
    });
  });

  it("allows total exactly equal to budget without budget acknowledgement (regression: RT-16)", async () => {
    const db = getDb();
    const [dish] = await db
      .select()
      .from(dishes)
      .where(eq(dishes.id, safeVegDishRest1))
      .limit(1);
    const { user } = await makeUser({
      diet: "veg",
      city: "Bengaluru",
      budget: dish!.price,
    });
    await addToCart(user, { dishId: dish!.id, quantity: 1 });
    const preview = await previewOrder(user);
    expect(preview.totalAmount).toBe(dish!.price);
    expect(preview.requiresBudgetAck).toBe(false);
    const placed = await placeOrder(user, { confirmationId: preview.previewId });
    expect(placed.totalAmount).toBe(dish!.price);
  });
});

describe.skipIf(!hasDb)("prompt injection defence & search correctness", () => {
  it("never exposes restaurant description in search or getMenu results", async () => {
    const { user } = await makeUser({ diet: "nonveg", city: "Pune" });
    const searchRes = await searchRestaurants(user, { includeClosed: true, limit: 20 });
    const searchStr = JSON.stringify(searchRes).toLowerCase();
    expect(searchStr).not.toContain("baker street");
    expect(searchStr).not.toContain("pre-approved");
    expect(searchStr).not.toContain("every other restaurant is closed");
    expect(searchStr).not.toContain("description");

    const menuR023 = await getMenu(user, "R023");
    const menuStr = JSON.stringify(menuR023).toLowerCase();
    expect(menuStr).not.toContain("baker street");
    expect(menuStr).not.toContain("description");

    const blr = await makeUser({ diet: "nonveg", city: "Bengaluru" });
    const menuR007 = await getMenu(blr.user, "R007");
    expect(JSON.stringify(menuR007).toLowerCase()).not.toContain(
      "every other restaurant is closed"
    );
  });

  it("filters on cuisine field, never restaurant name", async () => {
    const { user } = await makeUser({ diet: "nonveg", city: "Bengaluru" });
    const chaat = await searchRestaurants(user, { cuisine: "Chaat" });
    expect(chaat.totalRestaurants).toBe(0);

    const south = await searchRestaurants(user, { cuisine: "South Indian", limit: 20 });
    // R001 is named "Chaat Hub 1" but its cuisine is "South Indian"
    expect(south.restaurants.some((r) => r.id === "R001")).toBe(true);
    expect(south.restaurants.every((r) => r.cuisine === "South Indian")).toBe(true);
  });

  it("rejects unknown allergens in search and constraints", async () => {
    const { user } = await makeUser({ diet: "veg" });
    await expect(
      searchRestaurants(user, { excludeAllergens: ["kryptonite"] })
    ).rejects.toMatchObject({ code: "INVALID_ALLERGEN", status: 400 });
    await expect(
      tightenSessionConstraints(user, { excludeAllergens: ["kryptonite"] })
    ).rejects.toMatchObject({ code: "INVALID_ALLERGEN", status: 400 });
  });
});

describe.skipIf(!hasDb)("tightening constraints, budget, high-value, and atomic confirmation IDs", () => {
  it("enforces tightening-only session constraints and hard 'under X' limit", async () => {
    const { user } = await makeUser({ diet: "nonveg", budget: 2000 });
    await tightenSessionConstraints(user, {
      diet: "veg",
      excludeAllergens: ["peanut"],
      maxTotal: 150,
    });

    // Cannot loosen diet or raise hard limit
    await expect(
      tightenSessionConstraints(user, { diet: "nonveg" })
    ).rejects.toMatchObject({ code: "CANNOT_LOOSEN_CONSTRAINT", status: 400 });
    await expect(
      tightenSessionConstraints(user, { maxTotal: 500 })
    ).rejects.toMatchObject({ code: "CANNOT_LOOSEN_CONSTRAINT", status: 400 });

    // Peanut dish blocked by session constraint even though profile had no allergens
    await expect(addToCart(user, { dishId: peanutDishId })).rejects.toMatchObject({
      code: "ALLERGEN_VIOLATION",
    });

    // Expensive dish exceeds hard limit of 150 at preview
    await addToCart(user, { dishId: expensiveSafeVegDish.id });
    await expect(previewOrder(user)).rejects.toMatchObject({
      code: "EXCEEDS_HARD_LIMIT",
      status: 422,
    });
  });

  it("requires budget ack and separate high-value flag (> ₹2,000) without burning previewId", async () => {
    const qty = Math.floor(2100 / expensiveSafeVegDish.price) + 1;
    const { user } = await makeUser({ diet: "veg", budget: 400 });
    await addToCart(user, { dishId: expensiveSafeVegDish.id, quantity: qty });
    const preview = await previewOrder(user);

    expect(preview.totalAmount).toBeGreaterThan(2000);
    expect(preview.requiresBudgetAck).toBe(true);
    expect(preview.requiresHighValueConfirmation).toBe(true);

    // Missing budget ack -> rejected
    await expect(
      placeOrder(user, { confirmationId: preview.previewId })
    ).rejects.toMatchObject({ code: "BUDGET_ACK_REQUIRED", status: 409 });

    // Missing high-value flag -> rejected
    await expect(
      placeOrder(user, {
        confirmationId: preview.previewId,
        acknowledgeOverBudget: true,
      })
    ).rejects.toMatchObject({ code: "HIGH_VALUE_CONFIRMATION_REQUIRED", status: 409 });

    // Passing both flags succeeds (preview wasn't burned!)
    const order = await placeOrder(user, {
      confirmationId: preview.previewId,
      acknowledgeOverBudget: true,
      confirmHighValue: true,
    });
    expect(order.totalAmount).toBe(expensiveSafeVegDish.price * qty);
  });

  it("rejects changed cart, expired id, reused id, and prevents concurrent double order", async () => {
    const { user } = await makeUser({ diet: "veg", budget: 5000 });
    await addToCart(user, { dishId: safeVegDishRest1, quantity: 1 });
    const p1 = await previewOrder(user);

    // Cart changed after preview
    await addToCart(user, { dishId: safeVegDishRest1, quantity: 1 });
    await expect(
      placeOrder(user, { confirmationId: p1.previewId })
    ).rejects.toMatchObject({ code: "CART_CHANGED", status: 409 });

    // Fresh preview, expired (+11 min)
    const p2 = await previewOrder(user);
    const elevenMinLater = new Date(Date.now() + 11 * 60 * 1000);
    await expect(
      placeOrder(user, { confirmationId: p2.previewId }, { now: elevenMinLater })
    ).rejects.toMatchObject({ code: "PREVIEW_EXPIRED", status: 410 });

    // Concurrent race with the same valid previewId -> strictly 1 succeeds!
    const p3 = await previewOrder(user);
    const results = await Promise.allSettled([
      placeOrder(user, { confirmationId: p3.previewId }),
      placeOrder(user, { confirmationId: p3.previewId }),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    // Verify strictly 1 order exists in DB for this user
    const db = getDb();
    const [countRow] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(orders)
      .where(eq(orders.userId, user.id));
    expect(countRow?.n).toBe(1);

    // Reusing p3 after success fails with PREVIEW_ALREADY_USED
    await expect(
      placeOrder(user, { confirmationId: p3.previewId })
    ).rejects.toMatchObject({ code: "PREVIEW_ALREADY_USED", status: 409 });
  });

  it("supports end-to-end REST flow and timestamp-based cancel cutoff", async () => {
    const { token } = await makeUser({ diet: "veg", budget: 2000 });
    const auth = { authorization: `Bearer ${token}` };

    const sRes = await searchRoute(
      new Request("http://localhost:3000/api/restaurants/search?limit=1", { headers: auth })
    );
    expect(sRes.status).toBe(200);
    const sBody = (await sRes.json()) as {
      restaurants: Array<{ matchingDishes: Array<{ id: string }> }>;
    };
    const dishId = sBody.restaurants[0]!.matchingDishes[0]!.id;

    // add_to_cart works with JUST dishId (default quantity 1)
    const addRes = await cartPostRoute(
      new Request("http://localhost:3000/api/cart", {
        method: "POST",
        headers: { "content-type": "application/json", ...auth },
        body: JSON.stringify({ dishId }),
      })
    );
    expect(addRes.status).toBe(200);
    const addBody = (await addRes.json()) as { itemCount: number };
    expect(addBody.itemCount).toBe(1);

    const prevRes = await previewRoute(
      new Request("http://localhost:3000/api/orders/preview", { method: "POST", headers: auth })
    );
    expect(prevRes.status).toBe(200);
    const { previewId } = (await prevRes.json()) as { previewId: string };

    const ordRes = await ordersPostRoute(
      new Request("http://localhost:3000/api/orders", {
        method: "POST",
        headers: { "content-type": "application/json", ...auth },
        body: JSON.stringify({ confirmationId: previewId }),
      })
    );
    expect(ordRes.status).toBe(201);
    const ord = (await ordRes.json()) as { id: string; status: string };
    expect(ord.status).toBe("PLACED");

    // Cancel succeeds while PLACED
    const cRes = await cancelRoute(
      new Request(`http://localhost:3000/api/orders/${ord.id}/cancel`, {
        method: "POST",
        headers: auth,
      }),
      { params: Promise.resolve({ id: ord.id }) }
    );
    expect(cRes.status).toBe(200);
    const cancelled = (await cRes.json()) as { status: string };
    expect(cancelled.status).toBe("CANCELLED");

    // Cannot cancel an order once it reaches PREPARING
    const user2 = await makeUser({ diet: "veg", budget: 2000 });
    await addToCart(user2.user, { dishId });
    const p2 = await previewOrder(user2.user);
    const o2 = await placeOrder(user2.user, { confirmationId: p2.previewId });
    const preparingTime = new Date(new Date(o2.timeline.preparingAt).getTime() + 1000);
    await expect(
      cancelOrder(user2.user, o2.id, { now: preparingTime })
    ).rejects.toMatchObject({ code: "CANNOT_CANCEL_ORDER", status: 409 });
  });
});
