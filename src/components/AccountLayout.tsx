import Link from "next/link";
import type { ReactNode } from "react";
import FoodArt from "./FoodArt";

export default function AccountLayout({ children, mode }: { children: ReactNode; mode: "login" | "signup" | "profile" }) {
  const title = mode === "profile" ? "Your food preferences" : mode === "signup" ? "Your next favorite meal awaits." : "Welcome back to Twiggy.";
  return <main className="account-page">
    <header className="account-header"><Link href="/" className="account-brand"><span className="brand-badge">T</span><strong className="brand-name">Twiggy<span> Genie</span></strong></Link>
      <Link href="/" className="account-back">← Back to home</Link></header>
    <div className="account-layout">
      <aside className="account-story">
        <div className="account-story-photo"><FoodArt cuisine="Biryani" name="Biryani"/></div>
        <div className="account-story-copy"><span className="account-eyebrow">TWIGGY GENIE</span><h2>{title}</h2>
          <p>Discover delicious food from restaurants near you.</p>
          <div className="account-benefits"><span>🍽️ Explore menus</span><span>🌿 Food preferences</span><span>✨ Ask Genie</span></div>
        </div>
      </aside>
      <section className="account-form">{children}</section>
    </div>
  </main>;
}
