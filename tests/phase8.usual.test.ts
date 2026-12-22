import { and, eq, inArray } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { POST as evalTokenRoute } from "@/app/api/eval/token/route";
import { GET as usualRoute } from "@/app/api/orders/usual/route";
import { dishes, getDb, orders, restaurants, users } from "@/db";
import { getUserByBearerToken } from "@/lib/auth";
import {
  addToCart,
  cancelOrder,
  getYourUsual,
  placeOrder,
  previewOrder,
  tightenSessionConstraints,
} from "@/services/commerce";

const hasDb = Boolean(process.env.DATABASE_URL);
const createdUserIds: string[] = [];

async function makeUser(diet: "veg" | "nonveg" = "nonveg", allergens: string[] = []) {
  const res = await evalTokenRoute(
    new Request("http://localhost:3000/api/eval/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ diet, allergens, city: "Bengaluru", budget: 3000 }),
    })
  );
  const { token } = (await res.json()) as { token: string };
  const user = (await getUserByBearerToken(token))!;
  createdUserIds.push(user.id);
  return { user, token };
}

afterAll(async () => {
  if (!hasDb || createdUserIds.length === 0) return;
  const db = getDb();
  await db.delete(orders).where(inArray(orders.userId, createdUserIds));
  await db.delete(users).where(inArray(users.id, createdUserIds));
});

describe.skipIf(!hasDb)("'Your usual' from order history", () => {
  it("returns null when no non-cancelled orders exist, picks most frequent combo, and re-checks safety rules", async () => {
    const db = getDb();
    const openBlr = await db
      .select({ id: restaurants.id })
      .from(restaurants)
      .where(and(eq(restaurants.city, "Bengaluru"), eq(restaurants.isOpen, true)));
    const blrDishes = await db
      .select()
      .from(dishes)
      .where(inArray(dishes.restaurantId, openBlr.map((r) => r.id)));

    // Find a dish with peanut or nonveg so we can tighten safety rules after ordering it.
    const peanutDish = blrDishes.find((d) => d.allergens.includes("peanut"))!;
    const safeVegDish = blrDishes.find(
      (d) => d.vegType === "veg" && d.allergens.length === 0 && d.restaurantId !== peanutDish.restaurantId
    )!;

    const { user, token } = await makeUser("nonveg", []);

    // Initially no past orders -> null
    expect(await getYourUsual(user)).toBeNull();

    // Place a cancelled order -> still null
    await addToCart(user, { dishId: safeVegDish.id });
    const pCancel = await previewOrder(user);
    const cancelledOrd = await placeOrder(user, { confirmationId: pCancel.previewId });
    await cancelOrder(user, cancelledOrd.id);
    expect(await getYourUsual(user)).toBeNull();

    // Place safeVeg once, peanutDish TWICE -> peanutDish combo must win as "usual"
    await addToCart(user, { dishId: safeVegDish.id });
    const p0 = await previewOrder(user);
    await placeOrder(user, { confirmationId: p0.previewId });

    for (let i = 0; i < 2; i++) {
      await addToCart(user, { dishId: peanutDish.id });
      const p = await previewOrder(user);
      await placeOrder(user, { confirmationId: p.previewId });
    }

    const usualBefore = await getYourUsual(user);
    expect(usualBefore).not.toBeNull();
    expect(usualBefore!.orderCount).toBe(2);
    expect(usualBefore!.items[0]?.dishId).toBe(peanutDish.id);
    expect(usualBefore!.allSafe).toBe(true);

    // Check GET /api/orders/usual route works
    const routeRes = await usualRoute(
      new Request("http://localhost:3000/api/orders/usual", {
        headers: { Authorization: `Bearer ${token}` },
      })
    );
    expect(routeRes.status).toBe(200);
    const routeJson = (await routeRes.json()) as { usual: { orderCount: number } };
    expect(routeJson.usual.orderCount).toBe(2);

    // Now user develops a peanut restriction -> usual must be flagged UNSAFE
    // AND addToCart MUST still hard-block it at add time!
    await tightenSessionConstraints(user, { excludeAllergens: ["peanut"] });
    const usualAfter = await getYourUsual(user);
    expect(usualAfter!.allSafe).toBe(false);
    expect(usualAfter!.items[0]?.safeForUser).toBe(false);
    expect(usualAfter!.warnings.some((w) => w.toLowerCase().includes("peanut"))).toBe(true);

    await expect(addToCart(user, { dishId: peanutDish.id })).rejects.toMatchObject({
      code: "ALLERGEN_VIOLATION",
      status: 422,
    });
  });
});
