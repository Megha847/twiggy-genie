import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb, users } from "@/db";
import { normalizeAllergens } from "@/lib/allergens";
import { getCityCenter, requireUser, toPublicUser } from "@/lib/auth";
import { CITIES, type City, DIETS } from "@/lib/constants";
import { AppError, errorResponse } from "@/lib/errors";

const CITY_LOOKUP = new Map<string, City>(
  CITIES.map((c) => [c.toLowerCase(), c])
);

const UpdateProfileSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  city: z.string().min(1).optional(),
  addressText: z.string().trim().min(3).max(300).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  diet: z.enum(DIETS).optional(),
  allergens: z.array(z.string()).optional(),
  defaultBudget: z.number().int().positive().max(1_000_000).optional(),
});

export async function PATCH(request: Request) {
  try {
    const user = await requireUser(request);
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new AppError(
        "INVALID_JSON",
        "Request body must be valid JSON.",
        "Send a valid profile update JSON object.",
        400
      );
    }

    const parsed = UpdateProfileSchema.parse(body);

    let city = user.city;
    if (parsed.city !== undefined) {
      const matched = CITY_LOOKUP.get(parsed.city.trim().toLowerCase());
      if (!matched) {
        throw new AppError(
          "INVALID_CITY",
          `Unknown city: "${parsed.city}".`,
          `Choose one of: ${CITIES.join(", ")}.`,
          400
        );
      }
      city = matched;
    }

    let lat = user.lat;
    let lng = user.lng;
    if (parsed.lat != null && parsed.lng != null) {
      lat = parsed.lat;
      lng = parsed.lng;
    } else if (city !== user.city) {
      const center = await getCityCenter(city);
      lat = center.lat;
      lng = center.lng;
    }

    const allergens =
      parsed.allergens !== undefined
        ? normalizeAllergens(parsed.allergens)
        : user.allergens;

    const db = getDb();
    const [updated] = await db
      .update(users)
      .set({
        name: parsed.name ?? user.name,
        city,
        addressText: parsed.addressText ?? user.addressText,
        lat,
        lng,
        diet: parsed.diet ?? user.diet,
        allergens,
        defaultBudget: parsed.defaultBudget ?? user.defaultBudget,
      })
      .where(eq(users.id, user.id))
      .returning();

    if (!updated) {
      throw new AppError("USER_NOT_FOUND", "User not found.", "Log in again.", 404);
    }

    return NextResponse.json({ user: toPublicUser(updated) });
  } catch (err) {
    return errorResponse(err);
  }
}
