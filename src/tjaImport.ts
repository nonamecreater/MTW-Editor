import { addFrac, cmpFrac, floatToFrac, frac, fracToBeatArr } from './beatMath';
import type { Frac, McChart, McEffectPoint, McNote, McTimePoint } from './types';

export function decodeTjaBytes(data: Uint8Array): string {
  let txt: string;
  try {
    txt = new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    txt = new TextDecoder('shift_jis').decode(data);
  }
  return txt.replace(/^﻿/, '');
}

const COURSE_NAMES: Record<string, string> = {
  '0': 'Easy',
  easy: 'Easy',
  '1': 'Normal',
  normal: 'Normal',
  '2': 'Hard',
  hard: 'Hard',
  '3': 'Oni',
  oni: 'Oni',
  '4': 'Edit',
  edit: 'Edit',
  ura: 'Edit',
};

const NOTE_STYLE: Record<string, number> = {
  '1': 0,
  '2': 2,
  '3': 1,
  '4': 3,
  A: 1,
  B: 3,
  '5': 4,
  '6': 5,
  '7': 6,
  '9': 7,
};

function num(v: string | undefined, def: number): number {
  const x = parseFloat(String(v ?? '').trim());
  return Number.isFinite(x) ? x : def;
}

function parseMeasure(arg: string): Frac {
  const m = arg.trim().match(/^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/);
  if (!m) return frac(4, 1);
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (!(a > 0) || !(b > 0)) return frac(4, 1);
  return floatToFrac((4 * a) / b);
}

export function parseTja(text: string, baseName: string): { name: string; json: McChart }[] {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/\/\/.*$/, '').trim());
  const header: Record<string, string> = {};
  const out: { name: string; json: McChart }[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    i++;
    if (!line) continue;
    const hm = line.match(/^([A-Za-z0-9]+)\s*:(.*)$/);
    if (hm) {
      header[hm[1].toUpperCase()] = hm[2].trim();
      continue;
    }
    const sm = line.match(/^#START\b\s*(\S*)/i);
    if (!sm) continue;
    const player = sm[1].toUpperCase();
    const body: string[] = [];
    while (i < lines.length && !/^#END\b/i.test(lines[i])) {
      body.push(lines[i]);
      i++;
    }
    i++;
    if (player === 'P2') continue;
    out.push(buildChart(body, { ...header }, baseName));
  }
  return out;
}

