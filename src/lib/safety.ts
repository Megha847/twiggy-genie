import crypto from "node:crypto";
import type { Allergen, Diet, VegType } from "./constants";
import { AppError } from "./errors";

export const HIGH_VALUE_THRESHOLD = 2000;
export const PREVIEW_TTL_MINUTES = 10;

// Higher number = stricter diet. Session constraints and searches can only increase strictness.
export const DIET_STRICTNESS: Record<Diet, number> = {
  nonveg: 0,
  eggetarian: 1,
  veg: 2,
  jain: 3,
};

export interface DishSafetyInput {
  id: string;
  name: string;
  vegType: string;
  jainFriendly: boolean;
  allergens: string[];
}

export interface EffectiveConstraints {
  diet: Diet;
  excludedAllergens: Allergen[];
  maxTotal: number | null;
  maxEtaMinutes: number | null;
  maxSpice: number | null;
}

export function strictestDiet(...diets: Array<Diet | null | undefined>): Diet {
  let result: Diet = "nonveg";
  for (const diet of diets) {
    if (diet && DIET_STRICTNESS[diet] > DIET_STRICTNESS[result]) {
      result = diet;
    }
  }
  return result;
}

export function isDishAllowedForDiet(
  dish: Pick<DishSafetyInput, "vegType" | "jainFriendly">,
  diet: Diet
): boolean {
  const vegType = dish.vegType as VegType;
  switch (diet) {
    case "nonveg":
      return true;
    case "eggetarian":
      return vegType === "veg" || vegType === "egg";
    case "veg":
      return vegType === "veg";
    case "jain":
      return vegType === "veg" && dish.jainFriendly === true;
  }
}

export function findMatchingAllergens(
  dishAllergens: string[],
  excludedAllergens: Allergen[]
): Allergen[] {
  const excludedSet = new Set<string>(excludedAllergens);
  return dishAllergens.filter((a): a is Allergen => excludedSet.has(a));
}

export function checkDishSafety(
  dish: DishSafetyInput,
  constraints: Pick<EffectiveConstraints, "diet" | "excludedAllergens">
): { ok: true } | { ok: false; code: string; message: string; nextStep: string } {
  if (!isDishAllowedForDiet(dish, constraints.diet)) {
    const reason =
      constraints.diet === "jain"
        ? `is not Jain-friendly (vegType: ${dish.vegType}, jainFriendly: ${dish.jainFriendly})`
        : `is "${dish.vegType}" which violates your "${constraints.diet}" diet`;

    return {
      ok: false,
      code: "DIET_VIOLATION",
      message: `"${dish.name}" (${dish.id}) ${reason}.`,
      nextStep:
        constraints.diet === "jain"
          ? "Search for a Jain-friendly vegetarian dish instead."
          : `Search for a dish that matches your "${constraints.diet}" diet.`,
    };
  }

  const hits = findMatchingAllergens(dish.allergens, constraints.excludedAllergens);
  if (hits.length > 0) {
    return {
      ok: false,
      code: "ALLERGEN_VIOLATION",
      message: `"${dish.name}" (${dish.id}) contains restricted allergen(s): ${hits.join(", ")}.`,
      nextStep: `Search for alternatives without ${hits.join(", ")}.`,
    };
  }

  return { ok: true };
}

export function assertDishSafe(
  dish: DishSafetyInput,
  constraints: Pick<EffectiveConstraints, "diet" | "excludedAllergens">
): void {
  const result = checkDishSafety(dish, constraints);
  if (!result.ok) {
    throw new AppError(result.code, result.message, result.nextStep, 422);
  }
}

export function buildEffectiveConstraints(
  profile: { diet: Diet; allergens: Allergen[] },
  session: {
    sessionDiet?: string | null;
    excludedAllergens?: string[] | null;
    maxTotal?: number | null;
    maxEtaMinutes?: number | null;
    maxSpice?: number | null;
  } | null
): EffectiveConstraints {
  const sessionDiet = (session?.sessionDiet as Diet | null | undefined) ?? null;
  const allergenSet = new Set<Allergen>(profile.allergens);
  for (const a of session?.excludedAllergens ?? []) {
    allergenSet.add(a as Allergen);
  }

  return {
    diet: strictestDiet(profile.diet, sessionDiet),
    excludedAllergens: Array.from(allergenSet).sort(),
    maxTotal: session?.maxTotal ?? null,
    maxEtaMinutes: session?.maxEtaMinutes ?? null,
    maxSpice: session?.maxSpice ?? null,
  };
}

export function computeCartHash(
  restaurantId: string,
  items: Array<{ dishId: string; quantity: number; unitPrice: number }>
): string {
  const sorted = [...items]
    .map((item) => ({
      dishId: item.dishId,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
    }))
    .sort((a, b) => a.dishId.localeCompare(b.dishId));

  const payload = JSON.stringify({ restaurantId, items: sorted });
  return crypto.createHash("sha256").update(payload, "utf8").digest("hex");
}
