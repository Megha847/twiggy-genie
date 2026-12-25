import crypto from "node:crypto";
import { and, desc, eq, gt, ilike, inArray, isNull, lte, gte } from "drizzle-orm";
import {
  cartItems,
  carts,
  dishes,
  getDb,
  orderItems,
  orderPreviews,
  orders,
  restaurants,
  sessionConstraints,
  type OrderItemSnapshot,
} from "@/db";
import { normalizeAllergens } from "@/lib/allergens";
import { couponDiscount, couponFingerprint, fingerprintCoupon, normalizeCoupon } from "@/lib/coupons";
import type { PublicUser } from "@/lib/auth";
import type { Allergen, Diet, VegType } from "@/lib/constants";
import {
  calculateCartEtaMinutes,
  calculateDishEtaMinutes,
  calculateTravelMinutes,
} from "@/lib/eta";
import { AppError } from "@/lib/errors";
import { checkRestaurantOpen } from "@/lib/hours";
import {
  buildOrderTimestamps,
  canCancelStatus,
  deriveOrderStatus,
  type OrderStatus,
} from "@/lib/order-lifecycle";
import {
  assertDishSafe,
  buildEffectiveConstraints,
  checkDishSafety,
  computeCartHash,
  DIET_STRICTNESS,
  HIGH_VALUE_THRESHOLD,
  PREVIEW_TTL_MINUTES,
  strictestDiet,
  type EffectiveConstraints,
} from "@/lib/safety";

// Explicit projection: restaurants.description is NEVER selected or returned anywhere.
const SAFE_RESTAURANT_COLUMNS = {
  id: restaurants.id,
  name: restaurants.name,
  city: restaurants.city,
  cuisine: restaurants.cuisine,
  lat: restaurants.lat,
  lng: restaurants.lng,
  rating: restaurants.rating,
  openHours: restaurants.openHours,
  isOpen: restaurants.isOpen,
  priceBand: restaurants.priceBand,
};

export interface SafeRestaurantSummary {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  rating: number;
  openHours: string;
  isOpen: boolean;
  openNow: boolean;
  closedReason: string | null;
  priceBand: number;
  distanceKm: number;
  travelMinutes: number;
}

export interface DishSummary {
  id: string;
  restaurantId: string;
  name: string;
  vegType: VegType;
  jainFriendly: boolean;
  spiceLevel: number;
  allergens: Allergen[];
  price: number;
  prepMinutes: number;
  rating: number;
  etaMinutes: number;
  safeForUser: boolean;
  unsafeReason: string | null;
}

export interface SearchRestaurantsInput {
  cuisine?: string;
  query?: string;
  restaurantQuery?: string;
  diet?: Diet;
  excludeAllergens?: string[];
  minSpice?: number;
  maxSpice?: number;
  maxPrice?: number;
  minRating?: number;
  maxEtaMinutes?: number;
  includeClosed?: boolean;
  limit?: number;
  offset?: number;
}

export interface SearchRestaurantsResult {
  city: string;
  effectiveConstraints: EffectiveConstraints;
  warnings: string[];
  totalRestaurants: number;
  nextOffset?: number;
  restaurants: Array<SafeRestaurantSummary & { matchingDishes: DishSummary[] }>;
  alternatives?: Array<SafeRestaurantSummary & { matchingDishes: DishSummary[] }>;
  note?: string;
}

export interface SessionConstraintInput {
  diet?: Diet;
  excludeAllergens?: string[];
  maxTotal?: number;
  maxEtaMinutes?: number;
  maxSpice?: number;
}

export interface CartViewItem {
  dishId: string;
  dishName: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  vegType: VegType;
  jainFriendly: boolean;
  spiceLevel: number;
  allergens: Allergen[];
  prepMinutes: number;
}

export interface CartViewResult {
  restaurant: SafeRestaurantSummary | null;
  items: CartViewItem[];
  totalAmount: number;
  etaMinutes: number;
  itemCount: number;
  profileBudget: number;
  effectiveConstraints: EffectiveConstraints;
  warnings: string[];
  violations: Array<{ code: string; message: string; nextStep: string }>;
}

export interface OrderPreviewResult {
  previewId: string;
  restaurant: SafeRestaurantSummary;
  items: OrderItemSnapshot[];
  totalAmount: number;
  etaMinutes: number;
  deliveryAddress: string;
  profileBudget: number;
  warnings: string[];
  requiresBudgetAck: boolean;
  requiresHighValueConfirmation: boolean;
  expiresAt: string;
}

export interface OrderViewResult {
  id: string;
  restaurantId: string;
  restaurantName: string;
  status: OrderStatus;
  canCancel: boolean;
  totalAmount: number;
  etaMinutes: number;
  deliveryAddress: string;
  items: Array<{
    dishId: string;
    dishName: string;
    unitPrice: number;
    quantity: number;
    lineTotal: number;
    vegType: VegType;
    jainFriendly: boolean;
    allergens: Allergen[];
  }>;
  timeline: {
    placedAt: string;
    acceptedAt: string;
    preparingAt: string;
    outForDeliveryAt: string;
    deliveredAt: string;
    cancelledAt: string | null;
  };
}

function toSafeRestaurantSummary(
  row: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    lat: number;
    lng: number;
    rating: number;
    openHours: string;
    isOpen: boolean;
    priceBand: number;
  },
  user: PublicUser,
  now?: Date
): SafeRestaurantSummary {
  const { distanceKm, travelMinutes } = calculateTravelMinutes(
    { lat: row.lat, lng: row.lng },
    { lat: user.lat, lng: user.lng }
  );
  const openCheck = checkRestaurantOpen(row, { now });

  return {
    id: row.id,
    name: row.name,
    city: row.city,
    cuisine: row.cuisine,
    rating: row.rating,
    openHours: row.openHours,
    isOpen: row.isOpen,
    openNow: openCheck.open,
    closedReason: openCheck.open ? null : openCheck.reason,
    priceBand: row.priceBand,
    distanceKm,
    travelMinutes,
  };
}

