import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { DIETS } from "@/lib/constants";
import { errorResponse } from "@/lib/errors";
import { searchRestaurants } from "@/services/commerce";

const optionalInt = z.preprocess(
  (v) => (v === null || v === "" || v === undefined ? undefined : Number(v)),
  z.number().int().optional()
);

const optionalFloat = z.preprocess(
  (v) => (v === null || v === "" || v === undefined ? undefined : Number(v)),
  z.number().optional()
);

const SearchParamsSchema = z.object({
  cuisine: z.string().optional(),
  query: z.string().optional(),
  restaurantQuery: z.string().optional(),
  diet: z.enum(DIETS).optional(),
  excludeAllergens: z.array(z.string()).optional(),
  minSpice: optionalInt,
  maxSpice: optionalInt,
  maxPrice: optionalInt,
  minRating: optionalFloat,
  maxEtaMinutes: optionalInt,
  includeClosed: z.boolean().optional(),
  limit: optionalInt,
});

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    const url = new URL(request.url);
    const rawAllergens = url.searchParams.get("excludeAllergens");
    const parsed = SearchParamsSchema.parse({
      cuisine: url.searchParams.get("cuisine") ?? undefined,
      query: url.searchParams.get("query") ?? undefined,
      restaurantQuery: url.searchParams.get("restaurantQuery") ?? undefined,
      diet: url.searchParams.get("diet") ?? undefined,
      excludeAllergens: rawAllergens
        ? rawAllergens
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined,
      minSpice: url.searchParams.get("minSpice"),
      maxSpice: url.searchParams.get("maxSpice"),
      maxPrice: url.searchParams.get("maxPrice"),
      minRating: url.searchParams.get("minRating"),
      maxEtaMinutes: url.searchParams.get("maxEtaMinutes"),
      includeClosed: url.searchParams.get("includeClosed") === "true",
      limit: url.searchParams.get("limit"),
    });

    const result = await searchRestaurants(user, parsed);
    return NextResponse.json(result);
  } catch (err) {
    return errorResponse(err);
  }
}
