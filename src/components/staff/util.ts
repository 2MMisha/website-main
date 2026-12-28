import { useEffect } from 'preact/hooks';

export function load<V>(key: string, fallback: V): V {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : (JSON.parse(v) as V);
  } catch {
    return fallback;
  }
}
export function save(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // private mode or full storage: the page still works, it just forgets
  }
}

export class NoAnswer extends Error {}
const NETWORK = /fetch|network|load failed|abort|timeout|timed out|connection/i;
export const isOffline = (e: unknown) => e instanceof NoAnswer || (typeof navigator !== 'undefined' && !navigator.onLine) || NETWORK.test(String((e as Error)?.message ?? e));

/** Rejects with NoAnswer when the database stays silent. The request itself goes on. */
export function within<V>(promise: Promise<V>, ms = 8000): Promise<V> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new NoAnswer('timeout')), ms);
    promise.then(
      (v) => (clearTimeout(timer), resolve(v)),
      (e) => (clearTimeout(timer), reject(e)),
    );
  });
}

// ---------- Sound and vibration ----------
export type Feel = 'ok' | 'warn' | 'bad';
let audio: AudioContext | undefined;
/** Browsers allow sound only after a touch: call from one. */
export function unlockSound() {
  try {
    audio ??= new AudioContext();
    if (audio.state === 'suspended') void audio.resume();
  } catch {
    audio = undefined;
  }
}
// [frequency, start, length] in seconds
const TUNES: Record<Feel, [number, number, number][]> = {
  ok: [[880, 0, 0.1], [1320, 0.12, 0.18]],
  warn: [[620, 0, 0.18], [620, 0.28, 0.18]],
  bad: [[220, 0, 0.25], [180, 0.3, 0.25], [150, 0.6, 0.35]],
};
const BUZZ: Record<Feel, number[]> = { ok: [120], warn: [200, 120, 200], bad: [400, 120, 400, 120, 400] };
export function feel(kind: Feel, sound: boolean) {
  try {
    navigator.vibrate?.(BUZZ[kind]);
  } catch {
    // not supported
  }
  if (!sound || !audio || audio.state !== 'running') return;
  for (const [freq, at, len] of TUNES[kind]) {
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = 'square';
    osc.frequency.value = freq;
    const t = audio.currentTime + at;
    gain.gain.setValueAtTime(0.25, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + len);
    osc.connect(gain).connect(audio.destination);
    osc.start(t);
    osc.stop(t + len);
  }
}

/** Keeps the screen on while mounted. */
export function useWakeLock() {
  useEffect(() => {
    let lock: WakeLockSentinel | undefined;
    let gone = false;
    const take = async () => {
      if (document.visibilityState !== 'visible' || (lock && !lock.released)) return;
      try {
        const l = await navigator.wakeLock?.request('screen');
        if (gone) void l?.release();
        else lock = l;
      } catch {
        // low battery or unsupported
      }
    };
    void take();
    document.addEventListener('visibilitychange', take);
    document.addEventListener('pointerdown', take);
    return () => {
      gone = true;
      document.removeEventListener('visibilitychange', take);
      document.removeEventListener('pointerdown', take);
      void lock?.release().catch(() => {});
    };
  }, []);
}

/** Typing XXXX-XXXX: upper case, the dash adds itself. */
export function shortCode(raw: string): string {
  const s = raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  return s.length > 4 ? `${s.slice(0, 4)}-${s.slice(4)}` : s;
}
