export function couponDiscount(code: string | undefined, subtotal: number): number {
  return code === "TWIGGY10" && subtotal >= 199 ? Math.min(100, Math.floor(subtotal * 0.1)) : 0;
}

export function normalizeCoupon(value: string) {
  return value.trim().toUpperCase();
}

// Keep the promotion in the existing preview fingerprint so older previews remain valid.
export function couponFingerprint(hash: string, code?: string) {
  return code === "TWIGGY10" ? `promo:TWIGGY10:${hash}` : hash;
}

export function fingerprintCoupon(hash: string) {
  return hash.startsWith("promo:TWIGGY10:") ? "TWIGGY10" : undefined;
}
