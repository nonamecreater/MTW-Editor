let audioCtx: AudioContext | null = null;
let noiseBufCache: AudioBuffer | null = null;

export function ensureAudioCtx(): AudioContext | null {
  if (!audioCtx) {
    const session = (navigator as unknown as { audioSession?: { type: string } }).audioSession;
    if (session) {
      try {
        session.type = 'playback';
      } catch {}
    }
    const AC =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (AC) audioCtx = new AC();
  }
  if (audioCtx && audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  if (audioCtx && !seLoading) void loadTaikoSe();
  return audioCtx;
}

export function getAudioCtx(): AudioContext | null {
  return audioCtx;
}

function getNoiseBuffer(ctx: AudioContext): AudioBuffer {
  if (noiseBufCache && noiseBufCache.sampleRate === ctx.sampleRate) return noiseBufCache;
  const len = Math.floor(ctx.sampleRate * 0.1);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  noiseBufCache = buf;
  return buf;
}

export type SeKind = 'don' | 'ka' | 'balloon';

const SE_FILES: Record<SeKind, string> = {
  don: 'se/taiko-dong.ogg',
  ka: 'se/taiko-ka.ogg',
  balloon: 'se/taiko-balloon.ogg',
};
const seBuffers: Partial<Record<SeKind, AudioBuffer>> = {};
let seLoading: Promise<void> | null = null;

export function loadTaikoSe(): Promise<void> {
  if (seLoading) return seLoading;
  const ctx = audioCtx ?? ensureAudioCtx();
  if (seLoading) return seLoading;
  if (!ctx) return Promise.resolve();
  seLoading = Promise.all(
    (Object.keys(SE_FILES) as SeKind[]).map(async (k) => {
      try {
        const res = await fetch(import.meta.env.BASE_URL + SE_FILES[k]);
        if (!res.ok) return;
        seBuffers[k] = await ctx.decodeAudioData(await res.arrayBuffer());
      } catch {
      }
    })
  ).then(() => {});
  return seLoading;
}

export function playTaikoSe(type: SeKind, big: boolean, noteVolume: number): void {
  const ctx = ensureAudioCtx();
  if (!ctx) return;
  const masterVol = noteVolume / 100;
  if (masterVol <= 0.001) return;
  void loadTaikoSe();
  const buf = seBuffers[type];
  if (buf) {
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const gain = ctx.createGain();
    gain.gain.value = masterVol;
    src.connect(gain).connect(ctx.destination);
    src.start();
    return;
  }
  playSynthSe(ctx, type === 'balloon' ? 'don' : type, big, masterVol);
}

function playSynthSe(ctx: AudioContext, type: 'don' | 'ka', big: boolean, masterVol: number): void {
  const now = ctx.currentTime;

  if (type === 'don') {
    const f0 = big ? 115 : 142;
    const modes: Array<{ mul: number; endMul: number; type: OscillatorType; amp: number; dur: number }> = [
      { mul: 1.0, endMul: 0.48, type: 'sine', amp: big ? 0.9 : 0.72, dur: 0.22 },
      { mul: 1.59, endMul: 0.82, type: 'triangle', amp: 0.28, dur: 0.11 },
      { mul: 2.13, endMul: 1.1, type: 'sine', amp: 0.14, dur: 0.07 },
    ];
    for (const m of modes) {
      const osc = ctx.createOscillator();
      const lpf = ctx.createBiquadFilter();
      const gain = ctx.createGain();
      osc.type = m.type;
      osc.frequency.setValueAtTime(f0 * m.mul, now);
      osc.frequency.exponentialRampToValueAtTime(Math.max(38, f0 * m.endMul), now + m.dur);
      lpf.type = 'lowpass';
      lpf.frequency.setValueAtTime(big ? 420 : 580, now);
      gain.gain.setValueAtTime(m.amp * masterVol, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + m.dur);
      osc.connect(lpf).connect(gain).connect(ctx.destination);
      osc.start(now);
      osc.stop(now + m.dur + 0.01);
    }

    const nSrc = ctx.createBufferSource();
    nSrc.buffer = getNoiseBuffer(ctx);
    const nFilter = ctx.createBiquadFilter();
    nFilter.type = 'bandpass';
    nFilter.frequency.setValueAtTime(big ? 280 : 380, now);
    nFilter.Q.value = 1.1;
    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(0.5 * masterVol, now);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.028);
    nSrc.connect(nFilter).connect(nGain).connect(ctx.destination);
    nSrc.start(now);
    nSrc.stop(now + 0.032);
  } else {
    const f0 = big ? 740 : 920;
    const partials = [
      { freq: f0, amp: 0.45, dur: 0.055 },
      { freq: f0 * 1.48, amp: 0.3, dur: 0.042 },
      { freq: f0 * 2.24, amp: 0.16, dur: 0.03 },
    ];
    for (const pt of partials) {
      const osc = ctx.createOscillator();
      const bpf = ctx.createBiquadFilter();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(pt.freq, now);
      osc.frequency.exponentialRampToValueAtTime(pt.freq * 0.78, now + pt.dur);
      bpf.type = 'bandpass';
      bpf.frequency.setValueAtTime(pt.freq * 1.05, now);
      bpf.Q.value = 2.6;
      gain.gain.setValueAtTime(pt.amp * (big ? 1.15 : 1.0) * masterVol, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + pt.dur);
      osc.connect(bpf).connect(gain).connect(ctx.destination);
      osc.start(now);
      osc.stop(now + pt.dur + 0.01);
    }

    const nSrc = ctx.createBufferSource();
    nSrc.buffer = getNoiseBuffer(ctx);
    const nFilter = ctx.createBiquadFilter();
    nFilter.type = 'highpass';
    nFilter.frequency.setValueAtTime(2100, now);
    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(0.55 * masterVol, now);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.02);
    nSrc.connect(nFilter).connect(nGain).connect(ctx.destination);
    nSrc.start(now);
    nSrc.stop(now + 0.024);
  }
}
