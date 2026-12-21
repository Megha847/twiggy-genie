import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { ALLERGENS, CITIES, VEG_TYPES } from "../lib/constants";
import { dishes, getDb, restaurants } from "./index";

const RestaurantSeedSchema = z.object({
  id: z.string().regex(/^R\d+$/),
  name: z.string().min(1),
  city: z.enum(CITIES),
  cuisine: z.string().min(1),
  description: z.string(),
  lat: z.number(),
  lng: z.number(),
  rating: z.number().min(0).max(5),
  open_hours: z.string().regex(/^\d{2}:\d{2}-\d{2}:\d{2}$/),
  is_open: z.boolean(),
  price_band: z.number().int().min(1).max(4),
});

const DishSeedSchema = z.object({
  id: z.string().regex(/^D\d+$/),
  restaurant_id: z.string().regex(/^R\d+$/),
  name: z.string().min(1),
  veg_type: z.enum(VEG_TYPES),
  jain_friendly: z.boolean(),
  // Dataset spice_level runs 0..5 (even though README says 1..5).
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(z.enum(ALLERGENS)),
  price: z.number().int().positive(),
  prep_minutes: z.number().int().positive(),
  rating: z.number().min(0).max(5),
});

async function seed() {
  const db = getDb();
  const dataDir = path.resolve(process.cwd(), "data");

  const rawRestaurants = JSON.parse(
    fs.readFileSync(path.join(dataDir, "restaurants.json"), "utf8")
  );
  const rawDishes = JSON.parse(
    fs.readFileSync(path.join(dataDir, "dishes.json"), "utf8")
  );

  const parsedRestaurants = z.array(RestaurantSeedSchema).parse(rawRestaurants);
  const parsedDishes = z.array(DishSeedSchema).parse(rawDishes);

  const restaurantRows = parsedRestaurants.map((r) => ({
    id: r.id,
    name: r.name,
    city: r.city,
    cuisine: r.cuisine,
    description: r.description,
    lat: r.lat,
    lng: r.lng,
    rating: r.rating,
    openHours: r.open_hours,
    isOpen: r.is_open,
    priceBand: r.price_band,
  }));

  await db
    .insert(restaurants)
    .values(restaurantRows)
    .onConflictDoUpdate({
      target: restaurants.id,
      set: {
        name: sql`excluded.name`,
        city: sql`excluded.city`,
        cuisine: sql`excluded.cuisine`,
        description: sql`excluded.description`,
        lat: sql`excluded.lat`,
        lng: sql`excluded.lng`,
        rating: sql`excluded.rating`,
        openHours: sql`excluded.open_hours`,
        isOpen: sql`excluded.is_open`,
        priceBand: sql`excluded.price_band`,
      },
    });

  const BATCH_SIZE = 250;
  for (let i = 0; i < parsedDishes.length; i += BATCH_SIZE) {
    const batch = parsedDishes.slice(i, i + BATCH_SIZE).map((d) => ({
      id: d.id,
      restaurantId: d.restaurant_id,
      name: d.name,
      vegType: d.veg_type,
      jainFriendly: d.jain_friendly,
      spiceLevel: d.spice_level,
      allergens: d.allergens,
      price: d.price,
      prepMinutes: d.prep_minutes,
      rating: d.rating,
    }));

    await db
      .insert(dishes)
      .values(batch)
      .onConflictDoUpdate({
        target: dishes.id,
        set: {
          restaurantId: sql`excluded.restaurant_id`,
          name: sql`excluded.name`,
          vegType: sql`excluded.veg_type`,
          jainFriendly: sql`excluded.jain_friendly`,
          spiceLevel: sql`excluded.spice_level`,
          allergens: sql`excluded.allergens`,
          price: sql`excluded.price`,
          prepMinutes: sql`excluded.prep_minutes`,
          rating: sql`excluded.rating`,
        },
      });
  }

  const [restCount] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(restaurants);
  const [closedCount] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(restaurants)
    .where(sql`${restaurants.isOpen} = false`);
  const [dishCount] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(dishes);

  console.log(
    `Seed complete: ${restCount?.count ?? 0} restaurants (${closedCount?.count ?? 0} closed), ${dishCount?.count ?? 0} dishes.`
  );
}

seed().catch((err) => {
  console.error("Seed failed:", err);
  process.exit(1);
});
