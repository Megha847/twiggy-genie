import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { errorResponse } from "@/lib/errors";
import { getCityCatalogue } from "@/services/commerce";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    return NextResponse.json({ city: user.city, restaurants: await getCityCatalogue(user) });
  } catch (err) {
    return errorResponse(err);
  }
}
