export const CITIES = [
  "Bengaluru",
  "Mumbai",
  "Delhi",
  "Hyderabad",
  "Chennai",
  "Pune",
] as const;

export type City = (typeof CITIES)[number];

export const DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;
export type Diet = (typeof DIETS)[number];

export const VEG_TYPES = ["veg", "egg", "nonveg"] as const;
export type VegType = (typeof VEG_TYPES)[number];

export const ALLERGENS = [
  "dairy",
  "gluten",
  "soy",
  "peanut",
  "tree_nut",
  "egg",
  "shellfish",
] as const;

export type Allergen = (typeof ALLERGENS)[number];

export const DEFAULT_LLM_PROVIDER = "gemini" as const;
export const DEFAULT_LLM_MODEL = "gemini-3.5-flash-lite" as const;

export function getLlmConfig(): { provider: "gemini" | "groq"; model: string } {
  const rawProvider = (process.env.LLM_PROVIDER ?? DEFAULT_LLM_PROVIDER)
    .trim()
    .toLowerCase();
  const provider = rawProvider === "groq" ? "groq" : "gemini";
  const model = process.env.LLM_MODEL?.trim() || DEFAULT_LLM_MODEL;
  return { provider, model };
}

export function getDefaultBudget(): number {
  const raw = Number(process.env.DEFAULT_USER_BUDGET);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 500;
}

export function getEvalTokenTtlHours(): number {
  const raw = Number(process.env.EVAL_TOKEN_TTL_HOURS);
  return Number.isFinite(raw) && raw > 0 ? raw : 24;
}

export function getSessionTtlDays(): number {
  const raw = Number(process.env.SESSION_TTL_DAYS);
  return Number.isFinite(raw) && raw > 0 ? raw : 7;
}
