import { and, eq, inArray } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { POST as evalTokenRoute } from "@/app/api/eval/token/route";
import { GET as streamRoute } from "@/app/api/orders/[id]/stream/route";
import { dishes, getDb, orders, restaurants, users } from "@/db";
import { getUserByBearerToken } from "@/lib/auth";
import { addToCart, cancelOrder, placeOrder, previewOrder } from "@/services/commerce";

const hasDb = Boolean(process.env.DATABASE_URL);
const createdUserIds: string[] = [];

async function makeUser(city = "Bengaluru") {
  const res = await evalTokenRoute(
    new Request("http://localhost:3000/api/eval/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ diet: "veg", allergens: [], city, budget: 2000 }),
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

describe.skipIf(!hasDb)("SSE live order tracking (/api/orders/[id]/stream)", () => {
  it("streams status and end events, enforces auth, and isolates cross-user access", async () => {
    const db = getDb();
    const [rest] = await db
      .select({ id: restaurants.id })
      .from(restaurants)
      .where(and(eq(restaurants.city, "Bengaluru"), eq(restaurants.isOpen, true)))
      .limit(1);
    const [dish] = await db
      .select({ id: dishes.id })
      .from(dishes)
      .where(and(eq(dishes.restaurantId, rest!.id), eq(dishes.vegType, "veg")))
      .limit(1);

    const alice = await makeUser();
    const bob = await makeUser();

    await addToCart(alice.user, { dishId: dish!.id });
    const prev = await previewOrder(alice.user);
    const ord = await placeOrder(alice.user, { confirmationId: prev.previewId });

    // Missing auth -> 401
    const noAuth = await streamRoute(
      new Request(`http://localhost:3000/api/orders/${ord.id}/stream`),
      { params: Promise.resolve({ id: ord.id }) }
    );
    expect(noAuth.status).toBe(401);

    // Cross-user -> 404
    const cross = await streamRoute(
      new Request(`http://localhost:3000/api/orders/${ord.id}/stream`, {
        headers: { Authorization: `Bearer ${bob.token}` },
      }),
      { params: Promise.resolve({ id: ord.id }) }
    );
    expect(cross.status).toBe(404);

    // Initial SSE snapshot for owner
    const okRes = await streamRoute(
      new Request(`http://localhost:3000/api/orders/${ord.id}/stream?once=true`, {
        headers: { Authorization: `Bearer ${alice.token}` },
      }),
      { params: Promise.resolve({ id: ord.id }) }
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("content-type")).toContain("text/event-stream");
    const sseText = await okRes.text();
    expect(sseText).toContain("event: status");
    expect(sseText).toContain('"status":"PLACED"');
    expect(sseText).toContain("event: end");

    // Cancelled order terminates SSE stream immediately with done: true
    await cancelOrder(alice.user, ord.id);
    const cancelStream = await streamRoute(
      new Request(`http://localhost:3000/api/orders/${ord.id}/stream`, {
        headers: { Authorization: `Bearer ${alice.token}` },
      }),
      { params: Promise.resolve({ id: ord.id }) }
    );
    const cancelText = await cancelStream.text();
    expect(cancelText).toContain('"status":"CANCELLED"');
    expect(cancelText).toContain('"done":true');
  });
});