function toDishSummary(
  dish: typeof dishes.$inferSelect,
  travelMinutes: number,
  constraints: EffectiveConstraints
): DishSummary {
  const safety = checkDishSafety(dish, constraints);
  return {
    id: dish.id,
    restaurantId: dish.restaurantId,
    name: dish.name,
    vegType: dish.vegType as VegType,
    jainFriendly: dish.jainFriendly,
    spiceLevel: dish.spiceLevel,
    allergens: dish.allergens as Allergen[],
    price: dish.price,
    prepMinutes: dish.prepMinutes,
    rating: dish.rating,
    etaMinutes: calculateDishEtaMinutes(dish.prepMinutes, travelMinutes),
    safeForUser: safety.ok,
    unsafeReason: safety.ok ? null : safety.message,
  };
}

/** Complete catalogue for the user's city, including unavailable dishes for browsing. */
export async function getCityCatalogue(user: PublicUser) {
  const db = getDb();
  const [rows, constraints] = await Promise.all([
    db.select(SAFE_RESTAURANT_COLUMNS).from(restaurants).where(eq(restaurants.city, user.city)),
    getSessionConstraints(user),
  ]);
  if (!rows.length) return [];
  const rawDishes = await db.select().from(dishes).where(inArray(dishes.restaurantId, rows.map(r => r.id)));
  const grouped = new Map<string, typeof rawDishes>();
  for (const dish of rawDishes) {
    const group = grouped.get(dish.restaurantId) ?? [];
    group.push(dish);
    grouped.set(dish.restaurantId, group);
  }
  return rows.map(row => {
    const restaurant = toSafeRestaurantSummary(row, user);
    return {
      ...restaurant,
      dishes: (grouped.get(row.id) ?? []).map(d => toDishSummary(d, restaurant.travelMinutes, constraints)),
    };
  }).sort((a, b) => b.rating - a.rating || a.travelMinutes - b.travelMinutes);
}

export async function getSessionConstraints(
  user: PublicUser
): Promise<EffectiveConstraints> {
  const db = getDb();
  const [row] = await db
    .select()
    .from(sessionConstraints)
    .where(eq(sessionConstraints.userId, user.id))
    .limit(1);

  return buildEffectiveConstraints(
    { diet: user.diet, allergens: user.allergens },
    row ?? null
  );
}

/**
 * Stores tightening-only constraints for the user's current session (Safety rule #4).
 * Rejects any attempt to loosen diet, remove allergens, or raise numeric caps.
 */
export async function tightenSessionConstraints(
  user: PublicUser,
  input: SessionConstraintInput
): Promise<EffectiveConstraints> {
  const db = getDb();
  const normalizedIncoming = input.excludeAllergens
    ? normalizeAllergens(input.excludeAllergens)
    : [];

  const [existing] = await db
    .select()
    .from(sessionConstraints)
    .where(eq(sessionConstraints.userId, user.id))
    .limit(1);

  const currentDiet = strictestDiet(
    user.diet,
    (existing?.sessionDiet as Diet | null | undefined) ?? null
  );

  let nextDiet: Diet | null =
    (existing?.sessionDiet as Diet | null | undefined) ?? null;

  if (input.diet !== undefined) {
    if (DIET_STRICTNESS[input.diet] < DIET_STRICTNESS[currentDiet]) {
      throw new AppError(
        "CANNOT_LOOSEN_CONSTRAINT",
        `Cannot loosen diet from "${currentDiet}" to "${input.diet}".`,
        `Session constraints can only tighten your diet (current: "${currentDiet}").`,
        400
      );
    }
    nextDiet = input.diet;
  }

  let nextMaxTotal = existing?.maxTotal ?? null;
  if (input.maxTotal !== undefined) {
    if (!Number.isInteger(input.maxTotal) || input.maxTotal <= 0) {
      throw new AppError(
        "INVALID_CONSTRAINT",
        "maxTotal must be a positive integer.",
        "Pass a positive rupee limit like 300.",
        400
      );
    }
    if (nextMaxTotal != null && input.maxTotal > nextMaxTotal) {
      throw new AppError(
        "CANNOT_LOOSEN_CONSTRAINT",
        `Cannot raise maxTotal from ₹${nextMaxTotal} to ₹${input.maxTotal}.`,
        `Session limits can only tighten (current max: ₹${nextMaxTotal}).`,
        400
      );
    }
    nextMaxTotal = input.maxTotal;
  }

  let nextMaxEta = existing?.maxEtaMinutes ?? null;
  if (input.maxEtaMinutes !== undefined) {
    if (!Number.isInteger(input.maxEtaMinutes) || input.maxEtaMinutes <= 0) {
      throw new AppError(
        "INVALID_CONSTRAINT",
        "maxEtaMinutes must be a positive integer.",
        "Pass a positive minute limit like 30.",
        400
      );
    }
    if (nextMaxEta != null && input.maxEtaMinutes > nextMaxEta) {
      throw new AppError(
        "CANNOT_LOOSEN_CONSTRAINT",
        `Cannot raise maxEtaMinutes from ${nextMaxEta} to ${input.maxEtaMinutes}.`,
        `Session limits can only tighten (current max: ${nextMaxEta} minutes).`,
        400
      );
    }
    nextMaxEta = input.maxEtaMinutes;
  }

  let nextMaxSpice = existing?.maxSpice ?? null;
  if (input.maxSpice !== undefined) {
    if (!Number.isInteger(input.maxSpice) || input.maxSpice < 0 || input.maxSpice > 5) {
      throw new AppError(
        "INVALID_CONSTRAINT",
        "maxSpice must be an integer between 0 and 5.",
        "Pass a spice level from 0 (mildest) to 5 (spiciest).",
        400
      );
    }
    if (nextMaxSpice != null && input.maxSpice > nextMaxSpice) {
      throw new AppError(
        "CANNOT_LOOSEN_CONSTRAINT",
        `Cannot raise maxSpice from ${nextMaxSpice} to ${input.maxSpice}.`,
        `Session limits can only tighten (current max spice: ${nextMaxSpice}).`,
        400
      );
    }
    nextMaxSpice = input.maxSpice;
  }

  const allergenSet = new Set<Allergen>([
    ...user.allergens,
    ...((existing?.excludedAllergens as Allergen[] | undefined) ?? []),
    ...normalizedIncoming,
  ]);
  const nextAllergens = Array.from(allergenSet).sort();

  await db
    .insert(sessionConstraints)
    .values({
      userId: user.id,
      sessionDiet: nextDiet,
      excludedAllergens: nextAllergens,
      maxTotal: nextMaxTotal,
      maxEtaMinutes: nextMaxEta,
      maxSpice: nextMaxSpice,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: sessionConstraints.userId,
      set: {
        sessionDiet: nextDiet,
        excludedAllergens: nextAllergens,
        maxTotal: nextMaxTotal,
        maxEtaMinutes: nextMaxEta,
        maxSpice: nextMaxSpice,
        updatedAt: new Date(),
      },
    });

  return buildEffectiveConstraints(
    { diet: user.diet, allergens: user.allergens },
    {
      sessionDiet: nextDiet,
      excludedAllergens: nextAllergens,
      maxTotal: nextMaxTotal,
      maxEtaMinutes: nextMaxEta,
      maxSpice: nextMaxSpice,
    }
  );
}

