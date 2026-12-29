// The database's clock. Sales end by it, and the clock of a phone can be wrong.
let skew = 0;
const heard = new Set<() => void>();

export const serverNow = () => Date.now() + skew;
/** The time that came with an answer. It is late by the way back, so small differences are left alone. */
export function setServerTime(iso: string | undefined) {
  const off = iso ? Date.parse(iso) - Date.now() : NaN;
  if (Number.isNaN(off)) return;
  const next = Math.abs(off) < 5000 ? 0 : off;
  if (Math.abs(next - skew) < 5000) return;
  skew = next;
  heard.forEach((f) => f());
}
/** Called when the clock is set right. */
export const onClock = (f: () => void) => { heard.add(f); return () => { heard.delete(f); }; };
