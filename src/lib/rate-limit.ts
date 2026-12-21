import { sql } from "drizzle-orm";
import { getDb, rateLimits } from "@/db";
import { AppError } from "./errors";

export function getClientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  return "local";
}

/**
 * Atomic Postgres fixed-window rate limiter so limits work across serverless instances.
 */
export async function checkRateLimit(
  key: string,
  limit: number,
  windowSeconds: number
): Promise<void> {
  const db = getDb();
  const windowInterval = sql`${windowSeconds} * interval '1 second'`;

  const [row] = await db
    .insert(rateLimits)
    .values({
      key,
      count: 1,
      windowStart: sql`now()`,
    })
    .onConflictDoUpdate({
      target: rateLimits.key,
      set: {
        count: sql`CASE WHEN ${rateLimits.windowStart} + ${windowInterval} <= now() THEN 1 ELSE ${rateLimits.count} + 1 END`,
        windowStart: sql`CASE WHEN ${rateLimits.windowStart} + ${windowInterval} <= now() THEN now() ELSE ${rateLimits.windowStart} END`,
      },
    })
    .returning({ count: rateLimits.count });

  if ((row?.count ?? 0) > limit) {
    throw new AppError(
      "RATE_LIMITED",
      "Too many requests. Please slow down.",
      `Wait ${windowSeconds} seconds and try again.`,
      429
    );
  }
}

export async function enforceAuthRateLimit(
  scope: "login" | "signup" | "eval",
  request: Request
): Promise<void> {
  const ip = getClientIp(request);

  if (scope === "eval") {
    const rawLimit = Number(process.env.EVAL_RATE_LIMIT_PER_MIN);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 120;
    await checkRateLimit(`eval:${ip}`, limit, 60);
    return;
  }

  const rawLimit = Number(process.env.AUTH_RATE_LIMIT_PER_15M);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 30;
  await checkRateLimit(`${scope}:${ip}`, limit, 15 * 60);
}
