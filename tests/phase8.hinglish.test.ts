import { describe, expect, it } from "vitest";
import { classifyConfirmationReply } from "@/lib/confirmation";
import {
  extractConstraintsFromMessage,
  getClarifyingQuestionIfNeeded,
  isHinglishMessage,
} from "@/lib/intent-constraints";

describe("Hinglish constraint extraction & detection", () => {
  it("extracts diet, allergens, budget, ETA, and spice from Hinglish", () => {
    const c1 = extractConstraintsFromMessage(
      "kuch spicy veg chahiye 300 se kam mein, no peanuts"
    );
    expect(c1.diet).toBe("veg");
    expect(c1.excludeAllergens).toEqual(["peanut"]);
    expect(c1.maxTotal).toBe(300);
    expect(isHinglishMessage("kuch spicy veg chahiye 300 se kam mein, no peanuts")).toBe(true);

    const c2 = extractConstraintsFromMessage(
      "shakahari khaana bina doodh aur moongfali ke, 350 tak, 30 min mein"
    );
    expect(c2.diet).toBe("veg");
    expect(c2.excludeAllergens).toEqual(["dairy", "peanut"]);
    expect(c2.maxTotal).toBe(350);
    expect(c2.maxEtaMinutes).toBe(30);

    const c3 = extractConstraintsFromMessage(
      "jain lunch chahiye, teekha nahi, 250 ke andar"
    );
    expect(c3.diet).toBe("jain");
    expect(c3.maxSpice).toBe(1);
    expect(c3.maxTotal).toBe(250);

    const c4 = extractConstraintsFromMessage("doodh se allergy hai, kam teekha khana");
    expect(c4.excludeAllergens).toEqual(["dairy"]);
    expect(c4.maxSpice).toBe(2);

    const c5 = extractConstraintsFromMessage("bina jhinga kuch order kar do, 400 tak");
    expect(c5.excludeAllergens).toEqual(["shellfish"]);
    expect(c5.maxTotal).toBe(400);
  });

  it("handles Hinglish trailing negations like 'peanut nahi chahiye'", () => {
    const c = extractConstraintsFromMessage("veg biryani chahiye, peanut nahi chahiye");
    expect(c.diet).toBe("veg");
    expect(c.excludeAllergens).toEqual(["peanut"]);
  });

  it("handles Hinglish vague requests and empty-cart edits in Hinglish", () => {
    expect(getClarifyingQuestionIfNeeded("kuch accha", 0)).toContain("?");
    expect(getClarifyingQuestionIfNeeded("do kar do", 0)).toContain("?");
    expect(getClarifyingQuestionIfNeeded("do kar do", 1)).toBeNull();
  });

  it("classifies Hinglish confirm, cancel, and 'haan lekin...' edit replies", () => {
    expect(classifyConfirmationReply("haan confirm kar do")).toBe("confirm");
    expect(classifyConfirmationReply("theek hai order kar do")).toBe("confirm");
    expect(classifyConfirmationReply("nahi rehne do")).toBe("cancel");
    expect(classifyConfirmationReply("haan lekin ek coke add kar do")).toBe("edit_or_other");
    expect(classifyConfirmationReply("haan par do kar do")).toBe("edit_or_other");
  });
});
