import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { AppError, errorResponse } from "@/lib/errors";
import {
  addToCart,
  clearCart,
  removeFromCart,
  updateCartItemQuantity,
  viewCart,
} from "@/services/commerce";

const AddSchema = z.object({
  dishId: z.string().min(1),
  quantity: z.number().int().min(1).max(50).optional(),
});

const PatchSchema = z.object({
  dishId: z.string().min(1),
  quantity: z.number().int().min(0).max(50),
});

async function parseJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new AppError(
      "INVALID_JSON",
      "Request body must be valid JSON.",
      "Send a valid JSON payload.",
      400
    );
  }
}

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    const result = await viewCart(user);
    return NextResponse.json(result);
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const parsed = AddSchema.parse(await parseJson(request));
    const result = await addToCart(user, parsed);
    return NextResponse.json(result);
  } catch (err) {
    return errorResponse(err);
  }
}

export async function PATCH(request: Request) {
  try {
    const user = await requireUser(request);
    const parsed = PatchSchema.parse(await parseJson(request));
    const result = await updateCartItemQuantity(
      user,
      parsed.dishId,
      parsed.quantity
    );
    return NextResponse.json(result);
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(request: Request) {
  try {
    const user = await requireUser(request);
    const url = new URL(request.url);
    const dishId = url.searchParams.get("dishId");
    const result = dishId
      ? await removeFromCart(user, dishId)
      : await clearCart(user);
    return NextResponse.json(result);
  } catch (err) {
    return errorResponse(err);
  }
}