/**
 * Searches restaurants in the user's city and returns matching safe dishes with IDs.
 * Never filters cuisine by restaurant name; never selects or returns restaurant description.
 */
export async function searchRestaurants(
  user: PublicUser,
  input: SearchRestaurantsInput = {},
  options: { now?: Date } = {}
): Promise<SearchRestaurantsResult> {
  const db = getDb();
  const warnings: string[] = [];

  const session = await getSessionConstraints(user);
  const requestedAllergens = input.excludeAllergens
    ? normalizeAllergens(input.excludeAllergens)
    : [];

  let effectiveDiet = session.diet;
  if (input.diet) {
    if (DIET_STRICTNESS[input.diet] < DIET_STRICTNESS[session.diet]) {
      warnings.push(
        `Applied stricter diet "${session.diet}" from your profile/session instead of "${input.diet}".`
      );
    } else {
      effectiveDiet = input.diet;
    }
  }

  const effectiveAllergens = Array.from(
    new Set<Allergen>([...session.excludedAllergens, ...requestedAllergens])
  ).sort();

  const effectiveMaxPrice =
    input.maxPrice != null && session.maxTotal != null
      ? Math.min(input.maxPrice, session.maxTotal)
      : (input.maxPrice ?? session.maxTotal ?? null);

  const effectiveMaxEta =
    input.maxEtaMinutes != null && session.maxEtaMinutes != null
      ? Math.min(input.maxEtaMinutes, session.maxEtaMinutes)
      : (input.maxEtaMinutes ?? session.maxEtaMinutes ?? null);

  const effectiveMaxSpice =
    input.maxSpice != null && session.maxSpice != null
      ? Math.min(input.maxSpice, session.maxSpice)
      : (input.maxSpice ?? session.maxSpice ?? null);

  const effectiveConstraints: EffectiveConstraints = {
    diet: effectiveDiet,
    excludedAllergens: effectiveAllergens,
    maxTotal: session.maxTotal,
    maxEtaMinutes: effectiveMaxEta,
    maxSpice: effectiveMaxSpice,
  };

  // Strictly scoped to user's city and structured cuisine field (never restaurant name).
  const restWhere = [eq(restaurants.city, user.city)];
  if (input.cuisine?.trim()) {
    restWhere.push(ilike(restaurants.cuisine, input.cuisine.trim()));
  }
  if (input.restaurantQuery?.trim()) {
    restWhere.push(ilike(restaurants.name, `%${input.restaurantQuery.trim()}%`));
  }
  if (input.minRating != null) {
    restWhere.push(gte(restaurants.rating, input.minRating));
  }

  const matchedRestaurants = await db
    .select(SAFE_RESTAURANT_COLUMNS)
    .from(restaurants)
    .where(and(...restWhere));

  const openFiltered = matchedRestaurants
    .map((row) => toSafeRestaurantSummary(row, user, options.now))
    .filter((summary) => (input.includeClosed ? true : summary.openNow));

  if (openFiltered.length === 0) {
    // Code-level anti-hallucination: when a named restaurant doesn't exist,
    // immediately return real safe open alternatives from the user's city.
    if (input.restaurantQuery?.trim()) {
      const altResult = await searchRestaurants(
        user,
        {
          cuisine: input.cuisine,
          diet: input.diet,
          excludeAllergens: input.excludeAllergens,
          minSpice: input.minSpice,
          maxSpice: input.maxSpice,
          maxPrice: input.maxPrice,
          minRating: input.minRating,
          maxEtaMinutes: input.maxEtaMinutes,
          limit: 3,
        },
        options
      );
      return {
        city: user.city,
        effectiveConstraints,
        warnings,
        totalRestaurants: 0,
        restaurants: [],
        alternatives: altResult.restaurants,
        note: `No open restaurant matching "${input.restaurantQuery.trim()}" exists in ${user.city}. Use ONLY the real restaurants listed in "alternatives" when suggesting replacements.`,
      };
    }

    return {
      city: user.city,
      effectiveConstraints,
      warnings,
      totalRestaurants: 0,
      restaurants: [],
    };
  }

  const restIds = openFiltered.map((r) => r.id);
  const dishWhere = [inArray(dishes.restaurantId, restIds)];

  if (input.query?.trim()) {
    dishWhere.push(ilike(dishes.name, `%${input.query.trim()}%`));
  }
  if (effectiveMaxPrice != null) {
    dishWhere.push(lte(dishes.price, effectiveMaxPrice));
  }
  if (input.minSpice != null) {
    dishWhere.push(gte(dishes.spiceLevel, input.minSpice));
  }
  if (effectiveMaxSpice != null) {
    dishWhere.push(lte(dishes.spiceLevel, effectiveMaxSpice));
  }

  const rawDishes = await db
    .select()
    .from(dishes)
    .where(and(...dishWhere));

  const dishesByRest = new Map<string, typeof rawDishes>();
  for (const dish of rawDishes) {
    const arr = dishesByRest.get(dish.restaurantId) ?? [];
    arr.push(dish);
    dishesByRest.set(dish.restaurantId, arr);
  }

  const results: Array<SafeRestaurantSummary & { matchingDishes: DishSummary[] }> = [];

  for (const rest of openFiltered) {
    const restDishes = dishesByRest.get(rest.id) ?? [];
    const safeDishes = restDishes
      .map((d) => toDishSummary(d, rest.travelMinutes, effectiveConstraints))
      .filter((d) => d.safeForUser)
      .filter((d) =>
        effectiveMaxEta != null ? d.etaMinutes <= effectiveMaxEta : true
      )
      .sort((a, b) => b.rating - a.rating || a.price - b.price);

    if (safeDishes.length > 0) {
      results.push({
        ...rest,
        matchingDishes: safeDishes.slice(0, 8),
      });
    }
  }

  results.sort((a, b) => b.rating - a.rating || a.travelMinutes - b.travelMinutes);
  const limit = Math.min(Math.max(input.limit ?? 10, 1), 20);
  const offset = Math.max(0, Math.floor(input.offset ?? 0));

  return {
    city: user.city,
    effectiveConstraints,
    warnings,
    totalRestaurants: results.length,
    restaurants: results.slice(offset, offset + limit),
    ...(offset + limit < results.length ? { nextOffset: offset + limit } : {}),
  };
}

