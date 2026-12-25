"use client";

import credits from "./dish-photo-credits.json";

const existing: Record<string, string> = {
  "gulab jamun": "gulab",
  "rasmalai": "rasmalai",
  "peanut chikki": "chikki",
  "chocolate brownie": "brownie",
  "veg dum biryani": "veg-biryani",
};
const cuisinePhotos: Record<string, string> = {
  "south indian": "dosa", "north indian": "indian", "indian": "indian",
  "chinese": "noodles", "biryani": "veg-biryani", "street food": "chaat",
  "healthy": "salad", "desserts": "sweet", "dessert": "sweet",
  "seafood": "fish", "fast food": "burger", "italian": "pizza",
};

// Representative real photos for dishes without a verified exact match.
const related: Record<string, string> = {
  "chettinad chicken": "curry",
  "veg manchurian": "curry2",
  "chilli paneer": "curry2",
  "schezwan fried rice": "dish-lemon-rice",
  "egg fried rice": "dish-lemon-rice",
  "veg hakka noodles": "noodles",
  "paneer biryani": "veg-biryani",
  "egg biryani": "biryani",
  "mutton biryani": "biryani",
  "hyderabadi chicken biryani": "biryani",
  "vada pav": "dish-pav-bhaji",
  "pani puri": "chaat",
  "dabeli": "dish-pav-bhaji",
  "bhel puri": "chaat",
  "chicken kathi roll": "chicken",
  "sprouts chaat": "salad",
  "paneer tikka salad": "salad",
  "grilled chicken bowl": "chicken",
  "quinoa salad": "salad",
  "fruit custard": "pudding",
  "jeera rice": "dish-lemon-rice",
  "aloo paratha": "dish-chole-bhature",
  "butter chicken": "curry",
  "paneer butter masala": "curry2",
  "fish fry": "fish",
  "crab masala": "curry",
  "prawn curry": "curry",
  "veg thali (coastal)": "dish-veg-thali",
};

function photoFor(cuisine: string, name: string, vegType?: string) {
  const base = name.replace(/ \((Regular|Special|Large|Combo)\)$/i, "").trim();
  const key = base.toLowerCase();
  const existingPhoto = existing[key];
  if (existingPhoto) return existingPhoto;
  const entry = Object.entries(credits).find(([dish]) => dish.toLowerCase() === key);
  if (entry) return entry[1].file;
  if (key === "mysore masala dosa" && credits["Masala Dosa"]) return credits["Masala Dosa"].file;
  if (related[key]) return related[key];
  if (key === "biryani" && (!vegType || vegType === "veg")) return "veg-biryani";
  // Cuisine tiles use representative cuisine photos. Dish cards only use matching dishes.
  if (!name || key === cuisine.toLowerCase() || ["burger", "salad", "thali", "fish curry"].includes(key) && name === cuisine) {
    return cuisinePhotos[cuisine.toLowerCase()] ?? null;
  }
  if (vegType === "nonveg") return /fish|prawn|crab|seafood/.test(key) ? "fish" : "curry";
  return cuisinePhotos[cuisine.toLowerCase()] ?? "feast";
}

export default function FoodArt({ cuisine, name = "", vegType }: { cuisine: string; name?: string; vegType?: string }) {
  const photo = photoFor(cuisine, name, vegType);
  const fallback = vegType === "nonveg" ? "curry" : "salad";
  return <img key={photo ?? fallback} className="food-art" loading="lazy" src={`/food-photos/${photo ?? fallback}.jpg`}
    alt={`${name || cuisine} representative food photo`} onError={event => {
      const image = event.currentTarget;
      if (!image.src.endsWith(`/${fallback}.jpg`)) image.src = `/food-photos/${fallback}.jpg`;
    }} />;
}
