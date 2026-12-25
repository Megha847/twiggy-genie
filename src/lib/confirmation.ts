import { couponDiscount, couponFingerprint, fingerprintCoupon } from "./coupons";

export type ReplyClassification = "confirm" | "cancel" | "edit_or_other";

// Any of these tokens inside a message means the user is modifying, questioning,
// negating, or deferring — NOT giving an unconditional confirmation.
const DISQUALIFYING_PATTERNS: RegExp[] = [
  /\?/,
  /\b(but|however|though|although|except|instead|unless|otherwise|actually|wait|hold\s+on|hang\s+on|maybe|perhaps|probably|not\s+yet|later|first|before|after|lekin|par|magar|ruko|ek\s+minute|pehle|baad\s+mein)\b/i,
  /\b(add|also|plus|extra|more|less|remove|delete|drop|take\s+off|swap|change|replace|switch|modify|edit|update|reduce|increase|double|triple|make\s+it|without|no\s+|dont|don't|do\s+not|cannot|can't|won't|wouldn't|shouldn't|bina|hata|badal|aur\s+|kam\s+|zyada|nahi|mat)\b/i,
];

const CANCEL_PATTERNS: RegExp[] = [
  /^(no|nope|nah|nahi|nahin)([\s,]+(rehne\s*do|mat\s+karo|cancel|cancel\s+kar\s*do|thanks|thank\s+you))?[\s.!]*$/i,
  /^(mat\s+karo|cancel\s+kar\s*do|rehne\s*do|no\s+thanks|no\s+thank\s+you|cancel|cancel\s+it|cancel\s+order|cancel\s+(the|my|that)\s+order|stop|abort|never\s*mind|forget\s+it|don'?t\s+place(\s+it)?|do\s+not\s+place(\s+it)?|skip\s+it)[\s.!]*$/i,
];

const CLEAR_CONFIRM_PATTERNS: RegExp[] = [
  /^(yes|yep|yeah|yup|haan|ha|haa|ji|ji\s+haan|theek\s+hai|thik\s+hai|sahi\s+hai|sure|ok|okay|k|confirm|confirmed|approve|approved|go\s+ahead|proceed|do\s+it|place\s+it|place\s+order|place\s+the\s+order|order\s+it|order\s+now|order\s+kar\s*do|confirm\s+kar\s*do|kar\s*do|confirm\s+order|confirm\s+the\s+order|confirm\s+it|sounds\s+good|looks\s+good|that'?s\s+good|perfect|great|fine|done|send\s+it|book\s+it)([\s,]+(please|thanks|thank\s+you|confirm|confirm\s+it|confirm\s+order|confirm\s+the\s+order|go\s+ahead|proceed|place\s+it|place\s+order|place\s+the\s+order|order\s+it|order\s+now|order\s+kar\s*do|confirm\s+kar\s*do|kar\s*do|do\s+it|bro|yaar|bhai|genie))*[\s.!]*$/i,
  /^(looks\s+good|sounds\s+good|that'?s\s+fine|all\s+good)[\s,]+(confirm|place\s+it|place\s+order|place\s+the\s+order|go\s+ahead|proceed|order\s+it)[\s.!]*$/i,
  /^(yes|yep|yeah|haan|sure|ok|okay)[\s,]+i\s+(confirm|approve|acknowledge)(\s+(the\s+order|it|this\s+order))?[\s.!]*$/i,
  /^i\s+(confirm|approve)(\s+(the\s+order|it|this\s+order))?[\s.!]*$/i,
];

/**
 * Strictly classifies a user's reply to an active order preview.
 * Phrases like "yes, but add a coke" or "yes make it two" return "edit_or_other",
 * NEVER "confirm".
 */
export function classifyConfirmationReply(rawText: string): ReplyClassification {
  const text = rawText.trim().replace(/\s+/g, " ");
  if (!text) return "edit_or_other";

  for (const pattern of CANCEL_PATTERNS) {
    if (pattern.test(text)) {
      return "cancel";
    }
  }

  // Reject anything containing edit/negation/question words before checking affirms.
  for (const disqualifier of DISQUALIFYING_PATTERNS) {
    if (disqualifier.test(text)) {
      return "edit_or_other";
    }
  }

  // Guard against stray digits or extra words ("yes 2", "yes coke").
  for (const pattern of CLEAR_CONFIRM_PATTERNS) {
    if (pattern.test(text)) {
      return "confirm";
    }
  }

  return "edit_or_other";
}

export interface PreviewValidationTarget {
  id: string;
  cartHash: string;
  totalAmount: number;
  restaurantId: string;
  expiresAt: Date;
  usedAt: Date | null;
  dismissedAt: Date | null;
}

export interface CurrentCartSnapshot {
  restaurantId: string | null;
  totalAmount: number;
  cartHash: string | null;
  itemCount: number;
}

export function isPreviewStillValid(
  preview: PreviewValidationTarget | null | undefined,
  cart: CurrentCartSnapshot,
  now: Date = new Date()
): { valid: true } | { valid: false; reason: string } {
  if (!preview) {
    return { valid: false, reason: "No active order preview exists." };
  }
  if (preview.dismissedAt) {
    return { valid: false, reason: "That preview was cancelled." };
  }
  if (preview.usedAt) {
    return { valid: false, reason: "That preview was already used." };
  }
  if (preview.expiresAt.getTime() <= now.getTime()) {
    return { valid: false, reason: "That preview expired (older than 10 minutes)." };
  }
  if (!cart.restaurantId || cart.itemCount === 0 || !cart.cartHash) {
    return { valid: false, reason: "Your cart is currently empty." };
  }
  if (
    preview.restaurantId !== cart.restaurantId ||
    preview.totalAmount !== cart.totalAmount - couponDiscount(fingerprintCoupon(preview.cartHash), cart.totalAmount) ||
    preview.cartHash !== couponFingerprint(cart.cartHash, fingerprintCoupon(preview.cartHash))
  ) {
    return {
      valid: false,
      reason: "Your cart changed after the preview was created.",
    };
  }
  return { valid: true };
}
