import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { DIETS } from "@/lib/constants";
import { AppError, errorResponse } from "@/lib/errors";
import {
  getSessionConstraints,
  tightenSessionConstraints,
} from "@/services/commerce";

const ConstraintsSchema = z.object({
  diet: z.enum(DIETS).optional(),
  excludeAllergens: z.array(z.string()).optional(),
  maxTotal: z.number().int().positive().optional(),
  maxEtaMinutes: z.number().int().positive().optional(),
  maxSpice: z.number().int().min(0).max(5).optional(),
});

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    const result = await getSessionConstraints(user);
    return NextResponse.json({ constraints: result });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new AppError(
        "INVALID_JSON",
        "Request body must be valid JSON.",
        "Send a valid JSON object of session constraints.",
        400
      );
    }
    const parsed = ConstraintsSchema.parse(body);
    const result = await tightenSessionConstraints(user, parsed);
    return NextResponse.json({ constraints: result });
  } catch (err) {
    return errorResponse(err);
  }
}
