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
  { pattern: /\b(peanut|groundnut|moongfali)[\s-]*free\b/i, canonical: "peanut" },
  { pattern: /\b(nut|tree[\s-]?nut)[\s-]*free\b/i, canonical: "tree_nut" },
  { pattern: /\b(dairy|milk|lactose|doodh)[\s-]*free\b/i, canonical: "dairy" },
  { pattern: /\b(gluten|wheat|gehu)[\s-]*free\b/i, canonical: "gluten" },
  { pattern: /\b(soy|soya)[\s-]*free\b/i, canonical: "soy" },
  { pattern: /\b(egg|anda)[\s-]*free\b/i, canonical: "egg" },
  { pattern: /\b(shellfish|prawn|shrimp|jhinga)[\s-]*free\b/i, canonical: "shellfish" },
];

const CLAUSE_ALLERGEN_WORDS: Array<{ pattern: RegExp; canonical: Allergen }> = [
  { pattern: /\b(peanuts?|groundnuts?|moongfali|mungfali|singdana)\b/i, canonical: "peanut" },
  { pattern: /\b(tree[\s-]?nuts?|nuts?|almonds?|badam|cashews?|kaju|walnuts?|akhrot|pistachios?|pista|hazelnuts?)\b/i, canonical: "tree_nut" },
  { pattern: /\b(dairy|milk|doodh|dudh|lactose|cheese|butter|makkhan|ghee|cream|malai|curd|dahi|yogurt|paneer)\b/i, canonical: "dairy" },
  { pattern: /\b(gluten|wheat|gehu|gehun|maida|atta|barley|rye)\b/i, canonical: "gluten" },
  { pattern: /\b(soy|soya|soybeans?|soy\s+sauce|tofu)\b/i, canonical: "soy" },
  { pattern: /\b(eggs?|anda|ande|anday)\b/i, canonical: "egg" },
  { pattern: /\b(shellfish|prawns?|jhinga|jhinge|shrimps?|crabs?|kekda|lobsters?|oysters?|mussels?|clams?|scallops?|squid)\b/i, canonical: "shellfish" },
];

