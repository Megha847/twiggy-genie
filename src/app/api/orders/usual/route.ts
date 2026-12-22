import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { errorResponse } from "@/lib/errors";
import { getYourUsual } from "@/services/commerce";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    const usual = await getYourUsual(user);
    return NextResponse.json({ usual });
  } catch (err) {
    return errorResponse(err);
  }
}
