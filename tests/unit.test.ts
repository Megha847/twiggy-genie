import { describe, expect, it } from "vitest";
import { normalizeAllergen, normalizeAllergens } from "@/lib/allergens";
import { generateToken, hashPassword, hashToken, verifyPassword } from "@/lib/auth";
import { DEFAULT_LLM_MODEL, getLlmConfig } from "@/lib/constants";
import { AppError } from "@/lib/errors";

describe("allergen normalization", () => {
  it("normalizes common synonyms to canonical allergen ids", () => {
    expect(normalizeAllergen("milk")).toBe("dairy");
    expect(normalizeAllergen("Paneer")).toBe("dairy");
    expect(normalizeAllergen("nuts")).toBe("tree_nut");
    expect(normalizeAllergen("Cashews")).toBe("tree_nut");
    expect(normalizeAllergen("peanuts")).toBe("peanut");
    expect(normalizeAllergen("prawns")).toBe("shellfish");
    expect(normalizeAllergen("shrimp")).toBe("shellfish");
    expect(normalizeAllergen("wheat")).toBe("gluten");
    expect(normalizeAllergen("soya")).toBe("soy");
    expect(normalizeAllergen("eggs")).toBe("egg");
  });

  it("deduplicates normalized lists", () => {
    expect(normalizeAllergens(["milk", "dairy", "nuts", "almond"])).toEqual([
      "dairy",
      "tree_nut",
    ]);
  });

  it("rejects unknown allergens with a structured AppError", () => {
    expect(() => normalizeAllergen("cilantro")).toThrowError(AppError);
    try {
      normalizeAllergen("cilantro");
    } catch (err) {
      const appErr = err as AppError;
      expect(appErr.code).toBe("INVALID_ALLERGEN");
      expect(appErr.status).toBe(400);
      expect(appErr.nextStep.length).toBeGreaterThan(0);
    }
  });
});

describe("password and token crypto", () => {
  it("hashes and verifies passwords with random salt", async () => {
    const h1 = await hashPassword("super-secret-123");
    const h2 = await hashPassword("super-secret-123");
    expect(h1).not.toBe(h2);
    expect(h1.startsWith("scrypt$")).toBe(true);
    expect(await verifyPassword("super-secret-123", h1)).toBe(true);
    expect(await verifyPassword("wrong-password", h1)).toBe(false);
  });

  it("generates distinct opaque tokens and deterministic SHA-256 hashes", () => {
    const t1 = generateToken("twk");
    const t2 = generateToken("twk");
    expect(t1).not.toBe(t2);
    expect(t1.startsWith("twk_")).toBe(true);
    const hash = hashToken(t1);
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    expect(hash).not.toContain(t1);
  });
});

describe("LLM defaults", () => {
  it("defaults to gemini and gemini-3.5-flash-lite when env vars are unset", () => {
    const prevProvider = process.env.LLM_PROVIDER;
    const prevModel = process.env.LLM_MODEL;
    delete process.env.LLM_PROVIDER;
    delete process.env.LLM_MODEL;
    try {
      expect(DEFAULT_LLM_MODEL).toBe("gemini-3.5-flash-lite");
      expect(getLlmConfig()).toEqual({
        provider: "gemini",
        model: "gemini-3.5-flash-lite",
      });
    } finally {
      if (prevProvider !== undefined) process.env.LLM_PROVIDER = prevProvider;
      if (prevModel !== undefined) process.env.LLM_MODEL = prevModel;
    }
  });
});