const NEGATION_CLAUSE_REGEX =
  /\b(?:no|without|avoid|bina|bagair|chhod\s*kar|mat\s+daalna|nahi\s+chahiye|free\s+of|allergic\s+to|allergy\s+to|se\s+allergy|can'?t\s+eat|cannot\s+eat|don'?t\s+eat)\s+([^.;!?]+?)(?=\b(?:under|below|within|less\s+than|at\s+most|max|budget|in\s+\d+|se\s+kam|ke\s+andar|tak|mein|me|i\s+am|i'm|main|but|lekin|par|please|plz|with)\b|[.;!?]|$)/gi;

// Trailing Hinglish negation like "moongfali bina" / "peanut nahi chahiye" / "doodh se allergy"
const TRAILING_HINGLISH_NEGATION_REGEX =
  /\b([a-z][a-z\s]{1,35}?)\s+(?:nahi\s+chahiye|nahi|mat|ke\s+bina|bina|se\s+allergy|allergy\s+hai)\b/gi;

/**
 * Detects whether a message uses Hinglish phrasing so Genie mirrors the user's language.
 */
export function isHinglishMessage(text: string): boolean {
  if (/\b(in|use|reply in|respond in|speak)\s+english\b/i.test(text)) return false;
  // Require clear Hindi phrasing. Food names and common English words alone do not count.
  return /\b(chahiye|shakahari|teekha|tikha|nahi|kar\s*do|de\s*do|batao|banao|khilao|mangwao|lekin|mera|meri|kahan|hoon)\b|\b(bina\s+(doodh|moongfali|anda)|se\s+kam|ke\s+andar|mein\s+chahiye|order\s+kar)\b/i.test(text);
}

/**
 * Extracts explicit tightening-only limits stated in a user's message (English & Hinglish)
 * so code persists them server-side (never relying solely on the LLM to remember them).
 */
export function extractConstraintsFromMessage(text: string): ExtractedConstraints {
  const result: ExtractedConstraints = { excludeAllergens: [] };
  const lower = text.toLowerCase();

  // Diet (English + Hinglish: shakahari, pure veg, veg only, jain)
  const hasNonVeg = /\bnon[\s-]?veg\b/.test(lower);
  if (/\bjain\b/.test(lower)) {
    result.diet = "jain";
  } else if (
    !hasNonVeg &&
    (/\b(shakahari|sakahari|vegetarian|pure\s+veg|veg\s+only|sirf\s+veg)\b/.test(lower) ||
      /\b(i\s+am|i'm|main|mein)\s+veg\b/.test(lower) ||
      /\bveg\s+(?:[a-z]+\s+){0,2}(chahiye|khana|khaana|dish|meal|lunch|dinner|food)\b/.test(lower))
  ) {
    result.diet = "veg";
  } else if (/\beggetarian\b/.test(lower)) {
    result.diet = "eggetarian";
  }

  // Allergens: handle "X-free", English/Hinglish prefix negations ("no/bina X"),
  // and trailing Hinglish negations ("moongfali nahi chahiye", "doodh se allergy").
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
  for (const match of text.matchAll(TRAILING_HINGLISH_NEGATION_REGEX)) {
    const clause = match[1] ?? "";
    for (const { pattern, canonical } of CLAUSE_ALLERGEN_WORDS) {
      if (pattern.test(clause)) {
        allergenSet.add(normalizeAllergen(canonical));
      }
    }
  }
  result.excludeAllergens = Array.from(allergenSet).sort();

  // Hard budget cap (English + Hinglish: "300 se kam", "250 tak", "300 ke andar", "300 mein")
  const engBudgetMatch =
    /\b(?:under|below|less\s+than|at\s+most|max(?:imum)?|within|up\s+to|budget\s+of)\s*(?:₹|rs\.?|inr)?\s*(\d{2,5})\b(?!\s*(?:min|mins|minutes?|minute)\b)/i.exec(
      text
    );
  const hinBudgetMatch =
    /(?:₹|rs\.?|inr)?\s*(\d{2,5})\s*(?:rupaye|rupees|rs\.?)?\s*(?:se\s+kam|ke\s+andar|ke\s+neeche|ke\s+niche|tak|mein|me|bheetar)\b/i.exec(
      text
    );
  const rawBudget = engBudgetMatch?.[1] ?? hinBudgetMatch?.[1];
  if (rawBudget) {
    const val = Number(rawBudget);
    if (Number.isInteger(val) && val >= 20 && val <= 100000) {
      result.maxTotal = val;
    }
  }

  // ETA cap (English + Hinglish: "30 min mein", "25 minutes ke andar", "30 min tak")
  const engEtaMatch =
    /\b(?:in|under|within|below|less\s+than|at\s+most)\s+(\d{1,3})\s*(?:min|mins|minutes?|minute)\b/i.exec(
      text
    );
  const hinEtaMatch =
    /\b(\d{1,3})\s*(?:min|mins|minutes?|minute)\s*(?:mein|me|ke\s+andar|se\s+kam|tak)\b/i.exec(
      text
    );
  const rawEta = engEtaMatch?.[1] ?? hinEtaMatch?.[1];
  if (rawEta) {
    const val = Number(rawEta);
    if (Number.isInteger(val) && val >= 5 && val <= 180) {
      result.maxEtaMinutes = val;
    }
  }

  // Spice cap (English + Hinglish: "teekha nahi", "bina mirch", "halka", "kam teekha")
  if (
    /\b(not\s+spicy|zero\s+spice|no\s+spice|non[\s-]*spicy|bina\s+mirch|bilkul\s+teekha\s+nahi|teekha\s+nahi|tikha\s+nahi)\b/i.test(
      text
    )
  ) {
    result.maxSpice = 1;
  } else if (
    /\b(mild|light\s+spice|low\s+spice|kam\s+teekha|kam\s+tikha|halka\s+spicy|thoda\s+kam\s+spicy|halka\s+masala)\b/i.test(
      text
    )
  ) {
    result.maxSpice = 2;
  }

  return result;
}

const VAGUE_REQUEST_REGEX =
  /^(something\s+nice|something\s+good|anything\s+nice|anything\s+good|surprise\s+me|order\s+something|order\s+something\s+nice|order\s+food|get\s+me\s+food|i'?m\s+hungry|feed\s+me|whatever|anything|recommend\s+something|suggest\s+something|dunno|not\s+sure|kuch\s+accha|kuch\s+achha|kuch\s+badhiya|kuch\s+bhi|kuch\s+bhi\s+chahiye|kuch\s+khila\s*do|bhook\s+lagi\s+hai|bhookh\s+lagi\s+hai)[\s.!?]*$/i;

const EMPTY_CART_EDIT_REGEX =
  /^(make\s+it\s+(two|three|four|2|3|4)|double\s+it|add\s+one\s+more|one\s+more|remove\s+that|remove\s+it|swap\s+that|swap\s+it|cancel\s+that|do\s+kar\s*do|2\s+kar\s*do|double\s+kar\s*do|hata\s*do|badal\s*do)[\s.!?]*$/i;

/**
 * Detects requests that are too ambiguous to add items safely without asking
 * ONE clarifying question first (e.g. "something nice", "kuch accha", or "make it two" on an empty cart).
 */
export function getClarifyingQuestionIfNeeded(
  rawText: string,
  cartItemCount: number
): string | null {
  const text = rawText.trim().replace(/\s+/g, " ");
  if (!text) return null;

  const hinglish = isHinglishMessage(text);

  if (cartItemCount === 0 && EMPTY_CART_EDIT_REGEX.test(text)) {
    return hinglish
      ? "Aapka cart abhi khaali hai — kaunsi dish add karun?"
      : "Your cart is empty — which dish would you like me to add?";
  }

  if (VAGUE_REQUEST_REGEX.test(text)) {
    return hinglish
      ? "Aaj kya khane ka mann hai — koi specific cuisine, spice level, ya budget bataiye?"
      : "What cuisine, dish, spice level, or budget are you in the mood for?";
  }

  return null;
}
