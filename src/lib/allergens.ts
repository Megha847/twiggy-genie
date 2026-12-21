import { ALLERGENS, type Allergen } from "./constants";
import { AppError } from "./errors";

const ALLERGEN_SYNONYMS: Record<string, Allergen> = {
  // dairy
  dairy: "dairy",
  milk: "dairy",
  lactose: "dairy",
  cheese: "dairy",
  paneer: "dairy",
  butter: "dairy",
  ghee: "dairy",
  cream: "dairy",
  curd: "dairy",
  yogurt: "dairy",
  yoghurt: "dairy",
  // gluten
  gluten: "gluten",
  wheat: "gluten",
  maida: "gluten",
  barley: "gluten",
  rye: "gluten",
  // soy
  soy: "soy",
  soya: "soy",
  soybean: "soy",
  soybeans: "soy",
  "soy sauce": "soy",
  tofu: "soy",
  // peanut
  peanut: "peanut",
  peanuts: "peanut",
  groundnut: "peanut",
  groundnuts: "peanut",
  // tree_nut
  tree_nut: "tree_nut",
  "tree nut": "tree_nut",
  "tree nuts": "tree_nut",
  treenut: "tree_nut",
  treenuts: "tree_nut",
  nut: "tree_nut",
  nuts: "tree_nut",
  almond: "tree_nut",
  almonds: "tree_nut",
  cashew: "tree_nut",
  cashews: "tree_nut",
  kaju: "tree_nut",
  walnut: "tree_nut",
  walnuts: "tree_nut",
  pistachio: "tree_nut",
  pistachios: "tree_nut",
  pista: "tree_nut",
  hazelnut: "tree_nut",
  hazelnuts: "tree_nut",
  pecan: "tree_nut",
  pecans: "tree_nut",
  // egg
  egg: "egg",
  eggs: "egg",
  anda: "egg",
  // shellfish
  shellfish: "shellfish",
  "shell fish": "shellfish",
  prawn: "shellfish",
  prawns: "shellfish",
  shrimp: "shellfish",
  shrimps: "shellfish",
  crab: "shellfish",
  crabs: "shellfish",
  lobster: "shellfish",
  lobsters: "shellfish",
  oyster: "shellfish",
  oysters: "shellfish",
  mussel: "shellfish",
  mussels: "shellfish",
  clam: "shellfish",
  clams: "shellfish",
  scallop: "shellfish",
  scallops: "shellfish",
  squid: "shellfish",
};

/**
 * Normalizes a user-supplied allergen string (e.g. "milk" -> "dairy", "prawns" -> "shellfish").
 * Throws a structured AppError for unknown values instead of silently ignoring them.
 */
export function normalizeAllergen(raw: string): Allergen {
  const cleaned = raw.trim().toLowerCase().replaceAll("-", " ").replace(/\s+/g, " ");
  const direct = ALLERGEN_SYNONYMS[cleaned] ?? ALLERGEN_SYNONYMS[cleaned.replaceAll(" ", "_")];
  if (!direct) {
    throw new AppError(
      "INVALID_ALLERGEN",
      `Unknown allergen: "${raw}".`,
      `Use one of the supported allergens: ${ALLERGENS.join(", ")} (or common synonyms like milk, nuts, prawns).`,
      400
    );
  }
  return direct;
}

/**
 * Normalizes and deduplicates a list of allergen strings.
 */
export function normalizeAllergens(list: string[]): Allergen[] {
  const seen = new Set<Allergen>();
  for (const item of list) {
    seen.add(normalizeAllergen(item));
  }
  return Array.from(seen);
}
