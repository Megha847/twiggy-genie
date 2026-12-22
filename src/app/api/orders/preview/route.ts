import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { errorResponse } from "@/lib/errors";
import { previewOrder } from "@/services/commerce";

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const result = await previewOrder(user);
    return NextResponse.json(result);
  } catch (err) {
    return errorResponse(err);
  }
}
