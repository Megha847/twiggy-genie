import { describe, expect, it } from "vitest";
import { classifyConfirmationReply } from "@/lib/confirmation";
import {
  applyVoiceTranscript,
  cleanTextForSpeech,
  friendlyVoiceError,
  getSpeechRecognitionCtor,
  isSpeechSynthesisSupported,
  normalizeVoiceLang,
} from "@/lib/voice";

describe("voice helpers (Phase 8.4)", () => {
  it("detects SpeechRecognition / webkitSpeechRecognition and returns null when unsupported", () => {
    const FakeCtor = function () {} as unknown as new () => never;
    expect(getSpeechRecognitionCtor(undefined)).toBeNull();
    expect(getSpeechRecognitionCtor({})).toBeNull();
    expect(getSpeechRecognitionCtor({ SpeechRecognition: FakeCtor })).toBe(FakeCtor);
    expect(getSpeechRecognitionCtor({ webkitSpeechRecognition: FakeCtor })).toBe(FakeCtor);

    expect(isSpeechSynthesisSupported(undefined)).toBe(false);
    expect(isSpeechSynthesisSupported({})).toBe(false);
    expect(isSpeechSynthesisSupported({ speechSynthesis: {} })).toBe(true);
  });

  it("normalizes supported voice languages to en-IN or hi-IN", () => {
    expect(normalizeVoiceLang("hi-IN")).toBe("hi-IN");
    expect(normalizeVoiceLang("en-IN")).toBe("en-IN");
    expect(normalizeVoiceLang("fr-FR")).toBe("en-IN");
  });

  it("fills the message box safely and leaves confirmation rules unchanged", () => {
    expect(applyVoiceTranscript("", "  spicy veg under 300 ")).toBe("spicy veg under 300");
    expect(applyVoiceTranscript("no peanuts", "under 250")).toBe("no peanuts under 250");
    expect(applyVoiceTranscript("existing text", "   ")).toBe("existing text");

    // Spoken confirmation text must pass through the exact same classifyConfirmationReply check.
    const spokenYes = applyVoiceTranscript("", "yes");
    expect(classifyConfirmationReply(spokenYes)).toBe("confirm");

    const spokenYesBut = applyVoiceTranscript("", "yes, but add a coke");
    expect(classifyConfirmationReply(spokenYesBut)).toBe("edit_or_other");

    const spokenHinglishYes = applyVoiceTranscript("", "haan confirm kar do");
    expect(classifyConfirmationReply(spokenHinglishYes)).toBe("confirm");

    const spokenHinglishEdit = applyVoiceTranscript("", "haan lekin do kar do");
    expect(classifyConfirmationReply(spokenHinglishEdit)).toBe("edit_or_other");
  });

  it("cleans markdown, converts ₹, strips internal IDs, and caps length for speechSynthesis", () => {
    const cleaned = cleanTextForSpeech(
      "**Live update:** Added `Mysore Masala Dosa` (D0001) from Sweet Corner (R085) for ₹272.\n- Confirm?"
    );
    expect(cleaned).not.toContain("**");
    expect(cleaned).not.toContain("`");
    expect(cleaned).not.toContain("D0001");
    expect(cleaned).not.toContain("R085");
    expect(cleaned).toContain("rupees 272");
    expect(cleaned).toContain("Mysore Masala Dosa");

    const long = cleanTextForSpeech("word ".repeat(200), 80);
    expect(long.length).toBeLessThanOrEqual(84);
    expect(long.endsWith("...")).toBe(true);
  });

  it("maps browser speech errors to friendly plain-English messages", () => {
    expect(friendlyVoiceError("not-allowed")).toMatch(/permission/i);
    expect(friendlyVoiceError("no-speech")).toMatch(/no speech/i);
    expect(friendlyVoiceError("audio-capture")).toMatch(/no microphone/i);
    expect(friendlyVoiceError("unknown-err")).toMatch(/type/i);
  });
});