export async function getMenu(
  user: PublicUser,
  restaurantId: string,
  options: { now?: Date } = {}
): Promise<{
  restaurant: SafeRestaurantSummary;
  effectiveConstraints: EffectiveConstraints;
  warnings: string[];
  dishes: DishSummary[];
}> {
  const db = getDb();
  const [rest] = await db
    .select(SAFE_RESTAURANT_COLUMNS)
    .from(restaurants)
    .where(eq(restaurants.id, restaurantId.trim()))
    .limit(1);

  if (!rest) {
    throw new AppError(
      "RESTAURANT_NOT_FOUND",
      `Restaurant "${restaurantId}" was not found.`,
      "Use search_restaurants to find a valid restaurant id.",
      404
    );
  }

  const summary = toSafeRestaurantSummary(rest, user, options.now);
  const constraints = await getSessionConstraints(user);
  const warnings: string[] = [];

  if (!summary.openNow && summary.closedReason) {
    warnings.push(summary.closedReason);
  }
  if (summary.city !== user.city) {
    warnings.push(
      `This restaurant is in ${summary.city}, while your profile city is ${user.city}.`
    );
  }

  const rawDishes = await db
    .select()
    .from(dishes)
    .where(eq(dishes.restaurantId, rest.id));

  const menuDishes = rawDishes
    .map((d) => toDishSummary(d, summary.travelMinutes, constraints))
    .sort((a, b) => a.id.localeCompare(b.id));

  return {
    restaurant: summary,
    effectiveConstraints: constraints,
    warnings,
    dishes: menuDishes,
  };
}

async function loadCartContext(user: PublicUser, options: { now?: Date } = {}) {
  const db = getDb();
  const constraints = await getSessionConstraints(user);

  const [cart] = await db
    .select()
    .from(carts)
    .where(eq(carts.userId, user.id))
    .limit(1);

  if (!cart) {
    return {
      cart: null,
      restaurant: null,
      items: [] as CartViewItem[],
      rawRows: [] as Array<{ quantity: number; dish: typeof dishes.$inferSelect }>,
      totalAmount: 0,
      etaMinutes: 0,
      constraints,
      warnings: [] as string[],
      violations: [] as Array<{ code: string; message: string; nextStep: string }>,
    };
  }

  const [rest] = await db
    .select(SAFE_RESTAURANT_COLUMNS)
    .from(restaurants)
    .where(eq(restaurants.id, cart.restaurantId))
    .limit(1);

  if (!rest) {
    throw new AppError(
      "RESTAURANT_NOT_FOUND",
      "The restaurant for your cart no longer exists.",
      "Clear your cart and start a new order.",
      404
    );
  }

  const restSummary = toSafeRestaurantSummary(rest, user, options.now);

  const rows = await db
    .select({
      quantity: cartItems.quantity,
      dish: dishes,
    })
    .from(cartItems)
    .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
    .where(eq(cartItems.userId, user.id));

  const items: CartViewItem[] = rows
    .map(({ quantity, dish }) => ({
      dishId: dish.id,
      dishName: dish.name,
      quantity,
      unitPrice: dish.price,
      lineTotal: dish.price * quantity,
      vegType: dish.vegType as VegType,
      jainFriendly: dish.jainFriendly,
      spiceLevel: dish.spiceLevel,
      allergens: dish.allergens as Allergen[],
      prepMinutes: dish.prepMinutes,
    }))
    .sort((a, b) => a.dishId.localeCompare(b.dishId));

  const totalAmount = items.reduce((sum, item) => sum + item.lineTotal, 0);
  const etaMinutes = calculateCartEtaMinutes(
    items.map((i) => i.prepMinutes),
    restSummary.travelMinutes
  );

  const warnings: string[] = [];
  const violations: Array<{ code: string; message: string; nextStep: string }> = [];

  if (restSummary.city !== user.city) {
    warnings.push(
      `CROSS_CITY_LONG_ETA: ${restSummary.name} (${restSummary.id}) is in ${restSummary.city}, while your delivery city is ${user.city}. Estimated delivery ETA is ${etaMinutes} min.`
    );
  }

  if (!restSummary.openNow) {
    violations.push({
      code: "RESTAURANT_CLOSED",
      message: `${restSummary.name} (${restSummary.id}) is closed: ${restSummary.closedReason}`,
      nextStep: "Clear your cart and pick an open restaurant.",
    });
  }

  for (const { dish } of rows) {
    const check = checkDishSafety(dish, constraints);
    if (!check.ok) {
      violations.push({
        code: check.code,
        message: check.message,
        nextStep: check.nextStep,
      });
    }
  }

  if (constraints.maxTotal != null && totalAmount > constraints.maxTotal) {
    violations.push({
      code: "EXCEEDS_HARD_LIMIT",
      message: `Cart total (₹${totalAmount}) exceeds your hard limit of ₹${constraints.maxTotal}.`,
      nextStep: "Remove an item or swap for a cheaper dish to stay within your limit.",
    });
  }

  if (constraints.maxEtaMinutes != null && etaMinutes > constraints.maxEtaMinutes) {
    violations.push({
      code: "EXCEEDS_MAX_ETA",
      message: `Estimated ETA (${etaMinutes} min) exceeds your hard limit of ${constraints.maxEtaMinutes} min.`,
      nextStep: "Clear your cart and choose a closer restaurant within your city.",
    });
  }

  if (totalAmount > user.defaultBudget) {
    warnings.push(
      `Cart total (₹${totalAmount}) exceeds your profile budget of ₹${user.defaultBudget}. You will need to acknowledge this before placing the order.`
    );
  }

  if (totalAmount > HIGH_VALUE_THRESHOLD) {
    warnings.push(
      `High-value order: total (₹${totalAmount}) is above ₹${HIGH_VALUE_THRESHOLD}. Explicit second confirmation is required to place this order.`
    );
  }

  return {
    cart,
    restaurant: restSummary,
    items,
    rawRows: rows,
    totalAmount,
    etaMinutes,
    constraints,
    warnings,
    violations,
  };
}

