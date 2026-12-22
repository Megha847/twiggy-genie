import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { errorResponse } from "@/lib/errors";
import { cancelOrder } from "@/services/commerce";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireUser(request);
    const { id } = await context.params;
    const order = await cancelOrder(user, id);
    return NextResponse.json(order);
  } catch (err) {
    return errorResponse(err);
  }
}
