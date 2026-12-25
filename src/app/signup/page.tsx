"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { ALLERGENS, CITIES, DIETS } from "@/lib/constants";
import AccountLayout from "@/components/AccountLayout";

export default function SignupPage() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [city, setCity] = useState<string>("Bengaluru");
  const [addressText, setAddressText] = useState("");
  const [diet, setDiet] = useState<string>("veg");
  const [allergens, setAllergens] = useState<string[]>([]);
  const [defaultBudget, setDefaultBudget] = useState("500");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  function toggleAllergen(a: string) {
    setAllergens((prev) =>
      prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]
    );
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/auth/signup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name,
          email,
          password,
          city,
          addressText: addressText.trim() || `${city} City Centre`,
          diet,
          allergens,
          defaultBudget: Number(defaultBudget) || 500,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data?.error?.message ?? "Could not create account.");
        return;
      }
      localStorage.removeItem("twiggy-guest");
      localStorage.removeItem("twiggy-guest-details");
      router.push("/");
      router.refresh();
    } catch {
      setError("Could not connect. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <AccountLayout mode="signup">
      <div>
        <div className="brand-row">
          <span className="brand-badge">T</span>
          <h1 style={{ margin: 0, fontSize: "1.4rem" }}>Create your Twiggy account</h1>
        </div>
        <p className="muted" style={{ margin: 0 }}>
          Tell us what you enjoy and where you would like your food delivered.
        </p>

        <form className="form-stack" onSubmit={onSubmit}>
          {error && <div className="alert alert-err">{error}</div>}
          <div className="field-row">
            <div className="field">
              <label htmlFor="name">Name</label>
              <input
                id="name"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Aarav Sharma"
              />
            </div>
            <div className="field">
              <label htmlFor="city">City</label>
              <select id="city" value={city} onChange={(e) => setCity(e.target.value)}>
                {CITIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="field">
            <label htmlFor="email">Email</label>
            <input
              id="email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
            />
          </div>

          <div className="field">
            <label htmlFor="password">Password (min 8 characters)</label>
            <input
              id="password"
              type="password"
              required
              minLength={8}
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="address">Delivery address</label>
            <input
              id="address"
              value={addressText}
              onChange={(e) => setAddressText(e.target.value)}
              placeholder={`e.g. Indiranagar 100 Feet Road, ${city}`}
            />
          </div>

          <div className="field-row">
            <div className="field">
              <label htmlFor="diet">Diet</label>
              <select id="diet" value={diet} onChange={(e) => setDiet(e.target.value)}>
                {DIETS.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="budget">Default budget (₹)</label>
              <input
                id="budget"
                type="number"
                min={50}
                value={defaultBudget}
                onChange={(e) => setDefaultBudget(e.target.value)}
              />
            </div>
          </div>

          <div className="field">
            <label>Allergens to block</label>
            <div className="chip-grid">
              {ALLERGENS.map((a) => {
                const active = allergens.includes(a);
                return (
                  <label
                    key={a}
                    className={`check-chip ${active ? "active" : ""}`}
                  >
                    <input
                      type="checkbox"
                      checked={active}
                      onChange={() => toggleAllergen(a)}
                    />
                    {a.replace("_", " ")}
                  </label>
                );
              })}
            </div>
          </div>

          <button className="btn btn-primary" type="submit" disabled={loading}>
            {loading ? "Creating account..." : "Create account"}
          </button>
        </form>

        <p className="muted" style={{ marginTop: "1rem", marginBottom: 0 }}>
          Already have an account? <Link href="/login">Log in</Link>
        </p>
      </div>
    </AccountLayout>
  );
}