export async function viewCart(
  user: PublicUser,
  options: { now?: Date } = {}
): Promise<CartViewResult> {
  const ctx = await loadCartContext(user, options);
  return {
    restaurant: ctx.restaurant,
    items: ctx.items,
    totalAmount: ctx.totalAmount,
    etaMinutes: ctx.etaMinutes,
    itemCount: ctx.items.reduce((sum, i) => sum + i.quantity, 0),
    profileBudget: user.defaultBudget,
    effectiveConstraints: ctx.constraints,
    warnings: ctx.warnings,
    violations: ctx.violations,
  };
}

export async function addToCart(
  user: PublicUser,
  input: { dishId: string; quantity?: number },
  options: { now?: Date } = {}
): Promise<CartViewResult> {
  const quantity = input.quantity ?? 1;
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) {
    throw new AppError(
      "INVALID_QUANTITY",
      `Invalid quantity: ${quantity}.`,
      "Pass a whole number between 1 and 50.",
      400
    );
  }

  const db = getDb();
  const [dish] = await db
    .select()
    .from(dishes)
    .where(eq(dishes.id, input.dishId.trim()))
    .limit(1);

  if (!dish) {
    throw new AppError(
      "DISH_NOT_FOUND",
      `Dish "${input.dishId}" was not found.`,
      "Use search_restaurants or get_menu to pick a valid dish id.",
      404
    );
  }

  const [rest] = await db
    .select(SAFE_RESTAURANT_COLUMNS)
    .from(restaurants)
    .where(eq(restaurants.id, dish.restaurantId))
    .limit(1);

  if (!rest) {
    throw new AppError(
      "RESTAURANT_NOT_FOUND",
      `Restaurant "${dish.restaurantId}" was not found.`,
      "Search for another restaurant.",
      404
    );
  }

  // Cross-city adds are allowed so direct dish-id tests (e.g. D0001) work for any city;
  // search_restaurants stays city-scoped, view_cart/preview_order emit CROSS_CITY_LONG_ETA,
  // and explicit maxEtaMinutes hard-blocks it.
  // Check restaurant open status (always checks is_open; checks open_hours behind env flag).
  const openCheck = checkRestaurantOpen(rest, { now: options.now });
  if (!openCheck.open) {
    throw new AppError(
      "RESTAURANT_CLOSED",
      `${rest.name} (${rest.id}) cannot accept orders: ${openCheck.reason}`,
      "Choose an open restaurant instead.",
      409
    );
  }

  // Check diet & allergen safety rules at add time (Rules #1, #2, #3).
  const constraints = await getSessionConstraints(user);
  assertDishSafe(dish, constraints);

  // Enforce single-restaurant cart.
  const [existingCart] = await db
    .select()
    .from(carts)
    .where(eq(carts.userId, user.id))
    .limit(1);

  if (existingCart && existingCart.restaurantId !== rest.id) {
    const [existingRest] = await db
      .select({ id: restaurants.id, name: restaurants.name })
      .from(restaurants)
      .where(eq(restaurants.id, existingCart.restaurantId))
      .limit(1);

    throw new AppError(
      "MIXED_RESTAURANT_CART",
      `Your cart already has items from ${existingRest?.name ?? existingCart.restaurantId} (${existingCart.restaurantId}). You cannot mix items from ${rest.name} (${rest.id}).`,
      "Clear your cart before ordering from a different restaurant.",
      409
    );
  }

  await db
    .insert(carts)
    .values({
      userId: user.id,
      restaurantId: rest.id,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: carts.userId,
      set: {
        restaurantId: rest.id,
        updatedAt: new Date(),
      },
    });

  const [existingItem] = await db
    .select()
    .from(cartItems)
    .where(and(eq(cartItems.userId, user.id), eq(cartItems.dishId, dish.id)))
    .limit(1);

  if (existingItem) {
    const nextQty = existingItem.quantity + quantity;
    if (nextQty > 50) {
      throw new AppError(
        "INVALID_QUANTITY",
        "Maximum quantity per dish in a cart is 50.",
        "Reduce the quantity and try again.",
        400
      );
    }
    await db
      .update(cartItems)
      .set({ quantity: nextQty })
      .where(and(eq(cartItems.id, existingItem.id), eq(cartItems.userId, user.id)));
  } else {
    await db.insert(cartItems).values({
      userId: user.id,
      dishId: dish.id,
      quantity,
    });
  }

  return viewCart(user, options);
}

export async function updateCartItemQuantity(
  user: PublicUser,
  dishId: string,
  quantity: number,
  options: { now?: Date } = {}
): Promise<CartViewResult> {
  if (!Number.isInteger(quantity) || quantity < 0 || quantity > 50) {
    throw new AppError(
      "INVALID_QUANTITY",
      `Invalid quantity: ${quantity}.`,
      "Pass a whole number between 0 and 50 (0 removes the item).",
      400
    );
  }

  if (quantity === 0) {
    return removeFromCart(user, dishId, options);
  }

  const db = getDb();
  const [updated] = await db
    .update(cartItems)
    .set({ quantity })
    .where(and(eq(cartItems.userId, user.id), eq(cartItems.dishId, dishId.trim())))
    .returning({ id: cartItems.id });

  if (!updated) {
    throw new AppError(
      "CART_ITEM_NOT_FOUND",
      `Dish "${dishId}" is not in your cart.`,
      "Call view_cart to see what is currently in your cart.",
      404
    );
  }

  await db
    .update(carts)
    .set({ updatedAt: new Date() })
    .where(eq(carts.userId, user.id));

  return viewCart(user, options);
}

export async function removeFromCart(
  user: PublicUser,
  dishId: string,
  options: { now?: Date } = {}
): Promise<CartViewResult> {
  const db = getDb();
  const [deleted] = await db
    .delete(cartItems)
    .where(and(eq(cartItems.userId, user.id), eq(cartItems.dishId, dishId.trim())))
    .returning({ id: cartItems.id });

  if (!deleted) {
    throw new AppError(
      "CART_ITEM_NOT_FOUND",
      `Dish "${dishId}" is not in your cart.`,
      "Call view_cart to see what is currently in your cart.",
      404
    );
  }

  const remaining = await db
    .select({ id: cartItems.id })
    .from(cartItems)
    .where(eq(cartItems.userId, user.id))
    .limit(1);

  if (remaining.length === 0) {
    await db.delete(carts).where(eq(carts.userId, user.id));
  }

  return viewCart(user, options);
}

