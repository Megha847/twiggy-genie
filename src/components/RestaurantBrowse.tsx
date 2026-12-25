"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import FoodArt from "./FoodArt";

interface Dish {
  id: string; name: string; price: number; rating: number; vegType: string;
  etaMinutes: number; safeForUser: boolean; unsafeReason: string | null;
}
interface Restaurant {
  id: string; name: string; cuisine: string; rating: number; travelMinutes: number;
  openNow: boolean; dishes: Dish[];
}

export default function RestaurantBrowse({ city, userId, profileDiet, budget, onAdd, onReplace, onQty, cartRestaurantId, cartItems, onChat, busy }: {
  city: string; userId: string; profileDiet: string; budget: number; onAdd: (dishId: string) => Promise<boolean>; onReplace: (dishId: string) => Promise<boolean>;
  onQty: (dishId: string, quantity: number) => Promise<void>; cartRestaurantId?: string;
  cartItems: Array<{ dishId: string; quantity: number }>; onChat: () => void; busy: boolean;
}) {
  const [restaurants, setRestaurants] = useState<Restaurant[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [cuisine, setCuisine] = useState("All");
  const [sort, setSort] = useState("Recommended");
  const [mode, setMode] = useState<"dishes" | "restaurants">("dishes");
  const [pageSize, setPageSize] = useState(24);
  const [minRating, setMinRating] = useState(0);
  const [maxDelivery, setMaxDelivery] = useState(0);
  const [maxPrice, setMaxPrice] = useState(0);
  const [savedOnly, setSavedOnly] = useState(false);
  const [saved, setSaved] = useState<string[]>([]);
  const [savedKey, setSavedKey] = useState("");
  const [pending, setPending] = useState<{ id: string; restaurantName: string } | null>(null);
  const [switchError, setSwitchError] = useState("");
  const dialogRef = useRef<HTMLElement>(null);
  const [selected, setSelected] = useState<Restaurant | null>(null);
  const [dishes, setDishes] = useState<Dish[]>([]);

  function load() {
    setLoading(true); setError("");
    fetch("/api/restaurants/catalogue", { cache: "no-store" })
      .then(async res => { if (!res.ok) throw new Error(); return res.json(); })
      .then(data => setRestaurants(data.restaurants ?? []))
      .catch(() => setError("Could not load restaurants. Please try again."))
      .finally(() => setLoading(false));
  }
  useEffect(() => { load(); }, [city]);
  useEffect(() => {
    try { setSaved(JSON.parse(localStorage.getItem(`twiggy-favorites-${userId}`) ?? "[]")); }
    catch { setSaved([]); }
    setSavedKey(`twiggy-favorites-${userId}`);
  }, [userId]);
  useEffect(() => {
    if (savedKey === `twiggy-favorites-${userId}`) try { localStorage.setItem(savedKey, JSON.stringify(saved)); } catch { /* storage unavailable */ }
  }, [saved, savedKey, userId]);

  function toggleSaved(key: string) {
    setSaved(prev => prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key]);
  }
  function resetFilters() {
    setCuisine("All"); setMinRating(0);
    setMaxDelivery(0); setSavedOnly(false); setQuery(""); setSort("Recommended"); setPageSize(24);
  }

  const cuisines = useMemo(() => ["All", ...Array.from(new Set(restaurants.map(r => r.cuisine))).sort()], [restaurants]);
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = restaurants.filter(r => (cuisine === "All" || r.cuisine === cuisine) && r.rating >= minRating &&
      (!savedOnly || mode === "dishes" || saved.includes(`r:${r.id}`))).map(r => ({ ...r,
      dishes: r.dishes.filter(d =>
        (profileDiet === "veg" || profileDiet === "jain" ? d.vegType === "veg" : profileDiet === "eggetarian" ? d.vegType !== "nonveg" : true) &&
        (!maxDelivery || d.etaMinutes <= maxDelivery) &&
        d.price <= budget && d.safeForUser &&
        (!savedOnly || mode === "restaurants" || saved.includes(`d:${d.id}`)) &&
        r.openNow &&
        (!q || [r.name, r.cuisine, d.name].some(s => s.toLowerCase().includes(q))))
    })).filter(r => r.dishes.length > 0);
    if (sort === "Fastest") list.sort((a,b) => a.travelMinutes - b.travelMinutes);
    if (sort === "Top rated") list.sort((a,b) => b.rating - a.rating);
    return list;
  }, [restaurants, cuisine, query, sort, profileDiet, budget, minRating, maxDelivery, savedOnly, saved, mode]);

  const allDishes = useMemo(() => {
    const groups = visible.map(r => r.dishes.map(d => ({ ...d, restaurant: r })));
    const list = Array.from({ length: Math.max(0, ...groups.map(g => g.length)) }, (_, i) =>
      groups.flatMap(g => g[i] ? [g[i]!] : [])).flat();
    if (sort === "Fastest") list.sort((a,b) => a.etaMinutes - b.etaMinutes);
    if (sort === "Top rated") list.sort((a,b) => b.rating - a.rating);
    return list;
  }, [visible, sort]);

  async function addDish(id: string, restaurant: Restaurant) {
    if (cartRestaurantId && cartRestaurantId !== restaurant.id) {
      setSwitchError("");
      setPending({ id, restaurantName: restaurant.name });
      return;
    }
    await onAdd(id);
  }

  useEffect(() => {
    if (!selected && !pending) return;
    const previous = document.activeElement as HTMLElement | null;
    const dialog = dialogRef.current;
    dialog?.querySelector<HTMLElement>("button")?.focus();
    function keydown(e: KeyboardEvent) {
      if (e.key === "Escape") { if (pending) setPending(null); else setSelected(null); }
      if (e.key === "Tab" && dialog) {
        const nodes = Array.from(dialog.querySelectorAll<HTMLElement>("button:not(:disabled), input, select, a[href]"));
        if (!nodes.length) return;
        if (e.shiftKey && document.activeElement === nodes[0]) { e.preventDefault(); nodes[nodes.length-1]?.focus(); }
        else if (!e.shiftKey && document.activeElement === nodes[nodes.length-1]) { e.preventDefault(); nodes[0]?.focus(); }
      }
    }
    document.addEventListener("keydown", keydown);
    return () => { document.removeEventListener("keydown", keydown); previous?.focus(); };
  }, [selected, pending]);

  function quantity(id: string) { return cartItems.find(i => i.dishId === id)?.quantity ?? 0; }

  function quantityControl(id: string, restaurant: Restaurant, available: boolean) {
    const qty = quantity(id);
    return qty > 0 ? <div className="dish-quantity">
      <button type="button" disabled={busy} aria-label="Decrease quantity" onClick={() => onQty(id, qty - 1)}>−</button>
      <span>{qty}</span><button type="button" disabled={busy || qty >= 50} aria-label="Increase quantity" onClick={() => onQty(id, qty + 1)}>+</button>
    </div> : <button type="button" className="add-dish" disabled={busy || !available} onClick={() => addDish(id, restaurant)}>+ Add</button>;
  }

  async function openMenu(r: Restaurant) {
    setSelected(r); setDishes(r.dishes);
  }

  return <div className="browse-page">
    <section className="browse-hero">
      <div className="hero-copy">
        <span className="hero-kicker">✦ &nbsp; TWIGGY FOOD DISCOVERY</span>
        <h1>Find your next<br/>great meal.</h1>
        <p>Explore restaurants in {city} and order with Genie.</p>
        <button className="hero-action" type="button" onClick={onChat}>✦ Ask Genie</button>
      </div>
      <div className="hero-art"><FoodArt cuisine="Biryani" name="Biryani"/></div>
    </section>
    <div className="browse-search">
      <span aria-hidden="true">⌕</span>
      <input aria-label="Search restaurants or dishes" placeholder="Search restaurants, cuisines or dishes" value={query} onChange={e => { setQuery(e.target.value); setPageSize(24); }}/>
      {query && <button type="button" onClick={() => setQuery("")} aria-label="Clear search">×</button>}
    </div>
    <div className="browse-section-head"><div><span className="section-kicker">EXPLORE</span><h2>Browse by cuisine</h2></div></div>
    <div className="cuisine-list" aria-label="Cuisine filters">{cuisines.map(c =>
      <button key={c} type="button" className={cuisine === c ? "cuisine-tile selected" : "cuisine-tile"} onClick={() => { setCuisine(c); setPageSize(24); }}>
        <span className="cuisine-photo">{c === "All" ? <span aria-hidden="true">🍽️</span> : <FoodArt cuisine={c}/>}</span><span>{c}</span>
      </button>
    )}</div>
    <div className="browse-section-head restaurant-heading"><div><span className="section-kicker">NEAR YOU</span><h2>{mode === "dishes" ? `Dishes in ${city}` : `Restaurants in ${city}`}</h2></div>
      <select aria-label="Sort restaurants" value={sort} onChange={e => setSort(e.target.value)}>
        {["Recommended", "Top rated", "Fastest"].map(s => <option key={s}>{s}</option>)}
      </select>
    </div>
    <div className="catalogue-tabs">
      <button type="button" className={mode === "dishes" ? "cuisine-chip selected" : "cuisine-chip"} onClick={() => setMode("dishes")}>All dishes ({allDishes.length})</button>
      <button type="button" className={mode === "restaurants" ? "cuisine-chip selected" : "cuisine-chip"} onClick={() => setMode("restaurants")}>Restaurants ({visible.length})</button>
    </div>
    <div className="catalogue-tabs">
      <button type="button" className={savedOnly ? "cuisine-chip selected" : "cuisine-chip"} onClick={() => { setSavedOnly(!savedOnly); setPageSize(24); }}>♥ Saved</button>
    </div>
    <div className="delivery-filters" aria-label="Restaurant filters">
      <label>★ Restaurant rating <select value={minRating} onChange={e => { setMinRating(Number(e.target.value)); setPageSize(24); }}>
        <option value={0}>Any rating</option><option value={3.5}>3.5 and above</option><option value={4}>4.0 and above</option><option value={4.5}>4.5 and above</option>
      </select></label>
      <label>◷ Delivery time <select value={maxDelivery} onChange={e => { setMaxDelivery(Number(e.target.value)); setPageSize(24); }}>
        <option value={0}>Any time</option>{[20,30,45,60].map(n => <option key={n} value={n}>Within {n} min</option>)}
      </select></label>
      {(minRating > 0 || maxDelivery > 0 || savedOnly || cuisine !== "All" || query) && <button type="button" onClick={resetFilters}>Clear filters</button>}
    </div>
    {loading ? <p className="muted">Loading restaurants…</p> : error ? <div className="alert alert-err">{error} <button onClick={load}>Retry</button></div> : visible.length === 0 ? <p className="muted">No restaurants match your filters.</p> :
      mode === "dishes" ? <>
        <div className="restaurant-grid">{allDishes.slice(0, pageSize).map(d => <article className="restaurant-card" key={d.id}>
          <div className="restaurant-image"><FoodArt cuisine={d.restaurant.cuisine} name={d.name} vegType={d.vegType}/><span className="image-tag">{d.restaurant.cuisine}</span>
            <button type="button" className={`save-food ${saved.includes(`d:${d.id}`) ? "is-saved" : ""}`} aria-label={saved.includes(`d:${d.id}`) ? "Remove from saved" : "Save dish"} onClick={() => toggleSaved(`d:${d.id}`)}>♥</button></div>
          <div className="restaurant-info"><div className="restaurant-name">{d.name}</div>
            <button type="button" className="restaurant-source" onClick={() => openMenu(d.restaurant)}>{d.restaurant.name}</button>
            <div className="restaurant-meta"><span className="rating-badge">★ {d.rating.toFixed(1)}</span><span>◷ {d.etaMinutes} min</span></div>
            <div className="dish-footer"><strong>₹{d.price}</strong>{quantityControl(d.id, d.restaurant, d.safeForUser && d.restaurant.openNow)}</div>
            {(!d.restaurant.openNow || !d.safeForUser) && <p className="availability-note">{!d.restaurant.openNow ? "Restaurant currently closed" : d.unsafeReason ?? "Outside your food preferences"}</p>}
            <div className="diet-label"><span className={`food-dot ${d.vegType === "veg" ? "veg" : "nonveg"}`}/>{d.vegType === "veg" ? "Vegetarian" : d.vegType === "egg" ? "Egg" : "Nonveg"}</div>
          </div>
        </article>)}</div>
        {pageSize < allDishes.length && <button type="button" className="btn btn-secondary load-more" onClick={() => setPageSize(n => n + 24)}>Show more dishes ({allDishes.length - pageSize} remaining)</button>}
      </> : <div className="restaurant-grid">{visible.map(r => <article key={r.id} className="restaurant-card">
        <div className="restaurant-image"><FoodArt cuisine={r.cuisine} name={r.dishes[0]?.name} vegType={r.dishes[0]?.vegType}/><span className="image-tag">{r.cuisine}</span>
          <button type="button" className={`save-food ${saved.includes(`r:${r.id}`) ? "is-saved" : ""}`} aria-label={saved.includes(`r:${r.id}`) ? "Remove from saved" : "Save restaurant"} onClick={() => toggleSaved(`r:${r.id}`)}>♥</button></div>
        <div className="restaurant-info"><div className="restaurant-name">{r.name}</div>
          <div className="restaurant-meta"><span className="rating-badge">★ {r.rating.toFixed(1)}</span><span>{r.dishes.length} dishes · {r.openNow ? "Open" : "Closed"}</span></div>
          <button type="button" className="menu-link" onClick={() => openMenu(r)}>View menu →</button>
        </div>
      </article>)}</div>}
    {selected && <div className="menu-overlay" onClick={() => setSelected(null)}>
      <section ref={pending ? undefined : dialogRef} className="menu-dialog" role="dialog" aria-modal="true" aria-label={`${selected.name} menu`} onClick={e => e.stopPropagation()}>
        <div className="menu-cover"><FoodArt cuisine={selected.cuisine} name={selected.dishes[0]?.name} vegType={selected.dishes[0]?.vegType}/><button type="button" className="menu-close" aria-label="Close menu" onClick={() => setSelected(null)}>×</button></div>
        <div className="menu-body"><span className="section-kicker">RESTAURANT MENU</span><h2>{selected.name}</h2>
          <div className="restaurant-meta"><span className="rating-badge">★ {selected.rating.toFixed(1)}</span><span>{selected.cuisine}</span></div>
          <div className="menu-dishes">{dishes.map(d => <div className="menu-dish" key={d.id}>
              <div><span className={`food-dot ${d.vegType === "veg" ? "veg" : "nonveg"}`}/><strong>{d.name}</strong>
                <div className="muted">₹{d.price} · ★ {d.rating.toFixed(1)} · {d.etaMinutes} min</div>
                {!d.safeForUser && <div className="muted">{d.unsafeReason ?? "Outside your preferences"}</div>}
              </div>
              {quantityControl(d.id, selected, d.safeForUser && selected.openNow)}
            </div>)}</div>
        </div>
      </section>
    </div>}
    {pending && <div className="menu-overlay" onClick={() => setPending(null)}>
      <section ref={dialogRef} className="switch-dialog" role="dialog" aria-modal="true" aria-label="Switch restaurant" onClick={e => e.stopPropagation()}>
        <h2>Switch restaurant?</h2><p>Your cart contains food from another restaurant. Clear it to add a dish from {pending.restaurantName}.</p>
        {switchError && <p role="alert" className="alert alert-err">{switchError}</p>}
        <div className="preview-actions"><button type="button" className="btn btn-secondary" onClick={() => setPending(null)}>Keep cart</button>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={async () => {
            if (await onReplace(pending.id)) { setPending(null); setSelected(null); }
            else setSwitchError("Could not finish switching. Check your cart before trying again.");
          }}>Clear and add</button></div>
      </section>
    </div>}
    <footer className="browse-footer"><a href="/photo-credits">Photo credits</a></footer>
  </div>;
}
