import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { errorResponse } from "@/lib/errors";
import { getLatestActivePreview } from "@/lib/genie-confirm";
import { getTimeScale } from "@/lib/order-lifecycle";
import { getYourUsual, listOrders, viewCart } from "@/services/commerce";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    const [cart, preview, orders, usual] = await Promise.all([
      viewCart(user),
      getLatestActivePreview(user),
      listOrders(user, { limit: 10 }),
      getYourUsual(user),
    ]);

    return NextResponse.json({
      user,
      cart,
      preview,
      orders,
      usual,
      timeScale: getTimeScale(),
    });
  } catch (err) {
    return errorResponse(err);
  }
}
