import { NextResponse } from "next/server";
import { z } from "zod";
import { createApiToken, requireUser } from "@/lib/auth";
import { AppError, errorResponse } from "@/lib/errors";

const CreateTokenSchema = z.object({
  label: z.string().trim().min(1).max(60).default("mcp"),
  ttlHours: z.number().int().min(1).max(24 * 30).default(24 * 7),
});

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    let body: unknown = {};
    const text = await request.text();
    if (text.trim().length > 0) {
      try {
        body = JSON.parse(text);
      } catch {
        throw new AppError(
          "INVALID_JSON",
          "Request body must be valid JSON.",
          'Send JSON like {"label":"mcp","ttlHours":168}.',
          400
        );
      }
    }
    const parsed = CreateTokenSchema.parse(body);
    const { token, expiresAt } = await createApiToken(
      user.id,
      parsed.label,
      parsed.ttlHours
    );
    return NextResponse.json({ token, expiresAt }, { status: 201 });
  } catch (err) {
    return errorResponse(err);
  }
}
