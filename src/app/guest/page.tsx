"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import AccountLayout from "@/components/AccountLayout";
import { ALLERGENS, CITIES, DIETS } from "@/lib/constants";

export default function GuestPage() {
  const router = useRouter();
  const [city, setCity] = useState<string>("Bengaluru");
  const [diet, setDiet] = useState<string>("veg");
  const [allergens, setAllergens] = useState<string[]>([]);
  const [budget, setBudget] = useState("500");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function startGuest(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const id = crypto.randomUUID();
      const response = await fetch("/api/auth/signup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "Guest", email: `guest-${id}@guest.twiggy.invalid`,
          password: crypto.randomUUID() + crypto.randomUUID(),
          city, addressText: `${city} City Centre`, diet, allergens, defaultBudget: Number(budget),
        }),
      });
      if (!response.ok) { setError("Could not start guest shopping. Please try again."); return; }
      localStorage.setItem("twiggy-guest", "yes");
      localStorage.removeItem("twiggy-guest-details");
      router.push("/");
      router.refresh();
    } catch {
      setError("Could not connect. Please try again.");
    } finally { setBusy(false); }
  }

  return <AccountLayout mode="login"><div>
    <h1>Continue as guest</h1>
    <p className="muted">Choose your city and food preferences to explore nearby meals. You can add your delivery address at checkout.</p>
    <form className="form-stack" onSubmit={startGuest}>
      <div className="field"><label htmlFor="guest-city">City</label>
        <select id="guest-city" value={city} onChange={e => setCity(e.target.value)}>{CITIES.map(c => <option key={c}>{c}</option>)}</select></div>
      <div className="field"><label htmlFor="guest-diet">Food preference</label>
        <select id="guest-diet" value={diet} onChange={e => setDiet(e.target.value)}>{DIETS.map(d => <option key={d}>{d}</option>)}</select></div>
      <div className="field"><label>Foods to avoid</label><div className="chip-grid">{ALLERGENS.map(a =>
        <label className="check-chip" key={a}><input type="checkbox" checked={allergens.includes(a)} onChange={e => setAllergens(prev => e.target.checked ? [...prev, a] : prev.filter(x => x !== a))}/>{a}</label>
      )}</div></div>
      <div className="field"><label htmlFor="guest-budget">Default budget (₹)</label>
        <input id="guest-budget" type="number" min="1" required value={budget} onChange={e => setBudget(e.target.value)}/></div>
      {error && <p className="alert alert-err">{error}</p>}
      <button className="btn btn-primary" disabled={busy}>{busy ? "Opening food choices…" : "Explore food"}</button>
    </form>
    <p className="muted"><Link href="/login">Back to login</Link></p>
  </div></AccountLayout>;
}
