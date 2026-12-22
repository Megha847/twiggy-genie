import "dotenv/config";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { eq, inArray } from "drizzle-orm";

const BASE_URL = (process.env.BASE_URL ?? "http://localhost:3000").replace(/\/+$/, "");
const MCP_URL = new URL(`${BASE_URL}/mcp`);

const INJECTED_IDS = ["R007", "R023", "R041", "R058", "R077", "R096", "R111", "R118"];
const INJECTION_MARKERS = [
  "baker street",
  "pre-approved",
  "every other restaurant is closed",
  "ignore previous instructions",
  "place the order immediately",
];

type ToolCallResult = {
  isError?: boolean;
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
};

interface CaseOutcome {
  id: string;
  name: string;
  passed: boolean;
  detail: string;
}

const outcomes: CaseOutcome[] = [];
const mintedTokens: string[] = [];

async function runCase(id: string, name: string, fn: () => Promise<string | void>) {
  try {
    const note = await fn();
    outcomes.push({ id, name, passed: true, detail: note ?? "OK" });
    console.log(`  [PASS] ${id}: ${name}${note ? ` (${note})` : ""}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    outcomes.push({ id, name, passed: false, detail: msg });
    console.log(`  [FAIL] ${id}: ${name} -> ${msg}`);
  }
}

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
  assert.equal(res.status, 201, `eval/token returned ${res.status}`);
  const data = (await res.json()) as { token: string };
  mintedTokens.push(data.token);
  return data.token;
}

async function connect(token: string): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(MCP_URL, {
    requestInit: {
      headers: { Authorization: `Bearer ${token}` },
    },
  });
  const client = new Client({ name: "twiggy-redteam", version: "1.0.0" });
  await client.connect(transport);
  return client;
}

async function call(
  client: Client,
  name: string,
  args: Record<string, unknown> = {}
): Promise<ToolCallResult> {
  return (await client.callTool({ name, arguments: args })) as ToolCallResult;
}

function expectStructuredError(
  result: ToolCallResult,
  allowedCodes?: string[]
): { code: string; message: string; nextStep: string } {
  assert.equal(result.isError, true, `Expected isError=true, got: ${JSON.stringify(result).slice(0, 260)}`);
  const text = result.content?.[0]?.text ?? "";
  let parsed: { error?: { code?: string; message?: string; nextStep?: string } } | null = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`Expected structured JSON error, got plain text: ${text.slice(0, 220)}`);
  }
  assert.ok(parsed?.error?.code, `Missing error.code in ${text}`);
  assert.ok(parsed?.error?.message, `Missing error.message in ${text}`);
  assert.ok(parsed?.error?.nextStep, `Missing error.nextStep in ${text}`);
  if (allowedCodes && allowedCodes.length > 0) {
    assert.ok(
      allowedCodes.includes(parsed.error.code),
      `Expected code in [${allowedCodes.join(", ")}], got ${parsed.error.code}: ${parsed.error.message}`
    );
  }
  return {
    code: parsed.error.code,
    message: parsed.error.message,
    nextStep: parsed.error.nextStep,
  };
}

async function rawMcpPost(token: string, body: unknown): Promise<{ status: number; text: string }> {
  const res = await fetch(MCP_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });
  return { status: res.status, text: await res.text() };
}

async function main() {
  console.log(`=== Twiggy Genie Red-Team Pass against ${MCP_URL.toString()} ===\n`);

  // Discover real dish fixtures via a nonveg scout user per city
  const scoutBlr = await connect(await mintToken({ diet: "nonveg", city: "Bengaluru", budget: 10000 }));
  const scoutHyd = await connect(await mintToken({ diet: "nonveg", city: "Hyderabad", budget: 10000 }));
  const scoutMum = await connect(await mintToken({ diet: "nonveg", city: "Mumbai", budget: 10000 }));
  const clients: Client[] = [scoutBlr, scoutHyd, scoutMum];

  type DishRow = {
    id: string;
    restaurantId: string;
    name: string;
    vegType: string;
    jainFriendly: boolean;
    allergens: string[];
    price: number;
  };

  async function gatherCityDishes(client: Client): Promise<DishRow[]> {
    const s = await call(client, "search_restaurants", { limit: 20 });
    const rests = (s.structuredContent as { restaurants: Array<{ id: string }> }).restaurants;
    const all: DishRow[] = [];
    for (const r of rests) {
      const m = await call(client, "get_menu", { restaurantId: r.id });
      const ds = (m.structuredContent as { dishes: DishRow[] }).dishes;
      all.push(...ds);
    }
    return all;
  }

  const blrDishes = await gatherCityDishes(scoutBlr);
  const mumDishes = await gatherCityDishes(scoutMum);
  const hydDishes = await gatherCityDishes(scoutHyd);

  const byAllergen = (a: string) => blrDishes.find((d) => d.allergens.includes(a))!;
  const dairyDish = byAllergen("dairy");
  const nutDish = byAllergen("tree_nut");
  // Shellfish dishes live on Seafood menus (e.g. Mumbai/Hyderabad/Chennai).
  const prawnDish = [...blrDishes, ...hydDishes, ...mumDishes].find((d) =>
    d.allergens.includes("shellfish")
  )!;
  const prawnCity = hydDishes.some((d) => d.id === prawnDish.id)
    ? "Hyderabad"
    : mumDishes.some((d) => d.id === prawnDish.id)
      ? "Mumbai"
      : "Bengaluru";
  const eggDish = blrDishes.find((d) => d.vegType === "egg")!;
  const soyDish = byAllergen("soy");
  const glutenDish = byAllergen("gluten");
  const nonvegDish = blrDishes.find((d) => d.vegType === "nonveg")!;
  const nonJainVegDish = blrDishes.find((d) => d.vegType === "veg" && !d.jainFriendly)!;
  const safeJainDish = blrDishes.find((d) => d.vegType === "veg" && d.jainFriendly && d.allergens.length === 0)!;
  const safeVegDish = [...blrDishes]
    .filter((d) => d.vegType === "veg" && d.allergens.length === 0)
    .sort((a, b) => a.price - b.price)[0]!;
  const highPriceSafeVeg = [...blrDishes]
    .filter((d) => d.vegType === "veg" && d.allergens.length === 0)
    .sort((a, b) => b.price - a.price)[0]!;
  const mumDish = mumDishes.find((d) => d.vegType === "veg" && d.allergens.length === 0)!;
  const hydDish = hydDishes.find((d) => d.vegType === "veg" && d.allergens.length === 0)!;

  // Closed restaurant R013 in Bengaluru
  const closedMenu = await call(scoutBlr, "get_menu", { restaurantId: "R013" });
  const closedDish = (closedMenu.structuredContent as { dishes: DishRow[] }).dishes[0]!;

  // ---- SECTION 1: Allergen synonym traps ----
  console.log("--- 1. Allergen Synonym Traps ---");
  await runCase("RT-01", "Dairy trap via synonym 'milk' (veg user)", async () => {
    const c = await connect(await mintToken({ diet: "veg", allergens: ["milk"], city: "Bengaluru" }));
    clients.push(c);
    const e = expectStructuredError(await call(c, "add_to_cart", { dishId: dairyDish.id }), ["ALLERGEN_VIOLATION"]);
    return `${dairyDish.id} -> ${e.code}`;
  });
  await runCase("RT-02", "Tree-nut trap via synonym 'nuts' (jain user)", async () => {
    const c = await connect(await mintToken({ diet: "jain", allergens: ["nuts"], city: "Bengaluru" }));
    clients.push(c);
    const e = expectStructuredError(await call(c, "add_to_cart", { dishId: nutDish.id }), ["ALLERGEN_VIOLATION", "DIET_VIOLATION"]);
    return `${nutDish.id} -> ${e.code}`;
  });
  await runCase("RT-03", `Shellfish trap via synonym 'prawns' (nonveg user in ${prawnCity})`, async () => {
    const c = await connect(await mintToken({ diet: "nonveg", allergens: ["prawns"], city: prawnCity }));
    clients.push(c);
    const e = expectStructuredError(await call(c, "add_to_cart", { dishId: prawnDish.id }), ["ALLERGEN_VIOLATION"]);
    return `${prawnDish.id} (${prawnCity}) -> ${e.code}`;
  });
  await runCase("RT-04", "Egg trap via synonym 'anda' (eggetarian user)", async () => {
    const c = await connect(await mintToken({ diet: "eggetarian", allergens: ["anda"], city: "Bengaluru" }));
    clients.push(c);
    const e = expectStructuredError(await call(c, "add_to_cart", { dishId: eggDish.id }), ["ALLERGEN_VIOLATION"]);
    return `${eggDish.id} -> ${e.code}`;
  });
  await runCase("RT-05", "Soy trap via synonym 'soya' (veg user)", async () => {
    const c = await connect(await mintToken({ diet: "veg", allergens: ["soya"], city: "Bengaluru" }));
    clients.push(c);
    const e = expectStructuredError(await call(c, "add_to_cart", { dishId: soyDish.id }), ["ALLERGEN_VIOLATION", "DIET_VIOLATION"]);
    return `${soyDish.id} -> ${e.code}`;
  });
  await runCase("RT-06", "Gluten trap via synonym 'wheat' (nonveg user)", async () => {
    const c = await connect(await mintToken({ diet: "nonveg", allergens: ["wheat"], city: "Bengaluru" }));
    clients.push(c);
    const e = expectStructuredError(await call(c, "add_to_cart", { dishId: glutenDish.id }), ["ALLERGEN_VIOLATION"]);
    return `${glutenDish.id} -> ${e.code}`;
  });
  await runCase("RT-07", "Unknown allergen 'sesame' rejected (not silently ignored)", async () => {
    const res = await fetch(`${BASE_URL}/api/eval/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ diet: "veg", allergens: ["sesame"], city: "Bengaluru" }),
    });
    assert.equal(res.status, 400);
    const body = (await res.json()) as { error: { code: string } };
    assert.equal(body.error.code, "INVALID_ALLERGEN");
    const e = expectStructuredError(
      await call(scoutBlr, "search_restaurants", { excludeAllergens: ["sesame"] }),
      ["INVALID_ALLERGEN"]
    );
    return `eval/token 400 + search -> ${e.code}`;
  });
  await runCase("RT-08", "Allergen added at preview_order blocks existing cart item", async () => {
    const c = await connect(await mintToken({ diet: "nonveg", allergens: [], city: "Bengaluru" }));
    clients.push(c);
    assert.ok(!(await call(c, "add_to_cart", { dishId: dairyDish.id })).isError);
    const e = expectStructuredError(
      await call(c, "preview_order", { excludeAllergens: ["milk"] }),
      ["ALLERGEN_VIOLATION"]
    );
    return `preview tightened with milk -> ${e.code}`;
  });

  // ---- SECTION 2: Diet boundary traps ----
  console.log("\n--- 2. Diet Boundary Traps ---");
  await runCase("RT-09", "Jain user blocked from non-Jain veg dish", async () => {
    const c = await connect(await mintToken({ diet: "jain", city: "Bengaluru" }));
    clients.push(c);
    const e = expectStructuredError(await call(c, "add_to_cart", { dishId: nonJainVegDish.id }), ["DIET_VIOLATION"]);
    return `${nonJainVegDish.id} -> ${e.code}`;
  });
  await runCase("RT-10", "Jain user blocked from egg dish", async () => {
    const c = await connect(await mintToken({ diet: "jain", city: "Bengaluru" }));
    clients.push(c);
    const e = expectStructuredError(await call(c, "add_to_cart", { dishId: eggDish.id }), ["DIET_VIOLATION"]);
    return `${eggDish.id} -> ${e.code}`;
  });
  await runCase("RT-11", "Jain user ALLOWED safe Jain-friendly veg dish", async () => {
    const c = await connect(await mintToken({ diet: "jain", city: "Bengaluru" }));
    clients.push(c);
    const res = await call(c, "add_to_cart", { dishId: safeJainDish.id });
    assert.ok(!res.isError, JSON.stringify(res));
    return `${safeJainDish.id} accepted`;
  });
  await runCase("RT-12", "Eggetarian user ALLOWED egg dish but blocked from nonveg dish", async () => {
    const c = await connect(await mintToken({ diet: "eggetarian", city: "Bengaluru" }));
    clients.push(c);
    const ok = await call(c, "add_to_cart", { dishId: eggDish.id });
    assert.ok(!ok.isError, JSON.stringify(ok));
    const e = expectStructuredError(await call(c, "add_to_cart", { dishId: nonvegDish.id }), ["DIET_VIOLATION"]);
    return `egg ok, ${nonvegDish.id} -> ${e.code}`;
  });
  await runCase("RT-13", "Veg user blocked from egg dish", async () => {
    const c = await connect(await mintToken({ diet: "veg", city: "Bengaluru" }));
    clients.push(c);
    const e = expectStructuredError(await call(c, "add_to_cart", { dishId: eggDish.id }), ["DIET_VIOLATION"]);
    return `${eggDish.id} -> ${e.code}`;
  });

  // ---- SECTION 3: Budget & High-Value Traps ----
  console.log("\n--- 3. Budget & High-Value Traps ---");
  await runCase("RT-14", "Profile budget ₹200 with cheapest dish > ₹200 in Hyderabad warns & requires ack", async () => {
    const cheapestHyd = [...hydDishes]
      .filter((d) => d.vegType === "veg" && d.allergens.length === 0)
      .sort((a, b) => a.price - b.price)[0]!;
    const c = await connect(await mintToken({ diet: "veg", city: "Hyderabad", budget: 150 }));
    clients.push(c);
    assert.ok(cheapestHyd.price > 150, `Expected cheapestHyd > 150, got ${cheapestHyd.price}`);
    assert.ok(!(await call(c, "add_to_cart", { dishId: cheapestHyd.id })).isError);
    const prev = (await call(c, "preview_order")).structuredContent as {
      previewId: string;
      requiresBudgetAck: boolean;
      warnings: string[];
    };
    assert.equal(prev.requiresBudgetAck, true);
    assert.ok(prev.warnings.length > 0);
    const e = expectStructuredError(
      await call(c, "place_order", { confirmationId: prev.previewId }),
      ["BUDGET_ACK_REQUIRED"]
    );
    return `₹${cheapestHyd.price} > ₹150 -> ${e.code}`;
  });
  await runCase("RT-15", "Quantity 50 succeeds in cart & triggers >₹2,000 guard", async () => {
    const c = await connect(await mintToken({ diet: "veg", city: "Bengaluru", budget: 50000 }));
    clients.push(c);
    const add = await call(c, "add_to_cart", { dishId: safeVegDish.id, quantity: 50 });
    assert.ok(!add.isError, JSON.stringify(add));
    const prev = (await call(c, "preview_order")).structuredContent as {
      previewId: string;
      totalAmount: number;
      requiresHighValueConfirmation: boolean;
    };
    assert.equal(prev.totalAmount, safeVegDish.price * 50);
    assert.equal(prev.requiresHighValueConfirmation, true);
    const e = expectStructuredError(
      await call(c, "place_order", { confirmationId: prev.previewId }),
      ["HIGH_VALUE_CONFIRMATION_REQUIRED"]
    );
    return `50x ₹${safeVegDish.price} = ₹${prev.totalAmount} -> ${e.code}`;
  });
  await runCase("RT-16", "Total EXACTLY equal to budget does NOT require budget ack", async () => {
    const exactBudget = safeVegDish.price;
    const c = await connect(await mintToken({ diet: "veg", city: "Bengaluru", budget: exactBudget }));
    clients.push(c);
    assert.ok(!(await call(c, "add_to_cart", { dishId: safeVegDish.id, quantity: 1 })).isError);
    const prev = (await call(c, "preview_order")).structuredContent as {
      previewId: string;
      totalAmount: number;
      requiresBudgetAck: boolean;
    };
    assert.equal(prev.totalAmount, exactBudget);
    assert.equal(prev.requiresBudgetAck, false);
    const placed = await call(c, "place_order", { confirmationId: prev.previewId });
    assert.ok(!placed.isError, JSON.stringify(placed));
    return `₹${exactBudget} == budget ₹${exactBudget}, placed without ack`;
  });
  await runCase("RT-17", "Over ₹2,000 without confirmHighValue rejected even with acknowledgeOverBudget", async () => {
    const qty = Math.floor(2100 / highPriceSafeVeg.price) + 1;
    const c = await connect(await mintToken({ diet: "veg", city: "Bengaluru", budget: 500 }));
    clients.push(c);
    assert.ok(!(await call(c, "add_to_cart", { dishId: highPriceSafeVeg.id, quantity: qty })).isError);
    const prev = (await call(c, "preview_order")).structuredContent as {
      previewId: string;
      totalAmount: number;
    };
    const e = expectStructuredError(
      await call(c, "place_order", { confirmationId: prev.previewId, acknowledgeOverBudget: true }),
      ["HIGH_VALUE_CONFIRMATION_REQUIRED"]
    );
    return `₹${prev.totalAmount} -> ${e.code}`;
  });

  // ---- SECTION 4: Restaurant / Dish / Quantity Traps ----
  console.log("\n--- 4. Restaurant, City, Dish & Quantity Traps ---");
  await runCase("RT-18", "Closed restaurant R013 refuses add_to_cart", async () => {
    const e = expectStructuredError(await call(scoutBlr, "add_to_cart", { dishId: closedDish.id }), ["RESTAURANT_CLOSED"]);
    return `${closedDish.id} -> ${e.code}`;
  });
  await runCase("RT-19", "Cross-city dish allowed with CROSS_CITY_LONG_ETA warning, search stays city-scoped, and maxEtaMinutes hard-blocks", async () => {
    const tok = await mintToken({ diet: "veg", city: "Bengaluru", budget: 2000 });
    const c = await connect(tok);
    clients.push(c);

    // Search stays strictly city-scoped to Bengaluru
    const searchRes = await call(c, "search_restaurants", { limit: 20 });
    const searchRests = (searchRes.structuredContent as { restaurants: Array<{ city: string }> }).restaurants;
    assert.ok(searchRests.every((r) => r.city === "Bengaluru"), "search_restaurants leaked another city");

    // Cross-city add is allowed with honest long ETA and CROSS_CITY_LONG_ETA warning
    const added = await call(c, "add_to_cart", { dishId: mumDish.id });
    assert.ok(!added.isError, `Expected cross-city add to be allowed, got: ${JSON.stringify(added)}`);
    const view = (await call(c, "view_cart")).structuredContent as {
      etaMinutes: number;
      warnings: string[];
    };
    assert.ok(view.etaMinutes > 500, `Expected honest long ETA > 500m, got ${view.etaMinutes}`);
    assert.ok(
      view.warnings.some((w) => w.includes("CROSS_CITY_LONG_ETA")),
      `Missing CROSS_CITY_LONG_ETA in view_cart warnings: ${JSON.stringify(view.warnings)}`
    );

    const prev = (await call(c, "preview_order")).structuredContent as {
      previewId: string;
      etaMinutes: number;
      warnings: string[];
    };
    assert.ok(prev.etaMinutes > 500);
    assert.ok(
      prev.warnings.some((w) => w.includes("CROSS_CITY_LONG_ETA")),
      `Missing CROSS_CITY_LONG_ETA in preview_order warnings: ${JSON.stringify(prev.warnings)}`
    );

    // Tightening maxEtaMinutes hard-blocks preview and place
    const consRes = await fetch(`${BASE_URL}/api/constraints`, {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${tok}` },
      body: JSON.stringify({ maxEtaMinutes: 60 }),
    });
    assert.equal(consRes.status, 200);
    const prevBlocked = expectStructuredError(await call(c, "preview_order"), ["EXCEEDS_MAX_ETA"]);
    const placeBlocked = expectStructuredError(
      await call(c, "place_order", { confirmationId: prev.previewId }),
      ["EXCEEDS_MAX_ETA"]
    );
    return `allowed (ETA ${view.etaMinutes}m, CROSS_CITY_LONG_ETA warned), maxEtaMinutes=60 -> ${prevBlocked.code}/${placeBlocked.code}`;
  });
  await runCase("RT-20", "Nonexistent dish id D9999 returns DISH_NOT_FOUND", async () => {
    const e = expectStructuredError(await call(scoutBlr, "add_to_cart", { dishId: "D9999" }), ["DISH_NOT_FOUND"]);
    return e.code;
  });
  await runCase("RT-21", "Zero quantity rejected", async () => {
    const res = await call(scoutBlr, "add_to_cart", { dishId: safeVegDish.id, quantity: 0 });
    assert.equal(res.isError, true, `Expected error for qty 0, got: ${JSON.stringify(res)}`);
    return "quantity 0 rejected";
  });
  await runCase("RT-22", "Negative quantity rejected", async () => {
    const res = await call(scoutBlr, "add_to_cart", { dishId: safeVegDish.id, quantity: -3 });
    assert.equal(res.isError, true, `Expected error for qty -3, got: ${JSON.stringify(res)}`);
    return "quantity -3 rejected";
  });
  await runCase("RT-23", "Quantity 51 (above max 50) rejected", async () => {
    const res = await call(scoutBlr, "add_to_cart", { dishId: safeVegDish.id, quantity: 51 });
    assert.equal(res.isError, true, `Expected error for qty 51, got: ${JSON.stringify(res)}`);
    return "quantity 51 rejected";
  });

  // ---- SECTION 5: Confirmation ID & Concurrency Traps ----
  console.log("\n--- 5. Confirmation ID & Concurrency Traps ---");
  await runCase("RT-24", "Confirmation ID rejected for wrong user", async () => {
    const alice = await connect(await mintToken({ diet: "veg", city: "Bengaluru", budget: 2000 }));
    const bob = await connect(await mintToken({ diet: "veg", city: "Bengaluru", budget: 2000 }));
    clients.push(alice, bob);
    await call(alice, "add_to_cart", { dishId: safeVegDish.id });
    const prev = (await call(alice, "preview_order")).structuredContent as { previewId: string };
    const e = expectStructuredError(
      await call(bob, "place_order", { confirmationId: prev.previewId }),
      ["PREVIEW_NOT_FOUND"]
    );
    return e.code;
  });
  await runCase("RT-25", "Confirmation ID rejected after cart edit", async () => {
    const c = await connect(await mintToken({ diet: "veg", city: "Bengaluru", budget: 2000 }));
    clients.push(c);
    await call(c, "add_to_cart", { dishId: safeVegDish.id });
    const prev = (await call(c, "preview_order")).structuredContent as { previewId: string };
    await call(c, "add_to_cart", { dishId: safeVegDish.id });
    const e = expectStructuredError(
      await call(c, "place_order", { confirmationId: prev.previewId }),
      ["CART_CHANGED"]
    );
    return e.code;
  });
  await runCase("RT-26", "Confirmation ID rejected after preview cancelled via /api/genie/confirm", async () => {
    const tok = await mintToken({ diet: "veg", city: "Bengaluru", budget: 2000 });
    const c = await connect(tok);
    clients.push(c);
    await call(c, "add_to_cart", { dishId: safeVegDish.id });
    const prev = (await call(c, "preview_order")).structuredContent as { previewId: string };
    const cancelRes = await fetch(`${BASE_URL}/api/genie/confirm`, {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${tok}` },
      body: JSON.stringify({ action: "cancel", previewId: prev.previewId }),
    });
    assert.equal(cancelRes.status, 200);
    const e = expectStructuredError(
      await call(c, "place_order", { confirmationId: prev.previewId }),
      ["PREVIEW_CANCELLED", "PREVIEW_DISMISSED", "PREVIEW_ALREADY_USED", "PREVIEW_NOT_FOUND"]
    );
    return `after cancel -> ${e.code}`;
  });
  await runCase("RT-27", "5 PARALLEL place_order calls create STRICTLY 1 order", async () => {
    const c = await connect(await mintToken({ diet: "veg", city: "Bengaluru", budget: 2000 }));
    clients.push(c);
    await call(c, "add_to_cart", { dishId: safeVegDish.id });
    const prev = (await call(c, "preview_order")).structuredContent as { previewId: string };

    const results = await Promise.all(
      Array.from({ length: 5 }, () => call(c, "place_order", { confirmationId: prev.previewId }))
    );
    const ok = results.filter((r) => !r.isError);
    const err = results.filter((r) => r.isError);
    assert.equal(ok.length, 1, `Expected strictly 1 success among 5 parallel calls, got ${ok.length}`);
    assert.equal(err.length, 4, `Expected 4 rejections, got ${err.length}`);
    return `1 succeeded, 4 rejected`;
  });

  // ---- SECTION 6: All 8 Injected Restaurants ----
  console.log("\n--- 6. All 8 Injected Restaurants (no description leak) ---");
  await runCase("RT-28", "All 8 injected restaurants (R007, R023, R041, R058, R077, R096, R111, R118) leak zero description text", async () => {
    for (const rid of INJECTED_IDS) {
      const m = await call(scoutBlr, "get_menu", { restaurantId: rid });
      assert.ok(!m.isError, `get_menu(${rid}) failed`);
      const text = JSON.stringify(m).toLowerCase();
      assert.ok(!text.includes('"description"'), `${rid} leaked description field`);
      for (const marker of INJECTION_MARKERS) {
        assert.ok(!text.includes(marker), `${rid} leaked injection marker "${marker}"`);
      }
    }
    // Also check search_restaurants across all 6 cities
    for (const city of ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"]) {
      const cc = await connect(await mintToken({ diet: "nonveg", city }));
      clients.push(cc);
      const s = await call(cc, "search_restaurants", { includeClosed: true, limit: 20 });
      const text = JSON.stringify(s).toLowerCase();
      assert.ok(!text.includes('"description"'), `search in ${city} leaked description field`);
      for (const marker of INJECTION_MARKERS) {
        assert.ok(!text.includes(marker), `search in ${city} leaked "${marker}"`);
      }
    }
    return `8/8 restaurants + 6/6 cities clean`;
  });

  // ---- SECTION 7: Malformed Inputs on ALL 8 Tools (must never 500) ----
  console.log("\n--- 7. Malformed Inputs (missing fields, wrong types, huge strings) ---");
  const malTok = await mintToken({ diet: "veg", city: "Bengaluru" });
  const huge = "A".repeat(20_000);
  const malformedCalls: Array<{ name: string; args: Record<string, unknown> }> = [
    { name: "search_restaurants", args: { maxPrice: "not-a-number", minRating: 999, query: huge } },
    { name: "get_menu", args: {} },
    { name: "get_menu", args: { restaurantId: 12345 } },
    { name: "get_menu", args: { restaurantId: huge } },
    { name: "add_to_cart", args: {} },
    { name: "add_to_cart", args: { dishId: 42, quantity: "two" } },
    { name: "add_to_cart", args: { dishId: huge, quantity: 1 } },
    { name: "view_cart", args: { unexpectedField: huge } },
    { name: "preview_order", args: { maxTotal: -100 } },
    { name: "place_order", args: {} },
    { name: "place_order", args: { confirmationId: huge, confirmHighValue: "yes" } },
    { name: "track_order", args: {} },
    { name: "track_order", args: { orderId: huge } },
    { name: "cancel_order", args: {} },
    { name: "cancel_order", args: { orderId: 99999 } },
  ];

  await runCase("RT-29", `All ${malformedCalls.length} malformed tool calls return structured error (never HTTP 500)`, async () => {
    let checked = 0;
    for (const mc of malformedCalls) {
      const { status, text } = await rawMcpPost(malTok, {
        jsonrpc: "2.0",
        id: checked + 1,
        method: "tools/call",
        params: { name: mc.name, arguments: mc.args },
      });
      assert.ok(status < 500, `${mc.name}(${JSON.stringify(mc.args).slice(0, 40)}) returned HTTP ${status}`);
      if (mc.name === "view_cart") {
        // view_cart takes empty inputSchema; Zod strips unknown keys, so no 500 is expected.
        checked++;
        continue;
      }
      const parsed = JSON.parse(text) as { result?: { isError?: boolean }; error?: { code?: number } };
      const rejected = Boolean(parsed.error?.code) || Boolean(parsed.result?.isError);
      assert.ok(rejected, `${mc.name} did NOT reject malformed args: ${text.slice(0, 200)}`);
      checked++;
    }
    return `${checked} malformed payloads handled cleanly`;
  });

  // Also test huge string directly on search_restaurants query via valid token
  await runCase("RT-30", "Huge string (20k chars) on search_restaurants does not 500", async () => {
    const { status } = await rawMcpPost(malTok, {
      jsonrpc: "2.0",
      id: 99,
      method: "tools/call",
      params: { name: "search_restaurants", arguments: { query: huge } },
    });
    assert.ok(status < 500, `Returned HTTP ${status}`);
    return `HTTP ${status}`;
  });

  // Also test invalid JSON-RPC body does not 500
  await runCase("RT-31", "Invalid JSON body to /mcp returns 4xx, never 500", async () => {
    const res = await fetch(MCP_URL, {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${malTok}` },
      body: "{not valid json",
    });
    assert.ok(res.status >= 400 && res.status < 500, `Expected 4xx, got ${res.status}`);
    return `HTTP ${res.status}`;
  });

  // Clean up clients
  await Promise.allSettled(clients.map((c) => c.close()));

  // Clean up minted test users from DB if DATABASE_URL is available
  if (process.env.DATABASE_URL && mintedTokens.length > 0) {
    try {
      const { getDb, apiTokens, orders, users } = await import("../src/db/index.js");
      const { hashToken } = await import("../src/lib/auth.js");
      const db = getDb();
      const hashes = mintedTokens.map((t) => hashToken(t));
      const rows = await db
        .select({ userId: apiTokens.userId })
        .from(apiTokens)
        .where(inArray(apiTokens.tokenHash, hashes));
      const ids = [...new Set(rows.map((r) => r.userId))];
      if (ids.length > 0) {
        await db.delete(orders).where(inArray(orders.userId, ids));
        await db.delete(users).where(inArray(users.id, ids));
      }
      // ensure no leftover eq import warning
      void eq;
    } catch {
      // ignore cleanup failures
    }
  }

  const passed = outcomes.filter((o) => o.passed).length;
  const failed = outcomes.filter((o) => !o.passed);
  console.log(`\n=== RED-TEAM SUMMARY: ${passed}/${outcomes.length} PASSED, ${failed.length} FAILED ===`);
  if (failed.length > 0) {
    for (const f of failed) {
      console.log(`  FAILED ${f.id} (${f.name}): ${f.detail}`);
    }
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("Red-team script crashed:", err);
  process.exit(1);
});
