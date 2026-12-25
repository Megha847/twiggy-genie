import { cookies } from "next/headers";
import Link from "next/link";
import GenieApp from "@/components/GenieApp";
import { getUserBySessionToken, SESSION_COOKIE_NAME } from "@/lib/auth";
import FoodArt from "@/components/FoodArt";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  const user = token ? await getUserBySessionToken(token) : null;

  if (!user) {
    return (
      <main className="landing-page">
        <header className="landing-header"><span className="brand-badge">T</span><strong className="brand-name">Twiggy<span> Genie</span></strong></header>
        <section className="landing-hero">
          <div className="landing-copy">
            <span className="hero-kicker">✦ &nbsp; FOOD DISCOVERY</span>
            <h1>Good food, just a conversation away.</h1>
            <p>Discover restaurants across six Indian cities and order with your personal food assistant.</p>
            <div className="landing-actions">
            <Link href="/login" className="btn btn-primary">
              Log in
            </Link>
            <Link href="/signup" className="btn btn-secondary">
              Create account
            </Link>
            <Link href="/guest" className="btn btn-secondary">Continue as guest</Link>
            </div>
          </div>
          <div className="landing-art"><FoodArt cuisine="Biryani"/></div>
        </section>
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
