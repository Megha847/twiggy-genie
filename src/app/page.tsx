import { cookies } from "next/headers";
import Link from "next/link";
import GenieApp from "@/components/GenieApp";
import { getUserBySessionToken, SESSION_COOKIE_NAME } from "@/lib/auth";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  const user = token ? await getUserBySessionToken(token) : null;

  if (!user) {
    return (
      <main className="page-shell">
        <div className="card" style={{ maxWidth: 500, textAlign: "center" }}>
          <div className="brand-row" style={{ justifyContent: "center" }}>
            <span className="brand-badge">G</span>
            <h1 style={{ margin: 0, fontSize: "1.6rem" }}>Twiggy Genie</h1>
          </div>
          <p className="muted" style={{ marginTop: "0.5rem" }}>
            Order safely across 6 Indian cities with an AI agent backed by strict server-side diet, allergen, budget, and confirmation guards over MCP.
          </p>
          <div
            style={{
              display: "flex",
              gap: "0.65rem",
              justifyContent: "center",
              marginTop: "1.25rem",
              flexWrap: "wrap",
            }}
          >
            <Link href="/login" className="btn btn-primary">
              Log in
            </Link>
            <Link href="/signup" className="btn btn-secondary">
              Create account
            </Link>
          </div>
        </div>
      </main>
    );
  }

  return (
    <GenieApp
      initialUser={{
        id: user.id,
        name: user.name,
        city: user.city,
        addressText: user.addressText,
        diet: user.diet,
        allergens: user.allergens,
        defaultBudget: user.defaultBudget,
      }}
    />
  );
}