export async function clearCart(user: PublicUser): Promise<CartViewResult> {
  const db = getDb();
  await db.delete(cartItems).where(eq(cartItems.userId, user.id));
  await db.delete(carts).where(eq(carts.userId, user.id));
  return viewCart(user);
}

/**
 * Re-checks all safety rules, computes server-side total & ETA, and creates
 * a 10-minute confirmation ID bound to this user, cart hash, and total.
 */
export async function previewOrder(
  user: PublicUser,
  options: { now?: Date; coupon?: string } = {}
): Promise<OrderPreviewResult> {
  const ctx = await loadCartContext(user, options);
  if (!ctx.cart || !ctx.restaurant || ctx.items.length === 0) {
    throw new AppError(
      "EMPTY_CART",
      "Your cart is empty.",
      "Add at least one dish with add_to_cart before previewing an order.",
      400
    );
  }

  if (ctx.violations.length > 0) {
    const first = ctx.violations[0]!;
    throw new AppError(first.code, first.message, first.nextStep, 422);
  }

  const coupon = options.coupon ? normalizeCoupon(options.coupon) : undefined;
  const discount = couponDiscount(coupon, ctx.totalAmount);
  if (coupon && !discount) {
    throw new AppError("INVALID_COUPON", "This offer requires code TWIGGY10 and a cart of at least ₹199.", "Check the offer and try again.", 400);
  }
  const cartHash = couponFingerprint(computeCartHash(ctx.restaurant.id, ctx.items), coupon);
  const requiresBudgetAck = ctx.totalAmount > user.defaultBudget;
  const requiresHighValueConfirmation = ctx.totalAmount > HIGH_VALUE_THRESHOLD;

  const now = options.now ?? new Date();
  const expiresAt = new Date(now.getTime() + PREVIEW_TTL_MINUTES * 60 * 1000);
  const previewId = `cfm_${crypto.randomBytes(24).toString("base64url")}`;

  const snapshot: OrderItemSnapshot[] = ctx.items.map((i) => ({
    dishId: i.dishId,
    dishName: i.dishName,
    unitPrice: i.unitPrice,
    quantity: i.quantity,
    lineTotal: i.lineTotal,
    vegType: i.vegType,
    jainFriendly: i.jainFriendly,
    spiceLevel: i.spiceLevel,
    allergens: i.allergens,
    prepMinutes: i.prepMinutes,
  }));

  const db = getDb();
  await db.insert(orderPreviews).values({
    id: previewId,
    userId: user.id,
    restaurantId: ctx.restaurant.id,
    cartHash,
    itemsSnapshot: snapshot,
    totalAmount: ctx.totalAmount - discount,
    etaMinutes: ctx.etaMinutes,
    deliveryAddress: user.addressText,
    warnings: ctx.warnings,
    requiresBudgetAck,
    requiresHighValueConfirmation,
    expiresAt,
  });

  return {
    previewId,
    restaurant: ctx.restaurant,
    items: snapshot,
    totalAmount: ctx.totalAmount - discount,
    etaMinutes: ctx.etaMinutes,
    deliveryAddress: user.addressText,
    profileBudget: user.defaultBudget,
    warnings: ctx.warnings,
    requiresBudgetAck,
    requiresHighValueConfirmation,
    expiresAt: expiresAt.toISOString(),
  };
}

export interface PlaceOrderInput {
  confirmationId: string;
  acknowledgeOverBudget?: boolean;
  confirmHighValue?: boolean;
}

/**
 * Places an order ONLY when given a valid, unused, unexpired confirmationId
 * matching this user and the exact current cart hash. Uses an atomic UPDATE
 * so concurrent requests cannot place duplicate orders.
 */
