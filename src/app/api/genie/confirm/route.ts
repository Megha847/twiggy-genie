import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { AppError, errorResponse } from "@/lib/errors";
import {
  dismissPreview,
  executeUserConfirmation,
  getLatestActivePreview,
} from "@/lib/genie-confirm";
import { connectGenieMcp, resolveMcpBaseUrl } from "@/lib/genie-mcp";
import { listOrders, viewCart } from "@/services/commerce";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

const ConfirmActionSchema = z.object({
  action: z.enum(["confirm", "cancel"]),
  previewId: z.string().min(1).optional(),
});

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
        'Send {"action":"confirm"|"cancel","previewId":"..."}.',
        400
      );
    }

    const parsed = ConfirmActionSchema.parse(body);

    if (parsed.action === "cancel") {
      await dismissPreview(user, parsed.previewId);
      const [cart, orders] = await Promise.all([
        viewCart(user),
        listOrders(user, { limit: 10 }),
      ]);
      return NextResponse.json({
        status: "cancelled",
        message: "Order preview cancelled. Your items are still in your cart if you'd like to make changes.",
        cart,
        preview: null,
        orders,
      });
    }

    const baseUrl = resolveMcpBaseUrl(request);
    const mcp = await connectGenieMcp(user, baseUrl);
    try {
      const outcome = await executeUserConfirmation(user, mcp, {
        previewId: parsed.previewId,
      });
      const [cart, preview, orders] = await Promise.all([
        viewCart(user),
        getLatestActivePreview(user),
        listOrders(user, { limit: 10 }),
      ]);
      return NextResponse.json({
        ...outcome,
        cart,
        preview,
        orders,
      });
    } finally {
      await mcp.close();
    }
  } catch (err) {
    return errorResponse(err);
  }
}
