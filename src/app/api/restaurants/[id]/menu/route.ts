import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { errorResponse } from "@/lib/errors";
import { getMenu } from "@/services/commerce";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireUser(request);
    const { id } = await context.params;
    const result = await getMenu(user, id);
    return NextResponse.json(result);
  } catch (err) {
    return errorResponse(err);
  }
}
