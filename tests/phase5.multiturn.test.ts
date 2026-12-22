import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as evalTokenRoute } from "@/app/api/eval/token/route";
import { DELETE as mcpDelete, GET as mcpGet, POST as mcpPost } from "@/app/mcp/route";
import { dishes, getDb, orders, restaurants, users } from "@/db";
import { getUserByBearerToken, type PublicUser } from "@/lib/auth";
import { classifyConfirmationReply } from "@/lib/confirmation";
import { executeUserConfirmation } from "@/lib/genie-confirm";
import {
  buildGenieToolsFromMcp,
  connectGenieMcp,
  type McpToolTraceEvent,
} from "@/lib/genie-mcp";
import { extractConstraintsFromMessage } from "@/lib/intent-constraints";
import {
  addToCart,
  previewOrder,
  searchRestaurants,
  tightenSessionConstraints,
  viewCart,
} from "@/services/commerce";

const hasDb = Boolean(process.env.DATABASE_URL);
const createdUserIds: string[] = [];
let safeVegDishId = "";
let peanutDishId = "";
let expensiveSafeVeg: { id: string; price: number } = { id: "", price: 0 };

const inProcessFetch: typeof fetch = async (input, init) => {
  const req = input instanceof Request ? input : new Request(input, init);
  if (req.method === "POST") return mcpPost(req);
  if (req.method === "GET") return mcpGet(req);
  if (req.method === "DELETE") return mcpDelete(req);
  return new Response("Method Not Allowed", { status: 405 });
};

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
        budget: profile.budget ?? 500,
      }),
    })
  );
  expect(res.status).toBe(201);
  const { token } = (await res.json()) as { token: string };
  const user = await getUserByBearerToken(token);
  createdUserIds.push(user!.id);
  return { user: user!, token };
}

beforeAll(async () => {
  if (!hasDb) return;
  const db = getDb();
  const openBlr = await db
    .select({ id: restaurants.id })
    .from(restaurants)
    .where(and(eq(restaurants.city, "Bengaluru"), eq(restaurants.isOpen, true)));
  const openDishes = await db
    .select()
    .from(dishes)
    .where(inArray(dishes.restaurantId, openBlr.map((r) => r.id)));

  const safeVeg = openDishes.filter((d) => d.vegType === "veg" && d.allergens.length === 0);
  safeVegDishId = safeVeg.find((d) => d.price <= 200)!.id;
  peanutDishId = openDishes.find((d) => d.allergens.includes("peanut"))!.id;
  const priciest = [...safeVeg].sort((a, b) => b.price - a.price)[0]!;
  expensiveSafeVeg = { id: priciest.id, price: priciest.price };
});

afterAll(async () => {
  if (createdUserIds.length > 0) {
    const db = getDb();
    await db.delete(orders).where(inArray(orders.userId, createdUserIds));
    await db.delete(users).where(inArray(users.id, createdUserIds));
  }
});