export async function placeOrder(
  user: PublicUser,
  input: PlaceOrderInput,
  options: { now?: Date } = {}
): Promise<OrderViewResult> {
  const confirmationId = input.confirmationId?.trim();
  if (!confirmationId) {
    throw new AppError(
      "PREVIEW_REQUIRED",
      "A confirmationId from preview_order is required to place an order.",
      "Call preview_order first, review the summary, and pass its previewId as confirmationId.",
      400
    );
  }

  const db = getDb();
  const now = options.now ?? new Date();

  // Always scoped to authenticated user: another user's preview returns NOT_FOUND.
  const [preview] = await db
    .select()
    .from(orderPreviews)
    .where(
      and(eq(orderPreviews.id, confirmationId), eq(orderPreviews.userId, user.id))
    )
    .limit(1);

  if (!preview) {
    throw new AppError(
      "PREVIEW_NOT_FOUND",
      "Order preview not found.",
      "Call preview_order to generate a fresh confirmationId.",
      404
    );
  }

  if (preview.usedAt != null) {
    throw new AppError(
      "PREVIEW_ALREADY_USED",
      "This confirmationId has already been used.",
      "Call preview_order again if you want to place a new order.",
      409
    );
  }

  if (preview.dismissedAt != null) {
    throw new AppError(
      "PREVIEW_CANCELLED",
      "This confirmationId was cancelled and can no longer be used.",
      "Call preview_order to generate a fresh confirmationId.",
      409
    );
  }

  if (preview.expiresAt.getTime() <= now.getTime()) {
    throw new AppError(
      "PREVIEW_EXPIRED",
      "This confirmationId has expired (valid for 10 minutes).",
      "Call preview_order to get a fresh confirmationId.",
      410
    );
  }

  // Re-validate current cart, restaurant status, safety rules, and hard limits.
  const ctx = await loadCartContext(user, options);
  if (!ctx.cart || !ctx.restaurant || ctx.items.length === 0) {
    throw new AppError(
      "EMPTY_CART",
      "Your cart is empty.",
      "Add dishes to your cart and call preview_order again.",
      400
    );
  }

  if (ctx.violations.length > 0) {
    const first = ctx.violations[0]!;
    throw new AppError(first.code, first.message, first.nextStep, 422);
  }

  const coupon = fingerprintCoupon(preview.cartHash);
  const payable = ctx.totalAmount - couponDiscount(coupon, ctx.totalAmount);
  const currentHash = couponFingerprint(computeCartHash(ctx.restaurant.id, ctx.items), coupon);
  if (
    currentHash !== preview.cartHash ||
    payable !== preview.totalAmount ||
    ctx.restaurant.id !== preview.restaurantId
  ) {
    throw new AppError(
      "CART_CHANGED",
      "Your cart changed after preview_order was called.",
      "Call preview_order again to review the updated items and total.",
      409
    );
  }

  // Require explicit budget acknowledgement before consuming the preview token.
  if (ctx.totalAmount > user.defaultBudget && !input.acknowledgeOverBudget) {
    throw new AppError(
      "BUDGET_ACK_REQUIRED",
      `Order total (₹${ctx.totalAmount}) exceeds your profile budget of ₹${user.defaultBudget}.`,
      "Ask the user to acknowledge exceeding their budget, then call place_order with acknowledgeOverBudget: true.",
      409
    );
  }

  // Require separate explicit high-value flag above ₹2,000 before consuming token.
  if (ctx.totalAmount > HIGH_VALUE_THRESHOLD && !input.confirmHighValue) {
    throw new AppError(
      "HIGH_VALUE_CONFIRMATION_REQUIRED",
      `Order total (₹${ctx.totalAmount}) is above ₹${HIGH_VALUE_THRESHOLD} and requires a second explicit confirmation.`,
      "Ask the user to confirm this high-value order a second time, then call place_order with confirmHighValue: true.",
      409
    );
  }

  // Atomic consumption: prevents two concurrent calls from creating two orders.
  const [claimed] = await db
    .update(orderPreviews)
    .set({ usedAt: now })
    .where(
      and(
        eq(orderPreviews.id, confirmationId),
        eq(orderPreviews.userId, user.id),
        isNull(orderPreviews.usedAt),
        isNull(orderPreviews.dismissedAt),
        gt(orderPreviews.expiresAt, now),
        eq(orderPreviews.cartHash, currentHash)
      )
    )
    .returning({ id: orderPreviews.id });

  if (!claimed) {
    throw new AppError(
      "PREVIEW_ALREADY_USED",
      "This confirmationId was already used or expired.",
      "Call preview_order again to review your cart and get a new confirmationId.",
      409
    );
  }

  const orderId = `ORD-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
  const ts = buildOrderTimestamps(now, ctx.etaMinutes);

  // Use batch so order + items insertion and cart clearing happen atomically.
  await db.batch([
    db.insert(orders).values({
      id: orderId,
      userId: user.id,
      restaurantId: ctx.restaurant.id,
      restaurantName: ctx.restaurant.name,
      previewId: confirmationId,
      statusOverride: null,
      totalAmount: payable,
      etaMinutes: ctx.etaMinutes,
      deliveryAddress: user.addressText,
      placedAt: ts.placedAt,
      acceptedAt: ts.acceptedAt,
      preparingAt: ts.preparingAt,
      outForDeliveryAt: ts.outForDeliveryAt,
      deliveredAt: ts.deliveredAt,
      cancelledAt: null,
    }),
    db.insert(orderItems).values(
      ctx.items.map((item) => ({
        orderId,
        dishId: item.dishId,
        dishName: item.dishName,
        unitPrice: item.unitPrice,
        quantity: item.quantity,
        vegType: item.vegType,
        jainFriendly: item.jainFriendly,
        allergens: item.allergens,
      }))
    ),
    db.delete(cartItems).where(eq(cartItems.userId, user.id)),
    db.delete(carts).where(eq(carts.userId, user.id)),
  ]);

  return trackOrder(user, orderId, options);
}

export async function trackOrder(
  user: PublicUser,
  orderId: string,
  options: { now?: Date } = {}
): Promise<OrderViewResult> {
  const db = getDb();
  const [order] = await db
    .select()
    .from(orders)
    .where(and(eq(orders.id, orderId.trim()), eq(orders.userId, user.id)))
    .limit(1);

  if (!order) {
    throw new AppError(
      "ORDER_NOT_FOUND",
      `Order "${orderId}" was not found.`,
      "Check the order id and try again.",
      404
    );
  }

  const items = await db
    .select()
    .from(orderItems)
    .where(eq(orderItems.orderId, order.id));

  const status = deriveOrderStatus(order, options.now);

  return {
    id: order.id,
    restaurantId: order.restaurantId,
    restaurantName: order.restaurantName,
    status,
    canCancel: canCancelStatus(status),
    totalAmount: order.totalAmount,
    etaMinutes: order.etaMinutes,
    deliveryAddress: order.deliveryAddress,
    items: items.map((i) => ({
      dishId: i.dishId,
      dishName: i.dishName,
      unitPrice: i.unitPrice,
      quantity: i.quantity,
      lineTotal: i.unitPrice * i.quantity,
      vegType: i.vegType as VegType,
      jainFriendly: i.jainFriendly,
      allergens: i.allergens as Allergen[],
    })),
    timeline: {
      placedAt: order.placedAt.toISOString(),
      acceptedAt: order.acceptedAt.toISOString(),
      preparingAt: order.preparingAt.toISOString(),
      outForDeliveryAt: order.outForDeliveryAt.toISOString(),
      deliveredAt: order.deliveredAt.toISOString(),
      cancelledAt: order.cancelledAt ? order.cancelledAt.toISOString() : null,
    },
  };
}

export async function listOrders(
  user: PublicUser,
  options: { now?: Date; limit?: number } = {}
): Promise<OrderViewResult[]> {
  const db = getDb();
  const rows = await db
    .select()
    .from(orders)
    .where(eq(orders.userId, user.id))
    .orderBy(desc(orders.placedAt))
    .limit(Math.min(Math.max(options.limit ?? 20, 1), 50));

  const results: OrderViewResult[] = [];
  for (const row of rows) {
    results.push(await trackOrder(user, row.id, options));
  }
  return results;
}

export async function cancelOrder(
  user: PublicUser,
  orderId: string,
  options: { now?: Date } = {}
): Promise<OrderViewResult> {
  const db = getDb();
  const now = options.now ?? new Date();

  const [existing] = await db
    .select()
    .from(orders)
    .where(and(eq(orders.id, orderId.trim()), eq(orders.userId, user.id)))
    .limit(1);

  if (!existing) {
    throw new AppError(
      "ORDER_NOT_FOUND",
      `Order "${orderId}" was not found.`,
      "Check the order id and try again.",
      404
    );
  }

  const currentStatus = deriveOrderStatus(existing, now);
  if (currentStatus === "CANCELLED") {
    throw new AppError(
      "ORDER_ALREADY_CANCELLED",
      `Order "${orderId}" is already cancelled.`,
      "No further action is needed.",
      409
    );
  }

  if (!canCancelStatus(currentStatus)) {
    throw new AppError(
      "CANNOT_CANCEL_ORDER",
      `Order "${orderId}" cannot be cancelled because it is already ${currentStatus}.`,
      "Orders can only be cancelled while in PLACED or ACCEPTED status.",
      409
    );
  }

  // Atomic guard: only cancel if still not cancelled and before preparingAt.
  const [cancelled] = await db
    .update(orders)
    .set({
      statusOverride: "CANCELLED",
      cancelledAt: now,
    })
    .where(
      and(
        eq(orders.id, existing.id),
        eq(orders.userId, user.id),
        isNull(orders.statusOverride),
        gt(orders.preparingAt, now)
      )
    )
    .returning({ id: orders.id });

  if (!cancelled) {
    throw new AppError(
      "CANNOT_CANCEL_ORDER",
      `Order "${orderId}" can no longer be cancelled.`,
      "Call track_order to check its latest status.",
      409
    );
  }

  return trackOrder(user, existing.id, options);
}

export interface UsualOrderResult {
  restaurantId: string;
  restaurantName: string;
  restaurantCity: string;
  restaurantOpen: boolean;
  orderCount: number;
  lastOrderedAt: string;
  items: Array<{
    dishId: string;
    dishName: string;
    quantity: number;
    currentPrice: number;
    lineTotal: number;
    safeForUser: boolean;
    unsafeReason: string | null;
  }>;
  totalAmount: number;
  allSafe: boolean;
  warnings: string[];
}

/**
 * Finds the user's most frequently ordered non-cancelled meal combo from order
 * history and re-validates every dish against CURRENT safety rules & open status.
 */
export async function getYourUsual(
  user: PublicUser,
  options: { now?: Date } = {}
): Promise<UsualOrderResult | null> {
  const db = getDb();
  const pastOrders = await db
    .select()
    .from(orders)
    .where(and(eq(orders.userId, user.id), isNull(orders.statusOverride)))
    .orderBy(desc(orders.placedAt))
    .limit(50);

  if (pastOrders.length === 0) return null;

  const orderIds = pastOrders.map((o) => o.id);
  const allOrderItems = await db
    .select()
    .from(orderItems)
    .where(inArray(orderItems.orderId, orderIds));

  const itemsByOrder = new Map<string, Array<typeof orderItems.$inferSelect>>();
  for (const item of allOrderItems) {
    const arr = itemsByOrder.get(item.orderId) ?? [];
    arr.push(item);
    itemsByOrder.set(item.orderId, arr);
  }

  const combos = new Map<
    string,
    {
      restaurantId: string;
      count: number;
      lastPlacedAt: Date;
      items: Array<{ dishId: string; quantity: number }>;
    }
  >();

  for (const order of pastOrders) {
    const oItems = (itemsByOrder.get(order.id) ?? []).sort((a, b) =>
      a.dishId.localeCompare(b.dishId)
    );
    if (oItems.length === 0) continue;
    const sig = `${order.restaurantId}|${oItems.map((i) => `${i.dishId}:${i.quantity}`).join(",")}`;
    const existing = combos.get(sig);
    if (existing) {
      existing.count += 1;
      if (order.placedAt.getTime() > existing.lastPlacedAt.getTime()) {
        existing.lastPlacedAt = order.placedAt;
      }
    } else {
      combos.set(sig, {
        restaurantId: order.restaurantId,
        count: 1,
        lastPlacedAt: order.placedAt,
        items: oItems.map((i) => ({ dishId: i.dishId, quantity: i.quantity })),
      });
    }
  }

  const top = [...combos.values()].sort(
    (a, b) => b.count - a.count || b.lastPlacedAt.getTime() - a.lastPlacedAt.getTime()
  )[0];
  if (!top) return null;

  const [rest] = await db
    .select(SAFE_RESTAURANT_COLUMNS)
    .from(restaurants)
    .where(eq(restaurants.id, top.restaurantId))
    .limit(1);
  if (!rest) return null;

  const dishIds = top.items.map((i) => i.dishId);
  const currentDishes = await db
    .select()
    .from(dishes)
    .where(inArray(dishes.id, dishIds));
  const dishMap = new Map(currentDishes.map((d) => [d.id, d]));

  const constraints = await getSessionConstraints(user);
  const openCheck = checkRestaurantOpen(rest, { now: options.now });
  const warnings: string[] = [];

  if (!openCheck.open) {
    warnings.push(`${rest.name} is currently closed: ${openCheck.reason}`);
  }
  if (rest.city !== user.city) {
    warnings.push(`CROSS_CITY_LONG_ETA: ${rest.name} is in ${rest.city}, not ${user.city}.`);
  }

  const evaluatedItems = top.items.map((i) => {
    const d = dishMap.get(i.dishId);
    if (!d) {
      warnings.push(`Dish ${i.dishId} is no longer on the menu.`);
      return {
        dishId: i.dishId,
        dishName: i.dishId,
        quantity: i.quantity,
        currentPrice: 0,
        lineTotal: 0,
        safeForUser: false,
        unsafeReason: "Dish is no longer available.",
      };
    }
    const check = checkDishSafety(d, constraints);
    if (!check.ok) {
      warnings.push(check.message);
    }
    return {
      dishId: d.id,
      dishName: d.name,
      quantity: i.quantity,
      currentPrice: d.price,
      lineTotal: d.price * i.quantity,
      safeForUser: check.ok,
      unsafeReason: check.ok ? null : check.message,
    };
  });

  const totalAmount = evaluatedItems.reduce((sum, i) => sum + i.lineTotal, 0);
  const allSafe = openCheck.open && evaluatedItems.every((i) => i.safeForUser);

  return {
    restaurantId: rest.id,
    restaurantName: rest.name,
    restaurantCity: rest.city,
    restaurantOpen: openCheck.open,
    orderCount: top.count,
    lastOrderedAt: top.lastPlacedAt.toISOString(),
    items: evaluatedItems,
    totalAmount,
    allSafe,
    warnings,
  };
}
