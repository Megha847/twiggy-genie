import fs from "node:fs/promises";
import sharp from "sharp";

// Wikipedia article titles for the catalogue's base dishes.
const articles = {
  "Mysore Masala Dosa": "Mysore masala dosa",
  "Chettinad Chicken": "Chettinad chicken",
  "Rava Upma": "Upma",
  "Idli Sambar": "Idli",
  "Medu Vada": "Medu vada",
  "Masala Dosa": "Masala dosa",
  "Lemon Rice": "Lemon rice",
  "Veg Manchurian": "Vegetable Manchurian",
  "Kung Pao Chicken": "Kung Pao chicken",
  "Chilli Paneer": "Chilli paneer",
  "Schezwan Fried Rice": "Schezwan fried rice",
  "Egg Fried Rice": "Egg fried rice",
  "Veg Hakka Noodles": "Hakka noodles",
  "Paneer Biryani": "Paneer biryani",
  "Egg Biryani": "Egg biryani",
  "Veg Dum Biryani": "Vegetable biryani",
  "Mutton Biryani": "Mutton biryani",
  "Hyderabadi Chicken Biryani": "Hyderabadi biryani",
  "Pav Bhaji": "Pav bhaji",
  "Vada Pav": "Vada pav",
  "Pani Puri": "Pani puri",
  "Dabeli": "Dabeli",
  "Bhel Puri": "Bhel puri",
  "Chicken Kathi Roll": "Kati roll",
  "Sprouts Chaat": "Chaat",
  "Paneer Tikka Salad": "Paneer tikka",
  "Millet Khichdi": "Khichdi",
  "Grilled Chicken Bowl": "Grilled chicken",
  "Quinoa Salad": "Quinoa salad",
  "Rasmalai": "Ras malai",
  "Fruit Custard": "Fruit custard",
  "Peanut Chikki": "Chikki",
  "Gulab Jamun": "Gulab jamun",
  "Chocolate Brownie": "Chocolate brownie",
  "Jeera Rice": "Cumin rice",
  "Chole Bhature": "Chole bhature",
  "Dal Makhani": "Dal makhani",
  "Aloo Paratha": "Aloo paratha",
  "Rogan Josh": "Rogan josh",
  "Butter Chicken": "Butter chicken",
  "Paneer Butter Masala": "Paneer butter masala",
  "Kadai Paneer": "Kadai paneer",
  "Veg Thali": "Thali",
  "Fish Fry": "Fried fish",
  "Crab Masala": "Crab curry",
  "Veg Thali (Coastal)": "Thali",
  "Prawn Curry": "Prawn curry"
};
const api = "https://en.wikipedia.org/w/api.php";
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function request(url) {
  await pause(1200);
  return fetch(url, { signal: AbortSignal.timeout(15000), headers: { "User-Agent": "TwiggyGenieCatalogue/1.0 (food photo attribution)" } });
}
async function query(params) {
  const url = new URL(api);
  url.search = new URLSearchParams({ action: "query", format: "json", redirects: "1", ...params });
  const res = await request(url);
  if (!res.ok) throw new Error(`Wikipedia returned ${res.status}`);
  return (await res.json()).query;
}
const output = "public/food-photos";
await fs.mkdir(output, { recursive: true });

const credits = await fs.readFile("src/components/dish-photo-credits.json", "utf8").then(JSON.parse).catch(() => ({}));
const entries = Object.entries(articles);
for (let i = 0; i < entries.length; i += 10) {
  const batch = entries.slice(i, i + 10).filter(([dish]) => !credits[dish]);
  if (!batch.length) continue;
  try {
    const result = await query({ titles: batch.map(([, title]) => title).join("|"), prop: "pageimages", piprop: "original" });
    const candidates = [];
    for (const [dish, title] of batch) {
      const normalized = [...(result.normalized ?? []), ...(result.redirects ?? [])].reduce((v, x) => x.from === v ? x.to : v, title);
      const source = Object.values(result.pages ?? {}).find(p => p.title === normalized)?.original?.source;
      if (!source?.startsWith("https://upload.wikimedia.org/wikipedia/commons/")) continue;
      const filename = decodeURIComponent(new URL(source).pathname.split("/").at(-1));
      if (/logo|icon|flag|map|svg/i.test(filename)) continue;
      candidates.push({ dish, filename, source });
    }
    if (!candidates.length) continue;
    const info = await query({ titles: candidates.map(c => "File:" + c.filename).join("|"), prop: "imageinfo", iiprop: "url|extmetadata" });
    for (const { dish, filename, source } of candidates) {
      const page = Object.values(info.pages ?? {}).find(p => p.title.replaceAll(" ", "_").toLowerCase() === ("File:" + filename).replaceAll(" ", "_").toLowerCase());
      const meta = page?.imageinfo?.[0]?.extmetadata;
      const license = meta?.LicenseShortName?.value ?? "";
      if (!/^(CC BY|CC0|Public domain)/i.test(license)) continue;
      try {
        const response = await request(source.split("?")[0]);
        if (!response.ok) continue;
        const slug = dish.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/-$/, "");
        await sharp(Buffer.from(await response.arrayBuffer())).rotate().resize(720, 480, { fit: "cover" }).jpeg({ quality: 82 }).toFile(`${output}/dish-${slug}.jpg`);
        credits[dish] = { file: `dish-${slug}`, source: `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(filename)}`, license, licenseUrl: meta?.LicenseUrl?.value ?? "", artist: (meta?.Artist?.value ?? "See source").replace(/<[^>]*>/g, "").trim() };
        console.log("Saved", dish);
      } catch (error) { console.log("Skipped", dish, String(error)); }
    }
    await fs.writeFile("src/components/dish-photo-credits.json", JSON.stringify(credits, null, 2));
  } catch (error) { console.log("Batch unavailable", i, String(error)); }
}
