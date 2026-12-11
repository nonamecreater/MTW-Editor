import type { McChart } from './types';

export function createDemoWavBlob(bpm = 136, bars = 8): Blob {
  const sampleRate = 22050;
  const beats = bars * 4;
  const dur = (beats * 60) / bpm;
  const totalSamples = Math.floor(sampleRate * dur);
  const buffer = new ArrayBuffer(44 + totalSamples * 2);
  const view = new DataView(buffer);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + totalSamples * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, totalSamples * 2, true);
  const spb = (60 / bpm) * sampleRate;
  for (let i = 0; i < totalSamples; i++) {
    const bp = i / spb;
    const bf = bp - Math.floor(bp);
    const isDown = Math.floor(bp) % 4 === 0;
    const click = Math.sin(2 * Math.PI * (isDown ? 880 : 520) * (i / sampleRate)) * Math.exp(-bf * 18) * 0.32;
    const bass = Math.sin(2 * Math.PI * (isDown ? 110 : 82.4) * (i / sampleRate)) * 0.14;
    view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, click + bass)) * 32767, true);
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

export function createDemoChart(): McChart {
  return {
    meta: {
      $ver: 0,
      creator: 'Tw-Editor',
      background: '',
      version: 'Oni Lv.8',
      preview: 0,
      id: 0,
      mode: 5,
      time: Math.floor(Date.now() / 1000),
      song: { title: 'Demo Rhythm', artist: 'Built-in Synth', id: 0 },
      mode_ext: { bar_begin: 0 },
    },
    time: [{ beat: [0, 0, 1], bpm: 136 }],
    effect: [
      { beat: [8, 0, 1], hs: 1.5, ggt: 1 },
      { beat: [16, 0, 1], hs: 1.0, ggt: 0 },
    ],
    note: [
      { beat: [0, 0, 1], sound: 'demo.wav', vol: 100, offset: 0, type: 1 },
      { beat: [4, 0, 1], column: 0, style: 0 },
      { beat: [4, 2, 4], column: 0, style: 2 },
      { beat: [5, 0, 1], column: 0, style: 0 },
      { beat: [5, 2, 4], column: 0, style: 2 },
      { beat: [6, 0, 1], column: 0, style: 1 },
      { beat: [7, 0, 1], column: 0, style: 3 },
      { beat: [10, 0, 1], column: 0, style: 4, endbeat: [11, 2, 4] },
      { beat: [12, 0, 1], column: 0, style: 6, endbeat: [14, 0, 1], hits: 10 },
    ],
    extra: { test: { divide: 4, speed: 100, save: 0, lock: 0, edit_mode: 0 } },
  };
}

export function createEmptyChart(): McChart {
  return {
    meta: {
      $ver: 0,
      creator: '',
      background: '',
      version: 'Oni',
      preview: 0,
      id: 0,
      mode: 5,
      time: Math.floor(Date.now() / 1000),
      song: { title: 'New Chart', artist: '', id: 0 },
      mode_ext: { bar_begin: 0 },
    },
    time: [{ beat: [0, 0, 1], bpm: 120 }],
    effect: [],
    note: [],
    extra: { test: { divide: 4, speed: 100, save: 0, lock: 0, edit_mode: 0 } },
  };
}
