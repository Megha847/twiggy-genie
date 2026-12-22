import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { AppError, errorResponse } from "@/lib/errors";
import { listOrders, placeOrder } from "@/services/commerce";

const PlaceOrderSchema = z.object({
  confirmationId: z.string().min(1),
  acknowledgeOverBudget: z.boolean().optional(),
  confirmHighValue: z.boolean().optional(),
});

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    const orders = await listOrders(user);
    return NextResponse.json({ orders });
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
        "Send JSON with confirmationId from preview_order.",
        400
      );
    }
    const parsed = PlaceOrderSchema.parse(body);
    const order = await placeOrder(user, parsed);
    return NextResponse.json(order, { status: 201 });
  } catch (err) {
    return errorResponse(err);
  }
}
