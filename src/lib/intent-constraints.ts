import { normalizeAllergen } from "./allergens";
import type { Allergen, Diet } from "./constants";

export interface ExtractedConstraints {
  diet?: Diet;
  excludeAllergens: Allergen[];
  maxTotal?: number;
  maxEtaMinutes?: number;
  maxSpice?: number;
}

const FREE_SUFFIX_REGEXES: Array<{ pattern: RegExp; canonical: Allergen }> = [
  { pattern: /\b(peanut|groundnut)[\s-]*free\b/i, canonical: "peanut" },
  { pattern: /\b(nut|tree[\s-]?nut)[\s-]*free\b/i, canonical: "tree_nut" },
  { pattern: /\b(dairy|milk|lactose)[\s-]*free\b/i, canonical: "dairy" },
  { pattern: /\b(gluten|wheat)[\s-]*free\b/i, canonical: "gluten" },
  { pattern: /\b(soy|soya)[\s-]*free\b/i, canonical: "soy" },
  { pattern: /\begg[\s-]*free\b/i, canonical: "egg" },
  { pattern: /\b(shellfish|prawn|shrimp)[\s-]*free\b/i, canonical: "shellfish" },
];

const CLAUSE_ALLERGEN_WORDS: Array<{ pattern: RegExp; canonical: Allergen }> = [
  { pattern: /\b(peanuts?|groundnuts?)\b/i, canonical: "peanut" },
  { pattern: /\b(tree[\s-]?nuts?|nuts?|almonds?|cashews?|kaju|walnuts?|pistachios?|pista|hazelnuts?)\b/i, canonical: "tree_nut" },
  { pattern: /\b(dairy|milk|lactose|cheese|butter|ghee|cream|curd|yogurt)\b/i, canonical: "dairy" },
  { pattern: /\b(gluten|wheat|maida|barley|rye)\b/i, canonical: "gluten" },
  { pattern: /\b(soy|soya|soybeans?|soy\s+sauce|tofu)\b/i, canonical: "soy" },
  { pattern: /\b(eggs?|anda)\b/i, canonical: "egg" },
  { pattern: /\b(shellfish|prawns?|shrimps?|crabs?|lobsters?|oysters?|mussels?|clams?|scallops?|squid)\b/i, canonical: "shellfish" },
];

const NEGATION_CLAUSE_REGEX =
  /\b(?:no|without|avoid|free\s+of|allergic\s+to|allergy\s+to|can'?t\s+eat|cannot\s+eat|don'?t\s+eat)\s+([^.;!?]+?)(?=\b(?:under|below|within|less\s+than|at\s+most|max|budget|in\s+\d+|i\s+am|i'm|but|please|with)\b|[.;!?]|$)/gi;

/**
 * Extracts explicit tightening-only limits stated in a user's message so code
 * persists them server-side (never relying solely on the LLM to remember them).
 */
export function extractConstraintsFromMessage(text: string): ExtractedConstraints {
  const result: ExtractedConstraints = { excludeAllergens: [] };
  const lower = text.toLowerCase();

  // Diet
  if (/\bjain\b/.test(lower)) {
    result.diet = "jain";
  } else if (/\b(i am|i'm|strictly|only)?\s*(vegetarian|pure\s+veg|veg\s+only)\b/.test(lower)) {
    result.diet = "veg";
  } else if (/\beggetarian\b/.test(lower)) {
    result.diet = "eggetarian";
  }

  // Allergens: handle both "X-free" and multi-item lists like "allergic to milk and prawns".
  const allergenSet = new Set<Allergen>();
  for (const { pattern, canonical } of FREE_SUFFIX_REGEXES) {
    if (pattern.test(text)) {
      allergenSet.add(normalizeAllergen(canonical));
    }
  }
  for (const match of text.matchAll(NEGATION_CLAUSE_REGEX)) {
    const clause = match[1] ?? "";
    for (const { pattern, canonical } of CLAUSE_ALLERGEN_WORDS) {
      if (pattern.test(clause)) {
        allergenSet.add(normalizeAllergen(canonical));
      }
    }
  }
  result.excludeAllergens = Array.from(allergenSet).sort();

  // Hard budget cap: "under 300", "below ₹250", "max 400", "less than 350", "within Rs 300"
  const budgetMatch =
    /\b(?:under|below|less\s+than|at\s+most|max(?:imum)?|within|up\s+to|budget\s+of)\s*(?:₹|rs\.?|inr)?\s*(\d{2,5})\b(?!\s*(?:min|mins|minutes?))/i.exec(
      text
    );
  if (budgetMatch?.[1]) {
    const val = Number(budgetMatch[1]);
    if (Number.isInteger(val) && val >= 20 && val <= 100000) {
      result.maxTotal = val;
    }
  }

  // ETA cap: "in 30 minutes", "under 25 mins", "within 20 min"
  const etaMatch =
    /\b(?:in|under|within|below|less\s+than|at\s+most)\s+(\d{1,3})\s*(?:min|mins|minutes?)\b/i.exec(
      text
    );
  if (etaMatch?.[1]) {
    const val = Number(etaMatch[1]);
    if (Number.isInteger(val) && val >= 5 && val <= 180) {
      result.maxEtaMinutes = val;
    }
  }

  // Spice cap
  if (/\b(not\s+spicy|zero\s+spice|no\s+spice|non[\s-]*spicy)\b/i.test(text)) {
    result.maxSpice = 1;
  } else if (/\b(mild|light\s+spice|low\s+spice)\b/i.test(text)) {
    result.maxSpice = 2;
  }

  return result;
}

const VAGUE_REQUEST_REGEX =
  /^(something\s+nice|something\s+good|anything\s+nice|anything\s+good|surprise\s+me|order\s+something|order\s+something\s+nice|order\s+food|get\s+me\s+food|i'?m\s+hungry|feed\s+me|whatever|anything|recommend\s+something|suggest\s+something|dunno|not\s+sure)[\s.!?]*$/i;

const EMPTY_CART_EDIT_REGEX =
  /^(make\s+it\s+(two|three|four|2|3|4)|double\s+it|add\s+one\s+more|one\s+more|remove\s+that|remove\s+it|swap\s+that|swap\s+it|cancel\s+that)[\s.!?]*$/i;

/**
 * Detects requests that are too ambiguous to add items safely without asking
 * ONE clarifying question first (e.g. "something nice", or "make it two" on an empty cart).
 */
export function getClarifyingQuestionIfNeeded(
  rawText: string,
  cartItemCount: number
): string | null {
  const text = rawText.trim().replace(/\s+/g, " ");
  if (!text) return null;

  if (cartItemCount === 0 && EMPTY_CART_EDIT_REGEX.test(text)) {
    return "Your cart is empty — which dish would you like me to add?";
  }

  if (VAGUE_REQUEST_REGEX.test(text)) {
    return "What cuisine, dish, spice level, or budget are you in the mood for?";
  }

  return null;
}
