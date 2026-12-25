"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import AccountLayout from "@/components/AccountLayout";

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data?.error?.message ?? "Login failed.");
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
    <AccountLayout mode="login">
      <div>
        <div className="brand-row">
          <span className="brand-badge">T</span>
          <h1 style={{ margin: 0, fontSize: "1.4rem" }}>Log in to Twiggy Genie</h1>
        </div>
        <p className="muted" style={{ margin: 0 }}>
          Log in to explore food and pick up where you left off.
        </p>

        <form className="form-stack" onSubmit={onSubmit}>
          {error && <div className="alert alert-err">{error}</div>}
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
            <label htmlFor="password">Password</label>
            <input
              id="password"
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
            />
          </div>
          <button className="btn btn-primary" type="submit" disabled={loading}>
            {loading ? "Logging in..." : "Log in"}
          </button>
        </form>

        <Link href="/guest" className="btn btn-secondary guest-entry">Continue as guest</Link>

        <p className="muted" style={{ marginTop: "1.1rem", marginBottom: 0 }}>
          New here? <Link href="/signup">Create an account</Link>
        </p>
      </div>
    </AccountLayout>
  );
}
