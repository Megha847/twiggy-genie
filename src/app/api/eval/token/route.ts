import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb, users } from "@/db";
import { normalizeAllergens } from "@/lib/allergens";
import {
  createApiToken,
  getCityCenter,
} from "@/lib/auth";
import {
  CITIES,
  type City,
  DIETS,
  getDefaultBudget,
  getEvalTokenTtlHours,
} from "@/lib/constants";
import { AppError, errorResponse } from "@/lib/errors";
import { enforceAuthRateLimit } from "@/lib/rate-limit";

const CITY_LOOKUP = new Map<string, City>(
  CITIES.map((city) => [city.toLowerCase(), city])
);

const EvalTokenBodySchema = z.object({
  diet: z.enum(DIETS),
  allergens: z.array(z.string()).default([]),
  city: z.string().min(1),
  budget: z.number().int().positive().max(1_000_000).optional(),
});

export async function POST(request: Request) {
  try {
    await enforceAuthRateLimit("eval", request);

    let json: unknown;
    try {
      json = await request.json();
    } catch {
      throw new AppError(
        "INVALID_JSON",
        "Request body must be valid JSON.",
        'Send JSON like {"diet":"veg","allergens":[],"city":"Bengaluru","budget":500}.',
        400
      );
    }

    const parsed = EvalTokenBodySchema.parse(json);

    const city = CITY_LOOKUP.get(parsed.city.trim().toLowerCase());
    if (!city) {
      throw new AppError(
        "INVALID_CITY",
        `Unknown city: "${parsed.city}".`,
        `Choose one of: ${CITIES.join(", ")}.`,
        400
      );
    }

    const allergens = normalizeAllergens(parsed.allergens);
    const budget = parsed.budget ?? getDefaultBudget();
    const center = await getCityCenter(city);

    const db = getDb();
    const [user] = await db
      .insert(users)
      .values({
        name: `Eval User (${city})`,
        isEval: true,
        city,
        addressText: `${city} City Centre`,
        lat: center.lat,
        lng: center.lng,
        diet: parsed.diet,
        allergens,
        defaultBudget: budget,
      })
      .returning({ id: users.id });

    if (!user) {
      throw new AppError(
        "USER_CREATE_FAILED",
        "Could not create eval user.",
        "Retry the request.",
        500
      );
    }

    const { token } = await createApiToken(
      user.id,
      "eval",
      getEvalTokenTtlHours()
    );

    return NextResponse.json({ token }, { status: 201 });
  } catch (err) {
    return errorResponse(err);
  }
}
