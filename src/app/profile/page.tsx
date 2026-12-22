"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { ALLERGENS, CITIES, DIETS } from "@/lib/constants";

export default function ProfilePage() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [city, setCity] = useState("Bengaluru");
  const [addressText, setAddressText] = useState("");
  const [diet, setDiet] = useState("veg");
  const [allergens, setAllergens] = useState<string[]>([]);
  const [defaultBudget, setDefaultBudget] = useState("500");

  useEffect(() => {
    fetch("/api/auth/me")
      .then(async (res) => {
        if (res.status === 401) {
          router.push("/login");
          return;
        }
        const data = await res.json();
        const u = data.user;
        setName(u.name ?? "");
        setCity(u.city ?? "Bengaluru");
        setAddressText(u.addressText ?? "");
        setDiet(u.diet ?? "veg");
        setAllergens(Array.isArray(u.allergens) ? u.allergens : []);
        setDefaultBudget(String(u.defaultBudget ?? 500));
      })
      .catch(() => setError("Failed to load profile."))
      .finally(() => setLoading(false));
  }, [router]);

  function toggleAllergen(a: string) {
    setAllergens((prev) =>
      prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]
    );
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setSaved(null);
    try {
      const res = await fetch("/api/profile", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name,
          city,
          addressText,
          diet,
          allergens,
          defaultBudget: Number(defaultBudget) || 500,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data?.error?.message ?? "Could not update profile.");
        return;
      }
      setSaved("Profile saved! Your new preferences apply immediately.");
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  async function onLogout() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.push("/login");
    router.refresh();
  }

  if (loading) {
    return (
      <main className="page-shell">
        <div className="card">Loading profile...</div>
      </main>
    );
  }

  return (
    <main className="page-shell">
      <div className="card" style={{ maxWidth: 540 }}>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: "0.75rem",
          }}
        >
          <div className="brand-row" style={{ marginBottom: 0 }}>
            <span className="brand-badge">T</span>
            <h1 style={{ margin: 0, fontSize: "1.35rem" }}>Your Profile</h1>
          </div>
          <Link href="/" className="btn btn-secondary btn-sm">
            ← Back to Genie
          </Link>
        </div>

        <form className="form-stack" onSubmit={onSubmit}>
          {error && <div className="alert alert-err">{error}</div>}
          {saved && <div className="alert alert-ok">{saved}</div>}

          <div className="field-row">
            <div className="field">
              <label htmlFor="name">Name</label>
              <input
                id="name"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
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
            <label htmlFor="address">Delivery address</label>
            <input
              id="address"
              required
              minLength={3}
              value={addressText}
              onChange={(e) => setAddressText(e.target.value)}
            />
            <span className="muted" style={{ fontSize: "0.76rem" }}>
              Changing your city re-centers default coordinates for ETA calculations. Genie cannot change your address from chat.
            </span>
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
            <label>Allergens</label>
            <div className="chip-grid">
              {ALLERGENS.map((a) => {
                const active = allergens.includes(a);
                return (
                  <label key={a} className={`check-chip ${active ? "active" : ""}`}>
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

          <div style={{ display: "flex", gap: "0.6rem", justifyContent: "space-between" }}>
            <button className="btn btn-primary" type="submit" disabled={saving}>
              {saving ? "Saving..." : "Save changes"}
            </button>
            <button className="btn btn-danger" type="button" onClick={onLogout}>
              Log out
            </button>
          </div>
        </form>
      </div>
    </main>
  );
}
