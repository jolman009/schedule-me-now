/** Still clocked in this long after the shift ended: probably a forgotten clock-out. */
export const FORGOT_AFTER_SHIFT_MS = 60 * 60_000;
/** Still clocked in this long with no shift: probably a forgotten clock-out. */
export const FORGOT_NO_SHIFT_MS = 14 * 60 * 60_000;

type When = Date | string;
const ms = (d: When) => (typeof d === 'string' ? Date.parse(d) : d.getTime());

/**
 * Still clocked in an hour after the shift ended, or 14 hours with no shift: probably a
 * forgotten clock-out. Used by the Time punches page and the Needs attention list.
 */
export function looksForgotten(
  s: { open: boolean; clockInAt: When; shift: { endUtc: When } | null },
  now: number = Date.now(),
): boolean {
  if (!s.open) return false;
  if (s.shift) return now - ms(s.shift.endUtc) > FORGOT_AFTER_SHIFT_MS;
  return now - ms(s.clockInAt) > FORGOT_NO_SHIFT_MS;
}
