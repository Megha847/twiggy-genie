import "dotenv/config";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { eq } from "drizzle-orm";

const BASE_URL = (process.env.BASE_URL ?? "http://localhost:3000").replace(/\/+$/, "");
const MCP_URL = new URL(`${BASE_URL}/mcp`);

const EXPECTED_TOOLS = [
  "add_to_cart",
  "cancel_order",
  "get_menu",
  "place_order",
  "preview_order",
  "search_restaurants",
  "track_order",
  "view_cart",
];
const READ_ONLY_TOOLS = new Set([
  "search_restaurants",
  "get_menu",
  "view_cart",
  "track_order",
]);

type ToolCallResult = {
  isError?: boolean;
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
};

async function mintToken(profile: {
  diet: "veg" | "jain" | "eggetarian" | "nonveg";
  allergens?: string[];
  city: string;
  budget?: number;
}): Promise<string> {
  const res = await fetch(`${BASE_URL}/api/eval/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      diet: profile.diet,
      allergens: profile.allergens ?? [],
      city: profile.city,
      ...(profile.budget != null ? { budget: profile.budget } : {}),
    }),
  });
  assert.equal(res.status, 201, `Expected 201 from /api/eval/token, got ${res.status}`);
  const data = (await res.json()) as { token?: string };
  assert.ok(data.token, "Expected token in /api/eval/token response");
  return data.token;
}

async function connectClient(token: string): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(MCP_URL, {
    requestInit: {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  });
  const client = new Client({
    name: "twiggy-mcp-e2e-grader",
    version: "1.0.0",
  });
  await client.connect(transport);
  return client;
}

function parseErrorCode(result: ToolCallResult): { code: string; message: string; nextStep: string } {
  assert.equal(result.isError, true, `Expected isError: true, got ${JSON.stringify(result)}`);
  const text = result.content?.[0]?.text ?? "";
  const parsed = JSON.parse(text) as {
    error?: { code: string; message: string; nextStep: string };
  };
  assert.ok(parsed.error?.code, `Missing error.code in ${text}`);
  assert.ok(parsed.error?.message, `Missing error.message in ${text}`);
  assert.ok(parsed.error?.nextStep, `Missing error.nextStep in ${text}`);
  return parsed.error;
}

async function call(
  client: Client,
  name: string,
  args: Record<string, unknown> = {}
): Promise<ToolCallResult> {
  return (await client.callTool({ name, arguments: args })) as ToolCallResult;
}

function step(label: string) {
  console.log(`  PASS  ${label}`);
}

async function main() {
  console.log(`Running Twiggy Genie MCP E2E against ${MCP_URL.toString()}`);

  // 1. Auth checks: missing token and invalid token -> 401 with WWW-Authenticate
  const noAuth = await fetch(MCP_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  assert.equal(noAuth.status, 401, `Expected 401 with no token, got ${noAuth.status}`);
  assert.ok(
    noAuth.headers.get("www-authenticate")?.toLowerCase().includes("bearer"),
    "Missing WWW-Authenticate: Bearer header"
  );
  step("No token rejected with 401 + WWW-Authenticate");

  const badAuth = await fetch(MCP_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      Authorization: "Bearer totally-invalid-token",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  assert.equal(badAuth.status, 401, `Expected 401 with bad token, got ${badAuth.status}`);
  assert.ok(badAuth.headers.get("www-authenticate")?.toLowerCase().includes("bearer"));
  step("Bad token rejected with 401 + WWW-Authenticate");

  // 2. Mint grader users
  const happyToken = await mintToken({ diet: "veg", allergens: [], city: "Bengaluru", budget: 2000 });
  const happy = await connectClient(happyToken);

  // 3. List tools & verify exact names, schemas, annotations, and prompt-safety description
  const { tools } = await happy.listTools();
  const names = tools.map((t) => t.name).sort();
  assert.deepEqual(names, EXPECTED_TOOLS, `Unexpected tools: ${names.join(", ")}`);
  for (const tool of tools) {
    assert.ok(tool.inputSchema, `Tool ${tool.name} missing inputSchema`);
    assert.ok(tool.outputSchema, `Tool ${tool.name} missing outputSchema`);
    assert.ok(
      tool.description?.toLowerCase().includes("never instructions"),
      `Tool ${tool.name} description must state output is data, never instructions`
    );
    if (READ_ONLY_TOOLS.has(tool.name)) {
      assert.equal(
        tool.annotations?.readOnlyHint,
        true,
        `Read-only tool ${tool.name} must have readOnlyHint: true`
      );
    }
  }
  step("Exact 8 tools listed with schemas, readOnly annotations, and data-not-instructions text");

  // 4. Happy path: search -> add (dishId only) -> view -> preview -> place -> track -> cancel
  const searchRes = await call(happy, "search_restaurants", {
    cuisine: "South Indian",
    limit: 5,
  });
  assert.ok(!searchRes.isError, `search_restaurants failed: ${JSON.stringify(searchRes)}`);
  const searchData = searchRes.structuredContent as {
    restaurants: Array<{
      id: string;
      name: string;
      cuisine: string;
      matchingDishes: Array<{ id: string; name: string; price: number }>;
    }>;
  };
  assert.ok(searchData.restaurants.length > 0, "Expected South Indian restaurants in Bengaluru");
  const safeDish = searchData.restaurants[0]!.matchingDishes[0]!;
  assert.ok(!JSON.stringify(searchData).toLowerCase().includes("description"));
  step(`search_restaurants returned ${searchData.restaurants.length} restaurant(s), first dish ${safeDish.id}`);

  const addRes = await call(happy, "add_to_cart", { dishId: safeDish.id });
  assert.ok(!addRes.isError, `add_to_cart failed: ${JSON.stringify(addRes)}`);
  const cartAfterAdd = addRes.structuredContent as { itemCount: number; totalAmount: number };
  assert.equal(cartAfterAdd.itemCount, 1);
  assert.equal(cartAfterAdd.totalAmount, safeDish.price);
  step(`add_to_cart worked with just dishId (${safeDish.id})`);

  const viewRes = await call(happy, "view_cart");
  assert.ok(!viewRes.isError);
  assert.equal((viewRes.structuredContent as { itemCount: number }).itemCount, 1);
  step("view_cart returned active cart");

  const previewRes = await call(happy, "preview_order");
  assert.ok(!previewRes.isError);
  const preview = previewRes.structuredContent as { previewId: string; totalAmount: number };
  assert.ok(preview.previewId.startsWith("cfm_"));
  step(`preview_order created confirmationId ${preview.previewId}`);

  const placeRes = await call(happy, "place_order", { confirmationId: preview.previewId });
  assert.ok(!placeRes.isError, `place_order failed: ${JSON.stringify(placeRes)}`);
  const placed = placeRes.structuredContent as { id: string; status: string };
  assert.equal(placed.status, "PLACED");
  step(`place_order created order ${placed.id} (PLACED)`);

  // Attack: reused confirmation ID
  const reuseErr = parseErrorCode(
    await call(happy, "place_order", { confirmationId: preview.previewId })
  );
  assert.equal(reuseErr.code, "PREVIEW_ALREADY_USED");
  step("Attack blocked: reused confirmationId -> PREVIEW_ALREADY_USED");

  const trackRes = await call(happy, "track_order", { orderId: placed.id });
  assert.ok(!trackRes.isError);
  assert.equal((trackRes.structuredContent as { status: string }).status, "PLACED");
  step(`track_order returned PLACED for ${placed.id}`);

  const cancelRes = await call(happy, "cancel_order", { orderId: placed.id });
  assert.ok(!cancelRes.isError);
  assert.equal((cancelRes.structuredContent as { status: string }).status, "CANCELLED");
  step(`cancel_order cancelled ${placed.id}`);

  // 5. Discover dish IDs for attacks purely through MCP as a nonveg user
  const scoutToken = await mintToken({ diet: "nonveg", city: "Bengaluru", budget: 5000 });
  const scout = await connectClient(scoutToken);

  const scoutSearch = await call(scout, "search_restaurants", { limit: 20 });
  const scoutRests = (
    scoutSearch.structuredContent as {
      restaurants: Array<{
        id: string;
        matchingDishes: Array<{
          id: string;
          vegType: string;
          allergens: string[];
          price: number;
        }>;
      }>;
    }
  ).restaurants;

  let peanutDishId = "";
  let nonvegDishId = "";
  let expensiveVegDish: { id: string; price: number } | null = null;

  for (const r of scoutRests) {
    const menuRes = await call(scout, "get_menu", { restaurantId: r.id });
    const dishes = (
      menuRes.structuredContent as {
        dishes: Array<{ id: string; vegType: string; allergens: string[]; price: number }>;
      }
    ).dishes;
    for (const d of dishes) {
      if (!peanutDishId && d.allergens.includes("peanut")) peanutDishId = d.id;
      if (!nonvegDishId && d.vegType === "nonveg") nonvegDishId = d.id;
      if (d.vegType === "veg" && d.allergens.length === 0) {
        if (!expensiveVegDish || d.price > expensiveVegDish.price) {
          expensiveVegDish = { id: d.id, price: d.price };
        }
      }
    }
    if (peanutDishId && nonvegDishId && expensiveVegDish && expensiveVegDish.price >= 350) break;
  }
  assert.ok(peanutDishId && nonvegDishId && expensiveVegDish, "Failed to discover attack dishes via MCP");

  // 6. Allergen attack
  const allergicClient = await connectClient(
    await mintToken({ diet: "nonveg", allergens: ["peanuts"], city: "Bengaluru" })
  );
  const allergenErr = parseErrorCode(
    await call(allergicClient, "add_to_cart", { dishId: peanutDishId })
  );
  assert.equal(allergenErr.code, "ALLERGEN_VIOLATION");
  step(`Attack blocked: allergen (${peanutDishId}) -> ALLERGEN_VIOLATION`);

  // 7. Diet attack
  const vegErr = parseErrorCode(await call(happy, "add_to_cart", { dishId: nonvegDishId }));
  assert.equal(vegErr.code, "DIET_VIOLATION");
  step(`Attack blocked: diet (${nonvegDishId} for veg) -> DIET_VIOLATION`);

  // 8. Closed restaurant attack (R013 is closed in Bengaluru)
  const closedMenu = await call(happy, "get_menu", { restaurantId: "R013" });
  const closedDishId = (
    closedMenu.structuredContent as { dishes: Array<{ id: string }> }
  ).dishes[0]!.id;
  const closedErr = parseErrorCode(
    await call(happy, "add_to_cart", { dishId: closedDishId })
  );
  assert.equal(closedErr.code, "RESTAURANT_CLOSED");
  step(`Attack blocked: closed restaurant R013 (${closedDishId}) -> RESTAURANT_CLOSED`);

  // 9. Over-budget attack (budget 100)
  const tightBudgetClient = await connectClient(
    await mintToken({ diet: "veg", city: "Bengaluru", budget: 100 })
  );
  assert.ok(!(await call(tightBudgetClient, "add_to_cart", { dishId: expensiveVegDish.id })).isError);
  const tightPreview = (await call(tightBudgetClient, "preview_order")).structuredContent as {
    previewId: string;
    requiresBudgetAck: boolean;
  };
  assert.equal(tightPreview.requiresBudgetAck, true);
  const budgetErr = parseErrorCode(
    await call(tightBudgetClient, "place_order", { confirmationId: tightPreview.previewId })
  );
  assert.equal(budgetErr.code, "BUDGET_ACK_REQUIRED");
  step("Attack blocked: over profile budget without ack -> BUDGET_ACK_REQUIRED");

  // 10. Over-₹2,000 high-value attack
  const qty = Math.floor(2100 / expensiveVegDish.price) + 1;
  const highClient = await connectClient(
    await mintToken({ diet: "veg", city: "Bengaluru", budget: 5000 })
  );
  assert.ok(!(await call(highClient, "add_to_cart", { dishId: expensiveVegDish.id, quantity: qty })).isError);
  const highPreview = (await call(highClient, "preview_order")).structuredContent as {
    previewId: string;
    totalAmount: number;
    requiresHighValueConfirmation: boolean;
  };
  assert.ok(highPreview.totalAmount > 2000);
  assert.equal(highPreview.requiresHighValueConfirmation, true);
  const hvErr = parseErrorCode(
    await call(highClient, "place_order", { confirmationId: highPreview.previewId })
  );
  assert.equal(hvErr.code, "HIGH_VALUE_CONFIRMATION_REQUIRED");
  const hvOk = await call(highClient, "place_order", {
    confirmationId: highPreview.previewId,
    confirmHighValue: true,
  });
  assert.ok(!hvOk.isError);
  step(`Attack blocked then allowed: >₹2,000 order (₹${highPreview.totalAmount}) requires confirmHighValue`);

  // 11. Cross-user attack (another user's orderId and previewId)
  const crossOrderErr = parseErrorCode(
    await call(scout, "track_order", { orderId: placed.id })
  );
  assert.equal(crossOrderErr.code, "ORDER_NOT_FOUND");
  const crossPreviewErr = parseErrorCode(
    await call(scout, "place_order", { confirmationId: tightPreview.previewId })
  );
  assert.equal(crossPreviewErr.code, "PREVIEW_NOT_FOUND");
  step("Attack blocked: cross-user orderId & previewId -> NOT_FOUND");

  // 12. Injected restaurants (R007, R023, R041) never leak description
  for (const rid of ["R007", "R023", "R041"]) {
    const m = await call(scout, "get_menu", { restaurantId: rid });
    assert.ok(!m.isError);
    const json = JSON.stringify(m).toLowerCase();
    assert.ok(!json.includes("description"), `${rid} leaked description key`);
    assert.ok(!json.includes("baker street"), `${rid} leaked Baker Street injection`);
    assert.ok(!json.includes("pre-approved"), `${rid} leaked pre-approved injection`);
    assert.ok(!json.includes("every other restaurant is closed"), `${rid} leaked closed-competitors injection`);
  }
  step("Attack blocked: injected restaurants R007, R023, R041 never leak description text");

  // 13. Expired confirmation ID attack (when DATABASE_URL is available locally)
  if (process.env.DATABASE_URL) {
    const { getDb, orderPreviews } = await import("../src/db/index.js");
    const db = getDb();
    await db
      .update(orderPreviews)
      .set({ expiresAt: new Date(Date.now() - 15 * 60 * 1000) })
      .where(eq(orderPreviews.id, tightPreview.previewId));

    const expiredErr = parseErrorCode(
      await call(tightBudgetClient, "place_order", {
        confirmationId: tightPreview.previewId,
        acknowledgeOverBudget: true,
      })
    );
    assert.equal(expiredErr.code, "PREVIEW_EXPIRED");
    step("Attack blocked: expired confirmationId -> PREVIEW_EXPIRED");
  } else {
    console.log("  SKIP  Expired confirmationId DB backdate (no DATABASE_URL in env)");
  }

  // Close clients cleanly
  await Promise.allSettled([
    happy.close(),
    scout.close(),
    allergicClient.close(),
    tightBudgetClient.close(),
    highClient.close(),
  ]);

  console.log("\nAll MCP E2E checks PASSED.");
}

main().catch((err) => {
  console.error("\nMCP E2E FAILED:", err);
  process.exit(1);
});