function buildChart(
  body: string[],
  h: Record<string, string>,
  baseName: string
): { name: string; json: McChart } {
  const time: McTimePoint[] = [{ beat: [0, 0, 1], bpm: num(h.BPM, 120) || 120 }];
  const effMap = new Map<string, McEffectPoint>();
  const notes: McNote[] = [];
  const balloons = String(h.BALLOON || '')
    .split(/[,\s]+/)
    .filter(Boolean)
    .map((s) => Math.max(1, Math.round(num(s, 5))));
  let balloonIdx = 0;

  const setEff = (f: Frac, key: string, val: number): void => {
    const k = `${f.n}/${f.d}`;
    let e = effMap.get(k);
    if (!e) {
      e = { beat: fracToBeatArr(f) };
      effMap.set(k, e);
    }
    e[key] = val;
  };
  const setBpm = (f: Frac, bpm: number): void => {
    if (!(bpm > 0)) return;
    const arr = fracToBeatArr(f);
    const ex = time.find((t) => t.beat[0] === arr[0] && t.beat[1] * arr[2] === arr[1] * t.beat[2]);
    if (ex) ex.bpm = bpm;
    else time.push({ beat: arr, bpm });
  };

  let curM = frac(0, 1);
  let measureLen = frac(4, 1);
  let lastSign = frac(4, 1);
  let pendingRoll: McNote | null = null;
  let branch = '';
  let branchStart: Frac | null = null;
  let masterEnd: Frac | null = null;

  type Item = { kind: 'note'; ch: string } | { kind: 'cmd'; cmd: string; arg: string };
  let buf: Item[] = [];

  const keep = (): boolean => branch === '' || branch === 'M';

  const flushMeasure = (): void => {
    const count = buf.filter((it) => it.kind === 'note').length;
    let idx = 0;
    let len = measureLen;
    const posOf = (k: number): Frac =>
      count === 0 ? curM : addFrac(curM, frac(len.n * k, len.d * count));
    for (const it of buf) {
      if (it.kind === 'cmd') {
        const pos = posOf(idx);
        if (it.cmd === 'MEASURE') {
          measureLen = parseMeasure(it.arg);
          if (idx === 0) len = measureLen;
          continue;
        }
        if (!keep()) continue;
        if (it.cmd === 'BPMCHANGE') setBpm(pos, num(it.arg, 0));
        else if (it.cmd === 'SCROLL') setEff(pos, 'hs', num(it.arg, 1));
        else if (it.cmd === 'GOGOSTART') setEff(pos, 'ggt', 1);
        else if (it.cmd === 'GOGOEND') setEff(pos, 'ggt', 0);
        else if (it.cmd === 'BARLINEON') setEff(pos, 'showbar', 1);
        else if (it.cmd === 'BARLINEOFF') setEff(pos, 'showbar', 0);
        continue;
      }
      const pos = posOf(idx);
      idx++;
      if (!keep()) continue;
      const ch = it.ch;
      if (ch === '8') {
        if (pendingRoll) {
          pendingRoll.endbeat = fracToBeatArr(pos);
          notes.push(pendingRoll);
          pendingRoll = null;
        }
        continue;
      }
      const st = NOTE_STYLE[ch];
      if (st === undefined) continue;
      if (st >= 4) {
        if (pendingRoll) continue;
        pendingRoll = { beat: fracToBeatArr(pos), column: 0, style: st };
        if (st >= 6) pendingRoll.hits = balloons[balloonIdx++] ?? 5;
        continue;
      }
      if (pendingRoll) continue;
      notes.push({ beat: fracToBeatArr(pos), column: 0, style: st });
    }
    if (cmpFrac(len, lastSign) !== 0 && keep()) {
      setEff(curM, 'sign', len.n / len.d);
      lastSign = len;
    }
    curM = addFrac(curM, len);
    buf = [];
  };

  const closeBranch = (): void => {
    if (branch === 'M') masterEnd = curM;
    if (branchStart) curM = masterEnd ?? curM;
    branch = '';
    branchStart = null;
    masterEnd = null;
  };

  for (const raw of body) {
    if (!raw) continue;
    if (raw.startsWith('#')) {
      const m = raw.match(/^#([A-Za-z]+)\s*(.*)$/);
      if (!m) continue;
      const cmd = m[1].toUpperCase();
      const arg = m[2] || '';
      if (cmd === 'BRANCHSTART') {
        if (branchStart) closeBranch();
        branchStart = curM;
        continue;
      }
      if (cmd === 'N' || cmd === 'E' || cmd === 'M') {
        if (branch === 'M') masterEnd = curM;
        if (branchStart) curM = branchStart;
        branch = cmd;
        continue;
      }
      if (cmd === 'BRANCHEND') {
        closeBranch();
        continue;
      }
      buf.push({ kind: 'cmd', cmd, arg });
      continue;
    }
    for (const ch of raw) {
      if (ch === ',') flushMeasure();
      else if (/[0-9A-Za-z]/.test(ch)) buf.push({ kind: 'note', ch: ch.toUpperCase() });
    }
  }
  if (buf.some((it) => it.kind === 'note')) flushMeasure();
  if (branchStart) closeBranch();

  const courseKey = String(h.COURSE || '3').trim().toLowerCase();
  const course = COURSE_NAMES[courseKey] || h.COURSE || 'Oni';
  const level = h.LEVEL ? ` Lv.${h.LEVEL}` : '';
  const artist = (h.ARTIST || String(h.SUBTITLE || '').replace(/^(--|\+\+)/, '')).trim();
  const wave = (h.WAVE || '').trim();
  const allNotes: McNote[] = [];
  if (wave) allNotes.push({ beat: [0, 0, 1], sound: wave, vol: 100, offset: Math.round(num(h.OFFSET, 0) * 1000), type: 1 });
  allNotes.push(...notes);

  const json: McChart = {
    meta: {
      $ver: 0,
      creator: (h.MAKER || h.AUTHOR || '').trim(),
      background: (h.COVER || h.BGIMAGE || '').trim(),
      version: `${course}${level}`,
      preview: Math.max(0, Math.round(num(h.DEMOSTART, 0) * 1000)),
      id: 0,
      mode: 5,
      time: Math.floor(Date.now() / 1000),
      song: { title: (h.TITLE || baseName).trim(), artist, id: 0 },
      mode_ext: { bar_begin: 0 },
    },
    time,
    effect: [...effMap.values()],
    note: allNotes,
    extra: { test: { divide: 4, speed: 100, save: 0, lock: 0, edit_mode: 0 } },
  };
  const safeCourse = course.replace(/[^\w.-]+/g, '_');
  return { name: `${baseName}_${safeCourse}.mc`, json };
}
