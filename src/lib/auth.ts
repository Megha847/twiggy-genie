import crypto from "node:crypto";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { apiTokens, getDb, restaurants, sessions, users } from "@/db";
import {
  type Allergen,
  type City,
  type Diet,
  getSessionTtlDays,
} from "./constants";
import { AppError } from "./errors";

const SCRYPT_KEYLEN = 64;
const SCRYPT_OPTIONS: crypto.ScryptOptions = { N: 16384, r: 8, p: 1 };

function scryptAsync(
  password: string,
  salt: string,
  keylen: number,
  options: crypto.ScryptOptions
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, options, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

export const SESSION_COOKIE_NAME = "twiggy_session";

export interface PublicUser {
  id: string;
  email: string | null;
  name: string;
  isEval: boolean;
  city: City;
  addressText: string;
  lat: number;
  lng: number;
  diet: Diet;
  allergens: Allergen[];
  defaultBudget: number;
  createdAt: Date;
}

export function toPublicUser(row: typeof users.$inferSelect): PublicUser {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    isEval: row.isEval,
    city: row.city as City,
    addressText: row.addressText,
    lat: row.lat,
    lng: row.lng,
    diet: row.diet as Diet,
    allergens: row.allergens as Allergen[],
    defaultBudget: row.defaultBudget,
    createdAt: row.createdAt,
  };
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = await scryptAsync(
    password,
    salt,
    SCRYPT_KEYLEN,
    SCRYPT_OPTIONS
  );
  return `scrypt$${salt}$${derived.toString("hex")}`;
}

export async function verifyPassword(
  password: string,
  storedHash: string
): Promise<boolean> {
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") {
    return false;
  }
  const [, salt, keyHex] = parts;
  if (!salt || !keyHex) {
    return false;
  }
  const expected = Buffer.from(keyHex, "hex");
  const derived = await scryptAsync(
    password,
    salt,
    expected.length,
    SCRYPT_OPTIONS
  );
  if (expected.length !== derived.length) {
    return false;
  }
  return crypto.timingSafeEqual(expected, derived);
}

export function generateToken(prefix = ""): string {
  const raw = crypto.randomBytes(32).toString("base64url");
  return prefix ? `${prefix}_${raw}` : raw;
}

/**
 * Only the SHA-256 hash of a session or bearer token is ever stored in Postgres.
 */
export function hashToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken, "utf8").digest("hex");
}

export async function getCityCenter(
  city: City
): Promise<{ lat: number; lng: number }> {
  const db = getDb();
  const [center] = await db
    .select({
      lat: sql<number | null>`avg(${restaurants.lat})`,
      lng: sql<number | null>`avg(${restaurants.lng})`,
    })
    .from(restaurants)
    .where(eq(restaurants.city, city));

  if (center?.lat == null || center.lng == null) {
    throw new AppError(
      "CITY_NOT_SEEDED",
      `No restaurant coordinates found for city "${city}".`,
      "Seed the database before creating users in this city.",
      500
    );
  }

  return {
    lat: Number(center.lat.toFixed(5)),
    lng: Number(center.lng.toFixed(5)),
  };
}

export async function createSession(
  userId: string
): Promise<{ token: string; expiresAt: Date }> {
  const db = getDb();
  const token = generateToken("tws");
  const tokenHash = hashToken(token);
  const expiresAt = new Date(
    Date.now() + getSessionTtlDays() * 24 * 60 * 60 * 1000
  );

  await db.insert(sessions).values({
    userId,
    tokenHash,
    expiresAt,
  });

  return { token, expiresAt };
}

export async function deleteSessionByToken(rawToken: string): Promise<void> {
  const db = getDb();
  await db.delete(sessions).where(eq(sessions.tokenHash, hashToken(rawToken)));
}

export async function createApiToken(
  userId: string,
  label: string,
  ttlHours: number
): Promise<{ token: string; expiresAt: Date }> {
  const db = getDb();
  const token = generateToken("twk");
  const tokenHash = hashToken(token);
  const expiresAt = new Date(Date.now() + ttlHours * 60 * 60 * 1000);

  await db.insert(apiTokens).values({
    userId,
    tokenHash,
    label,
    expiresAt,
  });

  return { token, expiresAt };
}

export async function revokeApiTokenByRawToken(rawToken: string): Promise<void> {
  const db = getDb();
  await db
    .update(apiTokens)
    .set({ revokedAt: new Date() })
    .where(eq(apiTokens.tokenHash, hashToken(rawToken)));
}

export function extractBearerToken(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  const token = match?.[1]?.trim();
  return token && token.length > 0 ? token : null;
}

export function extractCookieToken(request: Request): string | null {
  const cookieHeader = request.headers.get("cookie");
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx === -1) continue;
    const name = part.slice(0, eqIdx).trim();
    if (name === SESSION_COOKIE_NAME) {
      const value = decodeURIComponent(part.slice(eqIdx + 1).trim());
      return value.length > 0 ? value : null;
    }
  }
  return null;
}

export async function getUserByBearerToken(
  rawToken: string
): Promise<PublicUser | null> {
  const db = getDb();
  const tokenHash = hashToken(rawToken);
  const now = new Date();

  const [row] = await db
    .select({ user: users })
    .from(apiTokens)
    .innerJoin(users, eq(apiTokens.userId, users.id))
    .where(
      and(
        eq(apiTokens.tokenHash, tokenHash),
        isNull(apiTokens.revokedAt),
        gt(apiTokens.expiresAt, now)
      )
    )
    .limit(1);

  return row ? toPublicUser(row.user) : null;
}

export async function getUserBySessionToken(
  rawToken: string
): Promise<PublicUser | null> {
  const db = getDb();
  const tokenHash = hashToken(rawToken);
  const now = new Date();

  const [row] = await db
    .select({ user: users })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, now)))
    .limit(1);

  return row ? toPublicUser(row.user) : null;
}

export async function getAuthenticatedUser(
  request: Request
): Promise<PublicUser | null> {
  const bearer = extractBearerToken(request);
  if (bearer) {
    return getUserByBearerToken(bearer);
  }

  const cookieToken = extractCookieToken(request);
  if (cookieToken) {
    return getUserBySessionToken(cookieToken);
  }

  return null;
}

export async function requireUser(request: Request): Promise<PublicUser> {
  const user = await getAuthenticatedUser(request);
  if (!user) {
    throw new AppError(
      "UNAUTHORIZED",
      "Authentication required.",
      "Log in or pass a valid Authorization: Bearer <token> header.",
      401
    );
  }
  return user;
}
