import Encoding from 'encoding-japanese';
import {
  addFrac,
  beatArrToFrac,
  beatToTime,
  cmpFrac,
  floatToFrac,
  frac,
  fracToFloat,
  lcm,
  subFrac,
} from './beatMath';
import type { McChart } from './types';

export function sanitizeFilename(name: string | undefined, fallback: string): string {
  let s = (name || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim().replace(/\.+$/, '');
  if (s.length > 80) s = s.slice(0, 80).trim().replace(/\.+$/, '');
  return s || fallback || 'chart';
}

function fmtNum(v: number): string {
  return String(Number(v.toPrecision(12)));
}

export function convertMcToTjaString(mc: McChart): string {
  const meta = mc.meta || {};
  const song = meta.song || {};
  const times = [...(mc.time || [{ beat: [0, 0, 1], bpm: 120 }])]
    .map((t) => ({ f: beatArrToFrac(t.beat), bpm: Number(t.bpm) || 120 }))
    .sort((a, b) => cmpFrac(a.f, b.f));
  const notesAll = mc.note || [];
  const bgm = notesAll.find((n) => n.type === 1 || n.sound);
  const barBeginFrac =
    meta.mode_ext?.bar_begin !== undefined ? beatArrToFrac(meta.mode_ext.bar_begin) : frac(0, 1);

  let offset = -0.001 * (Number(bgm?.offset) || 0);
  if (bgm) {
    offset +=
      beatToTime(mc, fracToFloat(barBeginFrac)) -
      beatToTime(mc, fracToFloat(beatArrToFrac(bgm.beat)));
  }
  const demoStart =
    meta.preview !== undefined ? Number(meta.preview) / 1000 : Number(bgm?.offset || 0) / 1000;
  const balloons = notesAll.filter((n) => n.style === 6).map((n) => n.hits || 5);

  const lines: string[] = [
    `TITLE:${song.title || '[Unknown]'}`,
    `SUBTITLE:--${song.artist || '[Unknown]'}`,
    `ARTIST:${song.artist || '[Unknown]'}`,
    `AUTHOR:${meta.creator || '[Unknown]'}`,
    `COVER:${meta.background || ''}`,
    `BPM:${fmtNum(times[0]?.bpm || 120)}`,
    `WAVE:${bgm?.sound || ''}`,
    `OFFSET:${(-offset).toFixed(3)}`,
    `DEMOSTART:${demoStart.toFixed(3)}`,
    `SONGVOL:100`,
    `SEVOL:100`,
    `COURSE:3`,
    `LEVEL:10`,
    `SCOREMODE:2`,
    `SCOREINIT:`,
    `SCOREDIFF:`,
  ];
  if (balloons.length > 0) lines.push(`BALLOON:${balloons.join(',')}`);
  lines.push('', '#START');

  type Ev = { f: { n: number; d: number }; kind: 'note' | 'bpm' | 'hs' | 'ggt' | 'showbar'; val: number };
  const events: Ev[] = [];
  const mapCode = [1, 2, 3, 4, 5, 6, 7];
  for (const n of notesAll) {
    if (n.style === undefined || n.type === 1 || n.style === 7) continue;
    events.push({ f: beatArrToFrac(n.beat), kind: 'note', val: mapCode[n.style] || 1 });
    if (n.endbeat && n.style >= 4 && n.style <= 6) {
      events.push({ f: beatArrToFrac(n.endbeat), kind: 'note', val: 8 });
    }
  }
  for (const t of times) events.push({ f: t.f, kind: 'bpm', val: t.bpm });
  for (const e of mc.effect || []) {
    const ef = beatArrToFrac(e.beat);
    if (e.hs !== undefined) events.push({ f: ef, kind: 'hs', val: e.hs });
    if (e.ggt !== undefined) events.push({ f: ef, kind: 'ggt', val: e.ggt });
    if (e.showbar !== undefined) events.push({ f: ef, kind: 'showbar', val: e.showbar });
  }

  const signPts = (mc.effect || [])
    .filter((e) => e.sign !== undefined)
    .map((e) => ({ f: beatArrToFrac(e.beat), sign: floatToFrac(Math.min(1e6, Math.max(0.01, Number(e.sign) || 4))) }))
    .sort((a, b) => cmpFrac(a.f, b.f));

  let minBeat = barBeginFrac;
  let maxBeat = barBeginFrac;
  for (const ev of events) {
    if (cmpFrac(ev.f, minBeat) < 0) minBeat = ev.f;
    if (cmpFrac(ev.f, maxBeat) > 0) maxBeat = ev.f;
  }
  let curM = barBeginFrac;
  while (cmpFrac(curM, minBeat) > 0) curM = subFrac(curM, frac(4, 1));
  let curSign = frac(4, 1);
  let prevMeasure: string | null = null;
  let spIdx = 0;
  while (spIdx < signPts.length && cmpFrac(signPts[spIdx].f, curM) <= 0) {
    curSign = signPts[spIdx].sign;
    spIdx++;
  }

  let guard = 0;
  while (cmpFrac(curM, maxBeat) <= 0 && guard < 10000) {
    guard++;
    let nextM = addFrac(curM, curSign);
    let usedSign = curSign;
    if (spIdx < signPts.length && cmpFrac(signPts[spIdx].f, nextM) < 0) {
      usedSign = subFrac(signPts[spIdx].f, curM);
      nextM = signPts[spIdx].f;
      curSign = signPts[spIdx].sign;
      spIdx++;
    }
    const mFrac = frac(usedSign.n, usedSign.d * 4);
    let mNum = mFrac.n;
    let mDen = mFrac.d;
    if (mDen === 1) {
      mNum *= 4;
      mDen = 4;
    } else if (mDen === 2) {
      mNum *= 2;
      mDen = 4;
    }
    const mStr = `${mNum}/${mDen}`;
    if (mStr !== prevMeasure) {
      lines.push(`#MEASURE ${mStr}`);
      prevMeasure = mStr;
    }

    const inMeasure = events.filter((ev) => cmpFrac(ev.f, curM) >= 0 && cmpFrac(ev.f, nextM) < 0);
    const noteEvs = inMeasure.filter((ev) => ev.kind === 'note');
    if (inMeasure.length === 0) {
      lines.push('0,');
    } else {
      let totalDen = 1;
      for (const ev of inMeasure) {
        const rel = subFrac(ev.f, curM);
        totalDen = Math.min(100000, lcm(totalDen, frac(rel.n * usedSign.d, rel.d * usedSign.n).d));
      }
      if (noteEvs.length === 0 && inMeasure.every((ev) => cmpFrac(ev.f, curM) === 0)) {
        for (const ev of inMeasure) {
          if (ev.kind === 'bpm') lines.push(`#BPMCHANGE ${fmtNum(ev.val)}`);
          if (ev.kind === 'hs') lines.push(`#SCROLL ${fmtNum(ev.val)}`);
          if (ev.kind === 'ggt') lines.push(ev.val ? '#GOGOSTART' : '#GOGOEND');
          if (ev.kind === 'showbar') lines.push(ev.val ? '#BARLINEON' : '#BARLINEOFF');
        }
        lines.push('0,');
      } else {
        const slots = Array.from({ length: totalDen }, () => ({ cmds: [] as string[], note: '0' }));
        for (const ev of inMeasure) {
          const rel = subFrac(ev.f, curM);
          const idx = Math.min(
            totalDen - 1,
            Math.round((rel.n * usedSign.d * totalDen) / (rel.d * usedSign.n))
          );
          if (ev.kind === 'note') slots[idx].note = String(ev.val);
          else {
            if (ev.kind === 'bpm') slots[idx].cmds.push(`#BPMCHANGE ${fmtNum(ev.val)}`);
            if (ev.kind === 'hs') slots[idx].cmds.push(`#SCROLL ${fmtNum(ev.val)}`);
            if (ev.kind === 'ggt') slots[idx].cmds.push(ev.val ? '#GOGOSTART' : '#GOGOEND');
            if (ev.kind === 'showbar') slots[idx].cmds.push(ev.val ? '#BARLINEON' : '#BARLINEOFF');
          }
        }
        let buf = '';
        for (const sl of slots) {
          if (sl.cmds.length > 0) {
            if (buf) {
              lines.push(buf);
              buf = '';
            }
            lines.push(...sl.cmds);
          }
          buf += sl.note;
        }
        lines.push(buf + ',');
      }
    }
    curM = nextM;
  }
  lines.push('#END', '');
  return lines.join('\r\n');
}

export function encodeShiftJIS(str: string): Uint8Array {
  return new Uint8Array(Encoding.convert(Encoding.stringToCode(str), { to: 'SJIS', from: 'UNICODE' }));
}
