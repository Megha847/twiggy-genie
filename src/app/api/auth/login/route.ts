import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb, users } from "@/db";
import {
  createSession,
  SESSION_COOKIE_NAME,
  toPublicUser,
  verifyPassword,
} from "@/lib/auth";
import { AppError, errorResponse } from "@/lib/errors";
import { enforceAuthRateLimit } from "@/lib/rate-limit";

const LoginSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(1).max(128),
});

export async function POST(request: Request) {
  try {
    await enforceAuthRateLimit("login", request);

    let json: unknown;
    try {
      json = await request.json();
    } catch {
      throw new AppError(
        "INVALID_JSON",
        "Request body must be valid JSON.",
        "Send JSON with email and password.",
        400
      );
    }

    const parsed = LoginSchema.parse(json);
    const email = parsed.email.trim().toLowerCase();

    const db = getDb();
    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.email, email))
      .limit(1);

    if (!user || !user.passwordHash || user.isEval) {
      throw new AppError(
        "INVALID_CREDENTIALS",
        "Invalid email or password.",
        "Check your email and password and try again.",
        401
      );
    }

    const ok = await verifyPassword(parsed.password, user.passwordHash);
    if (!ok) {
      throw new AppError(
        "INVALID_CREDENTIALS",
        "Invalid email or password.",
        "Check your email and password and try again.",
        401
      );
    }

    const { token, expiresAt } = await createSession(user.id);
    const response = NextResponse.json({ user: toPublicUser(user) });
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
