import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb, users } from "@/db";
import { normalizeAllergens } from "@/lib/allergens";
import {
  createSession,
  getCityCenter,
  hashPassword,
  SESSION_COOKIE_NAME,
  toPublicUser,
} from "@/lib/auth";
import { CITIES, type City, DIETS, getDefaultBudget } from "@/lib/constants";
import { AppError, errorResponse } from "@/lib/errors";
import { enforceAuthRateLimit } from "@/lib/rate-limit";

const CITY_LOOKUP = new Map<string, City>(
  CITIES.map((city) => [city.toLowerCase(), city])
);

const SignupSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(8, "Password must be at least 8 characters.").max(128),
  name: z.string().trim().min(1).max(100),
  city: z.string().min(1),
  addressText: z.string().trim().min(3).max(300).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  diet: z.enum(DIETS).default("veg"),
  allergens: z.array(z.string()).default([]),
  defaultBudget: z.number().int().positive().max(1_000_000).optional(),
});

export async function POST(request: Request) {
  try {
    await enforceAuthRateLimit("signup", request);

    let json: unknown;
    try {
      json = await request.json();
    } catch {
      throw new AppError(
        "INVALID_JSON",
        "Request body must be valid JSON.",
        "Send a valid JSON signup payload.",
        400
      );
    }

    const parsed = SignupSchema.parse(json);
    const email = parsed.email.trim().toLowerCase();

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
    const db = getDb();

    const [existing] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);

    if (existing) {
      throw new AppError(
        "EMAIL_EXISTS",
        "An account with this email already exists.",
        "Log in instead or use a different email address.",
        409
      );
    }

    const coords =
      parsed.lat != null && parsed.lng != null
        ? { lat: parsed.lat, lng: parsed.lng }
        : await getCityCenter(city);

    const passwordHash = await hashPassword(parsed.password);
    const [created] = await db
      .insert(users)
      .values({
        email,
        passwordHash,
        name: parsed.name,
        isEval: false,
        city,
        addressText: parsed.addressText ?? `${city} City Centre`,
        lat: coords.lat,
        lng: coords.lng,
        diet: parsed.diet,
        allergens,
        defaultBudget: parsed.defaultBudget ?? getDefaultBudget(),
      })
      .returning();

    if (!created) {
      throw new AppError(
        "SIGNUP_FAILED",
        "Could not create account.",
        "Please retry in a moment.",
        500
      );
    }

    const { token, expiresAt } = await createSession(created.id);
    const response = NextResponse.json(
      { user: toPublicUser(created) },
      { status: 201 }
    );
    response.cookies.set({
      name: SESSION_COOKIE_NAME,
      value: token,
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      expires: expiresAt,
    });
    return response;
  } catch (err) {
    return errorResponse(err);
  }
}
