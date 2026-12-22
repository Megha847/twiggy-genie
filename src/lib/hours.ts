export function isOpenHoursCheckEnabled(): boolean {
  return (process.env.CHECK_OPEN_HOURS ?? "false").trim().toLowerCase() === "true";
}

function parseMinutes(hhmm: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(hhmm.trim());
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return h * 60 + m;
}

/**
 * Returns minutes since midnight (0..1439) in IST (Asia/Kolkata, UTC+5:30).
 */
export function getIstMinutesSinceMidnight(date: Date = new Date()): number {
  const istMs = date.getTime() + 5.5 * 60 * 60 * 1000;
  const istDate = new Date(istMs);
  return istDate.getUTCHours() * 60 + istDate.getUTCMinutes();
}

/**
 * Checks whether a "HH:MM-HH:MM" schedule is open at the given instant in IST.
 * Supports overnight windows such as "18:00-02:00".
 */
export function isWithinOpenHoursIst(
  openHours: string,
  date: Date = new Date()
): boolean {
  const parts = openHours.split("-");
  if (parts.length !== 2) return true;
  const start = parseMinutes(parts[0] ?? "");
  const end = parseMinutes(parts[1] ?? "");
  if (start == null || end == null) return true;
  if (start === end) return true; // 24-hour window

  const nowMinutes = getIstMinutesSinceMidnight(date);
  if (start < end) {
    return nowMinutes >= start && nowMinutes < end;
  }
  // Overnight window (e.g. 18:00-02:00)
  return nowMinutes >= start || nowMinutes < end;
}

export function checkRestaurantOpen(
  restaurant: { isOpen: boolean; openHours: string },
  options: { now?: Date; enforceOpenHours?: boolean } = {}
): { open: true } | { open: false; reason: string } {
  if (!restaurant.isOpen) {
    return { open: false, reason: "Restaurant is currently closed." };
  }

  const enforce = options.enforceOpenHours ?? isOpenHoursCheckEnabled();
  if (enforce && !isWithinOpenHoursIst(restaurant.openHours, options.now)) {
    return {
      open: false,
      reason: `Restaurant is outside open hours (${restaurant.openHours} IST).`,
    };
  }

  return { open: true };
}
