export const SUPPORTED_VOICE_LANGS = ["en-IN", "hi-IN"] as const;
export type VoiceLang = (typeof SUPPORTED_VOICE_LANGS)[number];

export interface MinimalSpeechRecognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  abort?: () => void;
  onresult: ((event: { results: ArrayLike<{ isFinal?: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
}

export type SpeechRecognitionCtor = new () => MinimalSpeechRecognition;

interface BrowserLike {
  SpeechRecognition?: SpeechRecognitionCtor;
  webkitSpeechRecognition?: SpeechRecognitionCtor;
  speechSynthesis?: unknown;
}

export function getSpeechRecognitionCtor(
  win: BrowserLike | undefined
): SpeechRecognitionCtor | null {
  if (!win) return null;
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

export function isSpeechSynthesisSupported(win: BrowserLike | undefined): boolean {
  return Boolean(win && win.speechSynthesis);
}

export function normalizeVoiceLang(lang: string): VoiceLang {
  return lang === "hi-IN" ? "hi-IN" : "en-IN";
}

/**
 * Combines a recognized speech transcript into the chat input box text.
 * Voice input ONLY populates the text input — it never bypasses text send
 * or confirmation checks (so a spoken "yes" goes through classifyConfirmationReply).
 */
export function applyVoiceTranscript(currentInput: string, transcript: string): string {
  const clean = transcript.trim().replace(/\s+/g, " ");
  if (!clean) return currentInput;
  const existing = currentInput.trim();
  if (!existing) return clean;
  return `${existing} ${clean}`;
}

/**
 * Strips markdown formatting and converts ₹ so speechSynthesis reads replies naturally.
 * Restaurant descriptions are never present in assistant replies (blocked server-side).
 */
export function cleanTextForSpeech(rawText: string, maxChars = 480): string {
  let text = rawText
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^[-*]\s+/gm, "")
    .replace(/^\d+\.\s+/gm, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/₹\s*(\d+)/g, "rupees $1")
    .replace(/\bD\d{4}\b/g, "")
    .replace(/\bR\d{3}\b/g, "")
    .replace(/\s+/g, " ")
    .trim();

  if (text.length > maxChars) {
    const cut = text.lastIndexOf(" ", maxChars);
    text = (cut > 0 ? text.slice(0, cut) : text.slice(0, maxChars)).trim() + "...";
  }

  return text;
}

export function friendlyVoiceError(code: string): string {
  switch (code) {
    case "not-allowed":
    case "service-not-allowed":
      return "Microphone permission denied. Please allow mic access in your browser settings.";
    case "no-speech":
      return "No speech detected — tap the mic and try again.";
    case "audio-capture":
      return "No microphone found on this device.";
    case "network":
      return "Voice recognition network error — please type your message or retry.";
    default:
      return "Voice input stopped unexpectedly. Please type or try again.";
  }
}
