import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { GET as meRoute } from "@/app/api/auth/me/route";
import { POST as loginRoute } from "@/app/api/auth/login/route";
import { POST as logoutRoute } from "@/app/api/auth/logout/route";
import { POST as signupRoute } from "@/app/api/auth/signup/route";
import { POST as createTokenRoute } from "@/app/api/auth/tokens/route";
import { POST as evalTokenRoute } from "@/app/api/eval/token/route";
import { apiTokens, dishes, getDb, rateLimits, restaurants, sessions, users } from "@/db";
import { hashToken, SESSION_COOKIE_NAME } from "@/lib/auth";
import { checkRateLimit } from "@/lib/rate-limit";
import { AppError } from "@/lib/errors";

const hasDb = Boolean(process.env.DATABASE_URL);
const createdUserIds: string[] = [];
const rateLimitKeys: string[] = [];

function jsonRequest(url: string, body: unknown, headers: Record<string, string> = {}) {
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function getSessionCookie(response: Response): string {
  const setCookie = response.headers.get("set-cookie") ?? "";
  expect(setCookie).toContain(`${SESSION_COOKIE_NAME}=`);
  expect(setCookie.toLowerCase()).toContain("httponly");
  const match = new RegExp(`${SESSION_COOKIE_NAME}=([^;]+)`).exec(setCookie);
  expect(match?.[1]).toBeTruthy();
  return `${SESSION_COOKIE_NAME}=${match![1]}`;
}

afterAll(async () => {
  const db = getDb();
  if (createdUserIds.length > 0) {
    await db.delete(users).where(inArray(users.id, createdUserIds));
  }
  if (rateLimitKeys.length > 0) {
    await db.delete(rateLimits).where(inArray(rateLimits.key, rateLimitKeys));
  }
});

describe.skipIf(!hasDb)("seeded dataset integrity", () => {
  it("has 120 restaurants (9 closed) and 3,000 dishes with original ids", async () => {
    const db = getDb();
    const [rCount] = await db.select({ n: sql<number>`count(*)::int` }).from(restaurants);
    const [closedCount] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(restaurants)
      .where(eq(restaurants.isOpen, false));
    const [dCount] = await db.select({ n: sql<number>`count(*)::int` }).from(dishes);
    const [spiceMinMax] = await db
      .select({
        min: sql<number>`min(${dishes.spiceLevel})::int`,
        max: sql<number>`max(${dishes.spiceLevel})::int`,
      })
      .from(dishes);

    expect(rCount?.n).toBe(120);
    expect(closedCount?.n).toBe(9);
    expect(dCount?.n).toBe(3000);
    expect(spiceMinMax).toEqual({ min: 0, max: 5 });

    const [r001] = await db.select().from(restaurants).where(eq(restaurants.id, "R001"));
    const [d0001] = await db.select().from(dishes).where(eq(dishes.id, "D0001"));
    expect(r001?.city).toBe("Bengaluru");
    expect(d0001?.restaurantId).toBe("R001");
  });
});

describe.skipIf(!hasDb)("POST /api/eval/token", () => {
  it("creates a fresh eval user with normalized allergens, default budget, city center, and stores only token hash", async () => {
    const req = jsonRequest("http://localhost:3000/api/eval/token", {
      diet: "veg",
      allergens: ["milk", "peanuts", "nuts"],
      city: "Bengaluru",
    });

    const res = await evalTokenRoute(req);
    expect(res.status).toBe(201);
    const data = (await res.json()) as { token: string };
    expect(typeof data.token).toBe("string");
    expect(data.token.length).toBeGreaterThan(20);

    // Raw token must NOT be stored; only SHA-256 hash is stored
    const db = getDb();
    const [tokenRow] = await db
      .select()
      .from(apiTokens)
      .where(eq(apiTokens.tokenHash, hashToken(data.token)));
    expect(tokenRow).toBeDefined();
    expect(tokenRow!.tokenHash).not.toBe(data.token);
    createdUserIds.push(tokenRow!.userId);

    // Bearer token authenticates GET /api/auth/me
    const meRes = await meRoute(
      new Request("http://localhost:3000/api/auth/me", {
        headers: { authorization: `Bearer ${data.token}` },
      })
    );
    expect(meRes.status).toBe(200);
    const meBody = (await meRes.json()) as {
      user: {
        isEval: boolean;
        city: string;
        diet: string;
        allergens: string[];
        defaultBudget: number;
        lat: number;
        lng: number;
      };
    };
    expect(meBody.user.isEval).toBe(true);
    expect(meBody.user.city).toBe("Bengaluru");
    expect(meBody.user.diet).toBe("veg");
    expect(meBody.user.allergens.sort()).toEqual(["dairy", "peanut", "tree_nut"]);
    expect(meBody.user.defaultBudget).toBe(500);

    // Verify coordinates match mean center of Bengaluru restaurants
    const [center] = await db
      .select({
        lat: sql<number>`avg(${restaurants.lat})`,
        lng: sql<number>`avg(${restaurants.lng})`,
      })
      .from(restaurants)
      .where(eq(restaurants.city, "Bengaluru"));
    expect(meBody.user.lat).toBeCloseTo(center!.lat, 4);
    expect(meBody.user.lng).toBeCloseTo(center!.lng, 4);
  });

  it("rejects unknown allergens and unknown cities with structured errors", async () => {
    const badAllergen = await evalTokenRoute(
      jsonRequest("http://localhost:3000/api/eval/token", {
        diet: "veg",
        allergens: ["mystery_spice"],
        city: "Mumbai",
        budget: 400,
      })
    );
    expect(badAllergen.status).toBe(400);
    const allergenBody = (await badAllergen.json()) as {
      error: { code: string; message: string; nextStep: string };
    };
    expect(allergenBody.error.code).toBe("INVALID_ALLERGEN");
    expect(allergenBody.error.nextStep).toBeTruthy();

    const badCity = await evalTokenRoute(
      jsonRequest("http://localhost:3000/api/eval/token", {
        diet: "veg",
        allergens: [],
        city: "Gotham",
      })
    );
    expect(badCity.status).toBe(400);
    const cityBody = (await badCity.json()) as { error: { code: string } };
    expect(cityBody.error.code).toBe("INVALID_CITY");
  });
});

describe.skipIf(!hasDb)("signup / login / me / tokens / logout flow", () => {
  it("supports full cookie auth lifecycle and hashed session storage", async () => {
    const email = `phase1-${Date.now()}@example.com`;
    const signupRes = await signupRoute(
      jsonRequest("http://localhost:3000/api/auth/signup", {
        email,
        password: "StrongPassword123!",
        name: "Test User",
        city: "Pune",
        addressText: "Baner Road, Pune",
        diet: "jain",
        allergens: ["prawns"],
        defaultBudget: 650,
      })
    );
    expect(signupRes.status).toBe(201);
    const signupBody = (await signupRes.json()) as {
      user: { id: string; passwordHash?: string; allergens: string[]; defaultBudget: number };
    };
    createdUserIds.push(signupBody.user.id);
    expect(signupBody.user.passwordHash).toBeUndefined();
    expect(signupBody.user.allergens).toEqual(["shellfish"]);
    expect(signupBody.user.defaultBudget).toBe(650);

    const cookie = getSessionCookie(signupRes);
    const rawCookieVal = cookie.split("=")[1]!;

    // DB stores only SHA-256 hash of session token
    const db = getDb();
    const [sessionRow] = await db
      .select()
      .from(sessions)
      .where(eq(sessions.tokenHash, hashToken(rawCookieVal)));
    expect(sessionRow).toBeDefined();

    // /api/auth/me works with httpOnly cookie
    const meRes = await meRoute(
      new Request("http://localhost:3000/api/auth/me", { headers: { cookie } })
    );
    expect(meRes.status).toBe(200);

    // Minting a bearer token works for logged-in user
    const tokRes = await createTokenRoute(
      jsonRequest("http://localhost:3000/api/auth/tokens", { label: "inspector" }, { cookie })
    );
    expect(tokRes.status).toBe(201);
    const { token: bearer } = (await tokRes.json()) as { token: string };
    expect(bearer.startsWith("twk_")).toBe(true);

    // Logout invalidates the session in DB
    const logoutRes = await logoutRoute(
      new Request("http://localhost:3000/api/auth/logout", {
        method: "POST",
        headers: { cookie },
      })
    );
    expect(logoutRes.status).toBe(200);

    const meAfterLogout = await meRoute(
      new Request("http://localhost:3000/api/auth/me", { headers: { cookie } })
    );
    expect(meAfterLogout.status).toBe(401);

    // Wrong password rejected
    const badLogin = await loginRoute(
      jsonRequest("http://localhost:3000/api/auth/login", {
        email,
        password: "wrong-password",
      })
    );
    expect(badLogin.status).toBe(401);

    // Correct password succeeds
    const goodLogin = await loginRoute(
      jsonRequest("http://localhost:3000/api/auth/login", {
        email,
        password: "StrongPassword123!",
      })
    );
    expect(goodLogin.status).toBe(200);
    getSessionCookie(goodLogin);
  });
});

describe.skipIf(!hasDb)("rate limiter", () => {
  it("allows requests within limit and rejects excess with 429 AppError", async () => {
    const key = `test:${Date.now()}`;
    rateLimitKeys.push(key);
    await checkRateLimit(key, 2, 60);
    await checkRateLimit(key, 2, 60);
    await expect(checkRateLimit(key, 2, 60)).rejects.toMatchObject({
      code: "RATE_LIMITED",
      status: 429,
    });
    try {
      await checkRateLimit(key, 2, 60);
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
    }
  });
});
