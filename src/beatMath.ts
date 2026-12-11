import type { BeatArr, Frac, McChart } from './types';

export function gcd(a: number, b: number): number {
  a = Math.abs(a);
  b = Math.abs(b);
  while (b !== 0) {
    const t = a % b;
    a = b;
    b = t;
  }
  return a || 1;
}

export function lcm(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return Math.abs((a / gcd(a, b)) * b);
}

export function frac(n: number, d = 1): Frac {
  if (d < 0) {
    n = -n;
    d = -d;
  }
  if (d === 0) d = 1;
  const g = gcd(n, d);
  return { n: Math.trunc(n / g), d: Math.trunc(d / g) };
}

export function beatArrToFrac(arr: number | BeatArr | undefined): Frac {
  if (typeof arr === 'number') {
    const d = 10000;
    return frac(Math.round(arr * d), d);
  }
  if (!Array.isArray(arr) || arr.length < 3) return frac(0, 1);
  const b = Math.trunc(Number(arr[0]) || 0);
  const num = Math.trunc(Number(arr[1]) || 0);
  const den = Math.max(1, Math.trunc(Number(arr[2]) || 1));
  return frac(b * den + num, den);
}

const beatFloatCache = new WeakMap<object, number>();
export function beatFloatOf(arr: number | BeatArr | undefined): number {
  if (Array.isArray(arr)) {
    const c = beatFloatCache.get(arr);
    if (c !== undefined) return c;
    const v = fracToFloat(beatArrToFrac(arr));
    beatFloatCache.set(arr, v);
    return v;
  }
  return fracToFloat(beatArrToFrac(arr));
}

export function fracToBeatArr(f: Frac): BeatArr {
  const r = frac(f.n, f.d);
  if (r.n <= 0) return [0, 0, 1];
  const whole = Math.floor(r.n / r.d);
  const rem = r.n % r.d;
  return rem === 0 ? [whole, 0, 1] : [whole, rem, r.d];
}

export function fracToFloat(f: Frac): number {
  return f.n / f.d;
}

export function floatToFrac(x: number, maxDen = 10000): Frac {
  const whole = Math.floor(x);
  return frac(whole * maxDen + Math.round((x - whole) * maxDen), maxDen);
}

export function addFrac(a: Frac, b: Frac): Frac {
  return frac(a.n * b.d + b.n * a.d, a.d * b.d);
}

export function subFrac(a: Frac, b: Frac): Frac {
  return frac(a.n * b.d - b.n * a.d, a.d * b.d);
}

export function cmpFrac(a: Frac, b: Frac): number {
  return a.n * b.d - b.n * a.d;
}

export function eqFrac(a: Frac, b: Frac): boolean {
  return cmpFrac(a, b) === 0;
}

export function snapBeat(beatFloat: number, divide: number): Frac {
  if (beatFloat <= 0) return frac(0, 1);
  const whole = Math.floor(beatFloat);
  const step = Math.round((beatFloat - whole) * divide);
  return frac(whole * divide + step, divide);
}

export function formatFrac(f: Frac): string {
  const [b, n, d] = fracToBeatArr(f);
  return `${b} + ${n}/${d}`;
}

type SortedTime = { beat: BeatArr; bpm: number; _f: Frac; _b: number; [key: string]: unknown };
const DEFAULT_TIMES = [{ beat: [0, 0, 1] as BeatArr, bpm: 120 }];
let sortedTimesSrc: unknown = null;
let sortedTimesSnap: unknown[] = [];
let sortedTimesVal: SortedTime[] = [];

export function getSortedTimes(chart: McChart | null): SortedTime[] {
  const arr = Array.isArray(chart?.time) ? chart.time : DEFAULT_TIMES;
  if (arr === sortedTimesSrc && arr.length * 2 === sortedTimesSnap.length) {
    let same = true;
    for (let i = 0; i < arr.length; i++) {
      if (arr[i].beat !== sortedTimesSnap[i * 2] || arr[i].bpm !== sortedTimesSnap[i * 2 + 1]) {
        same = false;
        break;
      }
    }
    if (same) return sortedTimesVal;
  }
  sortedTimesSrc = arr;
  sortedTimesSnap = arr.flatMap((t) => [t.beat, t.bpm]);
  sortedTimesVal = [...arr]
    .map((t) => ({ ...t, _f: beatArrToFrac(t.beat), _b: beatFloatOf(t.beat) }))
    .sort((a, b) => cmpFrac(a._f, b._f));
  return sortedTimesVal;
}

export function beatToTime(chart: McChart | null, beatFloat: number): number {
  const times = getSortedTimes(chart);
  if (times.length === 0) return beatFloat * 0.5;
  let t = 0;
  let curBeat = 0;
  let curBpm = times[0].bpm || 120;
  for (const tp of times) {
    if (tp._b <= 0) {
      curBpm = tp.bpm || curBpm;
      continue;
    }
    if (beatFloat <= tp._b) return t + ((beatFloat - curBeat) * 60) / curBpm;
    t += ((tp._b - curBeat) * 60) / curBpm;
    curBeat = tp._b;
    curBpm = tp.bpm || curBpm;
  }
  return t + ((beatFloat - curBeat) * 60) / curBpm;
}

export function timeToBeat(chart: McChart | null, sec: number): number {
  const times = getSortedTimes(chart);
  if (times.length === 0) return Math.max(0, sec * 2);
  if (sec <= 0) return 0;
  let t = 0;
  let curBeat = 0;
  let curBpm = times[0].bpm || 120;
  for (const tp of times) {
    if (tp._b <= 0) {
      curBpm = tp.bpm || curBpm;
      continue;
    }
    const segDur = ((tp._b - curBeat) * 60) / curBpm;
    if (sec <= t + segDur) return curBeat + ((sec - t) * curBpm) / 60;
    t += segDur;
    curBeat = tp._b;
    curBpm = tp.bpm || curBpm;
  }
  return curBeat + ((sec - t) * curBpm) / 60;
}