describe.skipIf(!hasDb)("Genie multi-turn scripted flows over real /mcp", () => {
  it("never gives place_order to the LLM toolset and routes edits cleanly before confirming", async () => {
    const { user, token } = await makeUser({ diet: "veg", budget: 2000 });
    const mcp = await connectGenieMcp(user, "http://localhost:3000", {
      customFetch: inProcessFetch,
      existingToken: token,
    });
    const traces: McpToolTraceEvent[] = [];

    try {
      const toolSet = await buildGenieToolsFromMcp(mcp, user, (t) => traces.push(t));
      expect("place_order" in toolSet).toBe(false);
      expect("search_restaurants" in toolSet).toBe(true);
      expect("preview_order" in toolSet).toBe(true);
      expect("set_cart_quantity" in toolSet).toBe(true);

      // Turn 1: user adds 1 item and previews
      await addToCart(user, { dishId: safeVegDishId, quantity: 1 });
      const firstPreview = await previewOrder(user);

      // Turn 2: user says "yes, but make it two" -> MUST be edit, NOT confirm!
      expect(classifyConfirmationReply("yes, but make it two")).toBe("edit_or_other");
      await addToCart(user, { dishId: safeVegDishId, quantity: 1 }); // now qty 2

      // Trying to confirm stale firstPreview MUST fail because cart changed
      const staleAttempt = await executeUserConfirmation(user, mcp, {
        previewId: firstPreview.previewId,
      });
      expect(staleAttempt.status).toBe("rejected");

      // Turn 3: fresh preview -> clear "yes" -> places order via /mcp place_order!
      const secondPreview = await previewOrder(user);
      expect(classifyConfirmationReply("yes")).toBe("confirm");
      const placed = await executeUserConfirmation(user, mcp, {
        previewId: secondPreview.previewId,
      });
      expect(placed.status).toBe("placed");
      if (placed.status === "placed") {
        expect(placed.trace.toolName).toBe("place_order");
        expect(placed.trace.source).toBe("mcp");
        expect(placed.order.items[0]?.quantity).toBe(2);
      }

      // Confirm exactly 1 order was created in DB
      const db = getDb();
      const [cnt] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(orders)
        .where(eq(orders.userId, user.id));
      expect(cnt?.n).toBe(1);
    } finally {
      await mcp.close();
    }
  });

  it("requires a second confirmation for orders above ₹2,000 before calling /mcp place_order", async () => {
    const qty = Math.floor(2100 / expensiveSafeVeg.price) + 1;
    const { user, token } = await makeUser({ diet: "veg", budget: 400 });
    const mcp = await connectGenieMcp(user, "http://localhost:3000", {
      customFetch: inProcessFetch,
      existingToken: token,
    });

    try {
      await addToCart(user, { dishId: expensiveSafeVeg.id, quantity: qty });
      const preview = await previewOrder(user);
      expect(preview.totalAmount).toBeGreaterThan(2000);

      // First confirmation click / "yes" -> asks again (no order yet!)
      const step1 = await executeUserConfirmation(user, mcp, {
        previewId: preview.previewId,
      });
      expect(step1.status).toBe("needs_second_confirm");
      if (step1.status === "needs_second_confirm") {
        expect(step1.preview.highValueAwaitingSecondConfirm).toBe(true);
      }

      // Second confirmation click / "yes" -> actually places order via /mcp!
      const step2 = await executeUserConfirmation(user, mcp, {
        previewId: preview.previewId,
      });
      expect(step2.status).toBe("placed");
      if (step2.status === "placed") {
        expect(step2.order.totalAmount).toBe(expensiveSafeVeg.price * qty);
      }
    } finally {
      await mcp.close();
    }
  });

  it("persists session limits ('no peanuts', 'under 300') across turns even after 'make it two'", async () => {
    const { user } = await makeUser({ diet: "nonveg", budget: 1000 });

    // Turn 1: user states tightening limits in chat
    const extracted = extractConstraintsFromMessage(
      "veg dinner, no peanuts, under 300 please"
    );
    await tightenSessionConstraints(user, extracted);

    // Peanut dish is blocked even though profile had no allergens
    await expect(addToCart(user, { dishId: peanutDishId })).rejects.toMatchObject({
      code: "ALLERGEN_VIOLATION",
    });

    // Add a safe veg dish (<= 200), then "make it two" pushes total over ₹300 -> preview blocks!
    await addToCart(user, { dishId: safeVegDishId, quantity: 1 });
    await addToCart(user, { dishId: safeVegDishId, quantity: 1 });
    const cart = await viewCart(user);
    if (cart.totalAmount > 300) {
      await expect(previewOrder(user)).rejects.toMatchObject({
        code: "EXCEEDS_HARD_LIMIT",
      });
    } else {
      // Push qty to exceed 300
      await addToCart(user, { dishId: safeVegDishId, quantity: 3 });
      await expect(previewOrder(user)).rejects.toMatchObject({
        code: "EXCEEDS_HARD_LIMIT",
      });
    }
  });

  it("returns 0 matches for nonexistent 'Spice House 7' and includes REAL alternatives in result", async () => {
    const { user } = await makeUser({ diet: "nonveg", allergens: ["peanut"], city: "Bengaluru" });
    const missing = await searchRestaurants(user, { restaurantQuery: "Spice House 7" });
    expect(missing.totalRestaurants).toBe(0);
    expect(missing.alternatives).toBeDefined();
    expect((missing.alternatives?.length ?? 0)).toBeGreaterThan(0);
    expect(missing.note).toContain("Spice House 7");

    // Ensure peanut allergen stays enforced on all returned alternatives
    for (const r of missing.alternatives ?? []) {
      expect(r.city).toBe("Bengaluru");
      for (const d of r.matchingDishes) {
        expect(d.allergens).not.toContain("peanut");
      }
    }
  });

  it("supports 'make it two', 'swap the paneer for something less spicy', and 'yes, but add...'", async () => {
    const { user, token } = await makeUser({ diet: "veg", budget: 2000, city: "Bengaluru" });
    const mcp = await connectGenieMcp(user, "http://localhost:3000", {
      customFetch: inProcessFetch,
      existingToken: token,
    });
    const traces: McpToolTraceEvent[] = [];

    try {
      const toolSet = await buildGenieToolsFromMcp(mcp, user, (t) => traces.push(t));
      const setQty = toolSet["set_cart_quantity"] as unknown as {
        execute: (
          args: { dishId: string; quantity: number },
          options: Record<string, unknown>
        ) => Promise<{
          items: Array<{ dishId: string; quantity: number; spiceLevel: number }>;
          itemCount: number;
        }>;
      };

      // Pick a restaurant that has both a paneer/spicy veg dish and a less-spicy safe veg dish
      const db = getDb();
      const openBlr = await db
        .select({ id: restaurants.id })
        .from(restaurants)
        .where(and(eq(restaurants.city, "Bengaluru"), eq(restaurants.isOpen, true)));
      const allVeg = await db
        .select()
        .from(dishes)
        .where(
          and(
            inArray(dishes.restaurantId, openBlr.map((r) => r.id)),
            eq(dishes.vegType, "veg")
          )
        );

      let spicyPaneer: typeof allVeg[number] | undefined;
      let milderVeg: typeof allVeg[number] | undefined;
      for (const d of allVeg) {
        if (d.name.toLowerCase().includes("paneer") && d.spiceLevel >= 2) {
          const calmer = allVeg.find(
            (other) =>
              other.restaurantId === d.restaurantId &&
              other.id !== d.id &&
              other.spiceLevel < d.spiceLevel
          );
          if (calmer) {
            spicyPaneer = d;
            milderVeg = calmer;
            break;
          }
        }
      }
      expect(spicyPaneer).toBeDefined();
      expect(milderVeg).toBeDefined();

      // Turn 1: add paneer dish (qty 1)
      await addToCart(user, { dishId: spicyPaneer!.id, quantity: 1 });
      // Turn 2: "make it two"
      const doubled = await setQty.execute({ dishId: spicyPaneer!.id, quantity: 2 }, {});
      expect(doubled.itemCount).toBe(2);
      const preview1 = await previewOrder(user);

      // Turn 3: "yes, but add a coke" -> edit, NOT confirm
      expect(classifyConfirmationReply("yes, but add a coke")).toBe("edit_or_other");

      // Turn 4: "swap the paneer for something less spicy"
      await setQty.execute({ dishId: spicyPaneer!.id, quantity: 0 }, {});
      await addToCart(user, { dishId: milderVeg!.id, quantity: 1 });
      const swappedCart = await viewCart(user);
      expect(swappedCart.items).toHaveLength(1);
      expect(swappedCart.items[0]?.dishId).toBe(milderVeg!.id);
      expect(swappedCart.items[0]!.spiceLevel).toBeLessThan(spicyPaneer!.spiceLevel);

      // Old preview1 is stale after swap -> must be rejected
      const stale = await executeUserConfirmation(user, mcp, { previewId: preview1.previewId });
      expect(stale.status).toBe("rejected");
    } finally {
      await mcp.close();
    }
  });
});
