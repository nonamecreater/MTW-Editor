import './style.css';
import { unzipSync, zipSync } from 'fflate';
import { ensureAudioCtx, getAudioCtx, playTaikoSe } from './audio';
import {
  addFrac,
  beatArrToFrac,
  beatFloatOf,
  beatToTime,
  cmpFrac,
  eqFrac,
  floatToFrac,
  formatFrac,
  frac,
  fracToBeatArr,
  fracToFloat,
  getSortedTimes,
  snapBeat,
  subFrac,
  timeToBeat,
} from './beatMath';
import { decodeTjaBytes, parseTja } from './tjaImport';
import { createDemoChart, createDemoWavBlob, createEmptyChart } from './demoChart';
import { clearSessionDB, loadSessionFromDB, saveSessionToDB } from './storage';
import { convertMcToTjaString, sanitizeFilename } from './tjaExport';
import type { BeatArr, Frac, Keybinds, McChart, McEffectPoint, McNote } from './types';

const STANDARD_DIVIDES = [2, 3, 4, 6, 8, 12, 16, 24, 32];
const EXTRA_DIVIDES = [5, 7, 9, 10, 20, 48, 64, 96, 128];
const ALL_DIVIDES = [1, ...STANDARD_DIVIDES, ...EXTRA_DIVIDES].sort((a, b) => a - b);
const SPEED_STEPS = [100, 90, 80, 70, 60, 50, 40, 30, 20, 10];

const DEFAULT_KEYBINDS: Keybinds = {
  playPause: 'Space',
  gridPrev: 'ArrowLeft',
  gridNext: 'ArrowRight',
  zoomIn: 'Equal',
  zoomOut: 'Minus',
  toolDonKa: 'KeyQ',
  toolRenda: 'KeyW',
  toolBalloon: 'KeyE',
  toolSize: 'KeyR',
  btnSelectMode: 'KeyA',
  toolFx: 'KeyS',
};

const KEY_LABELS: Record<string, string> = {
  playPause: '再生 / 停止',
  gridPrev: '前のグリッドへ',
  gridNext: '次のグリッドへ',
  zoomIn: 'ズーム拡大',
  zoomOut: 'ズーム縮小',
  toolDonKa: 'ドン/カッ 選択・切替',
  toolRenda: '連打 切替',
  toolBalloon: '風船 切替',
  toolSize: 'Size 切替',
  btnSelectMode: '範囲選択 切替',
  toolFx: 'FXパネル 切替',
};

const TOOL_KEYS = ['toolDonKa', 'toolRenda', 'toolBalloon', 'toolSize', 'btnSelectMode', 'toolFx'];

let UI = 1;
let RULER_W = 104;
let MINI_X = 112;
let MINI_W = 28;
let PLAY_X = 148;
let JUDGE_X = 268;
const fpx = (n: number): number => Math.max(8, Math.round(n * UI));

function computeUiScale(): void {
  const auto = Math.max(0.55, Math.min(1, window.innerHeight / 520, window.innerWidth / 900));
  UI = Math.max(0.4, Math.min(1.6, auto * (state.uiScale / 100)));
  document.documentElement.style.setProperty('--ui', String(UI));
  document.documentElement.style.setProperty('--uip', String(Math.max(UI, 0.9)));
  RULER_W = Math.round(104 * UI);
  MINI_X = Math.round(112 * UI);
  MINI_W = Math.round(28 * UI);
  PLAY_X = Math.round(148 * UI);
  layoutStrips();
}

const stripParts: { strip: HTMLElement; sizer: HTMLElement; inner: HTMLElement }[] = [];
function layoutStrips(): void {
  for (const { strip, sizer, inner } of stripParts) {
    inner.style.minHeight = `${strip.clientHeight / UI}px`;
    sizer.style.height = `${inner.offsetHeight * UI}px`;
  }
}
function setupStrips(): void {
  const ro = new ResizeObserver(() => layoutStrips());
  document.querySelectorAll<HTMLElement>('.ui-strip').forEach((strip) => {
    const inner = strip.querySelector<HTMLElement>('.ui-inner');
    if (!inner) return;
    const sizer = document.createElement('div');
    sizer.className = 'ui-sizer';
    strip.insertBefore(sizer, inner);
    sizer.appendChild(inner);
    stripParts.push({ strip, sizer, inner });
    ro.observe(strip);
    ro.observe(inner);
  });
}
setupStrips();

function getLaneH(h: number): number {
  const base = Math.min(230 * UI, Math.max(136 * UI, Math.floor(h * 0.3)));
  return Math.max(36, Math.min(Math.floor(h * 0.85), Math.round(base * (state.laneScale / 100))));
}

interface PendingMc {
  name: string;
  json: McChart;
}

interface ClipboardItem extends McNote {
  _relStart: Frac;
  _len: Frac | null;
}

const state = {
  chart: null as McChart | null,
  chartName: 'chart.mc',
  pendingFiles: {
    mcs: [] as PendingMc[],
    audios: new Map<string, Blob>(),
    images: new Map<string, Blob>(),
  },
  audioUrl: null as string | null,
  audioEl: null as HTMLAudioElement | null,
  audioBlob: null as Blob | null,
  audioName: null as string | null,
  audioBuffer: null as AudioBuffer | null,
  audioSource: null as AudioBufferSourceNode | null,
  audioGain: null as GainNode | null,
  bgUrl: null as string | null,
  bgImg: null as HTMLImageElement | null,
  bgBlob: null as Blob | null,
  bgName: null as string | null,

  isPlaying: false,
  currentTime: 0,
  anchorPerf: 0,
  anchorChartTime: 0,
  zoomScale: 1.0,
  pxPerBeat: 240,
  divide: 4,
  chartSpeed: 1,
  songVolume: 10,
  noteVolume: 10,
  uiScale: 100,
  laneScale: 100,
  lastAutoBeat: -1,

  activeTool: 'donka' as 'donka' | 'renda' | 'balloon',
  noteSize: 0,
  noteColor: 0,
  pendingStartBeat: null as Frac | null,

  selectMode: false,
  selectionRange: null as { startFrac: Frac; endFrac: Frac } | null,
  selAnchor: null as Frac | null,
  clipboard: [] as ClipboardItem[],

  moreFlyoutOpen: false,
  divideFlyoutOpen: false,
  speedFlyoutOpen: false,
  volumeFlyoutOpen: false,

  fxOpen: false,
  fxMode: 'Notes',
  fxHs: 1.5,
  fxScroll: 1.0,
  fxSign: 4,
  gradOpen: false,
  gradPickTarget: null as 'start' | 'end' | null,
  gradStart: null as Frac | null,
  gradEnd: null as Frac | null,
  gradFrom: 1.0,
  gradTo: 2.0,

  keybinds: { ...DEFAULT_KEYBINDS },
  rebindingKey: null as string | null,
};

function $(id: string): HTMLElement {
  return document.getElementById(id)!;
}

function loadSettings(): void {
  try {
    const cs = parseFloat(localStorage.getItem('taiko_chart_speed') || '');
    if (!isNaN(cs) && cs >= 0.1 && cs <= 2) state.chartSpeed = cs;
    const kb = localStorage.getItem('taiko_keybinds');
    if (kb) state.keybinds = { ...DEFAULT_KEYBINDS, ...(JSON.parse(kb) as Keybinds) };
    const sv = parseInt(localStorage.getItem('taiko_song_vol') || '', 10);
    if (!isNaN(sv) && sv >= 0 && sv <= 100) state.songVolume = sv;
    const nv = parseInt(localStorage.getItem('taiko_note_vol') || '', 10);
    if (!isNaN(nv) && nv >= 0 && nv <= 100) state.noteVolume = nv;
    const us = parseInt(localStorage.getItem('taiko_ui_scale') || '', 10);
    if (!isNaN(us) && us >= 50 && us <= 150) state.uiScale = us;
    const ls = parseInt(localStorage.getItem('taiko_lane_scale') || '', 10);
    if (!isNaN(ls) && ls >= 40 && ls <= 150) state.laneScale = ls;
  } catch {}
}

function saveSettings(): void {
  try {
    localStorage.setItem('taiko_chart_speed', String(state.chartSpeed));
    localStorage.setItem('taiko_keybinds', JSON.stringify(state.keybinds));
    localStorage.setItem('taiko_song_vol', String(state.songVolume));
    localStorage.setItem('taiko_note_vol', String(state.noteVolume));
    localStorage.setItem('taiko_ui_scale', String(state.uiScale));
    localStorage.setItem('taiko_lane_scale', String(state.laneScale));
  } catch {}
}

let saveTimer: number | undefined;
function scheduleAutoSave(): void {
  $('saveStatus').textContent = '保存中...';
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(async () => {
    if (!state.chart) return;
    try {
      await saveSessionToDB({
        chart: state.chart,
        chartName: state.chartName,
        savedAt: Date.now(),
        audioBlob: state.audioBlob,
        audioName: state.audioName,
        bgBlob: state.bgBlob,
        bgName: state.bgName,
      });
      $('saveStatus').textContent = '自動保存済み';
    } catch {
      $('saveStatus').textContent = '自動保存不可';
    }
  }, 600);
}

let toastTimer: number | undefined;
function showToast(msg: string, ms = 2200): void {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.add('hidden'), ms);
}

function getBgmNote(): McNote | undefined {
  return (state.chart?.note || []).find((n) => n.type === 1 || n.sound);
}

function getPlayableNotes(): McNote[] {
  return (state.chart?.note || []).filter((n) => n.style !== undefined && n.type !== 1);
}

function getBpmAtBeat(beatFloat: number): number {
  const times = getSortedTimes(state.chart);
  let bpm = times[0]?.bpm || 120;
  for (const tp of times) {
    if (tp._b <= beatFloat + 1e-9) bpm = tp.bpm || bpm;
  }
  return bpm;
}

function getBgmTimeOffsetSec(): number {
  const bgm = getBgmNote();
  if (!bgm) return 0;
  const bgmSec = beatToTime(state.chart, beatFloatOf(bgm.beat));
  return bgmSec + (Number(bgm.offset) || 0) / 1000;
}

function chartTimeToAudioPos(chartSec: number): number {
  return chartSec - getBgmTimeOffsetSec();
}

function audioPosToChartTime(audioPos: number): number {
  return audioPos + getBgmTimeOffsetSec();
}

function getEffectsSorted(): McEffectPoint[] {
  if (!state.chart) return [];
  if (!Array.isArray(state.chart.effect)) state.chart.effect = [];
  return state.chart.effect;
}

function sortAndCleanEffects(): void {
  if (!state.chart) return;
  const arr = getEffectsSorted();
  const merged: McEffectPoint[] = [];
  for (const item of arr) {
    const f = beatArrToFrac(item.beat);
    item.beat = fracToBeatArr(f);
    const existing = merged.find((m) => eqFrac(beatArrToFrac(m.beat), f));
    if (existing) Object.assign(existing, item);
    else merged.push({ ...item });
  }
  state.chart.effect = merged
    .filter((e) =>
      (['hs', 'sign', 'showbar', 'ggt', 'scroll', 'jump'] as const).some(
        (k) => e[k] !== undefined
      )
    )
    .sort((a, b) => cmpFrac(beatArrToFrac(a.beat), beatArrToFrac(b.beat)));
}

function getEffectiveValueAt(
  beatFrac: Frac,
  key: 'hs' | 'sign' | 'showbar' | 'ggt' | 'scroll',
  defaultVal: number,
  strictBefore = false
): number {
  let val = defaultVal;
  let best: Frac | null = null;
  for (const e of getEffectsSorted()) {
    const v = e[key];
    if (v === undefined) continue;
    const ef = beatArrToFrac(e.beat);
    const cmp = cmpFrac(ef, beatFrac);
    if ((strictBefore ? cmp < 0 : cmp <= 0) && (!best || cmpFrac(ef, best) >= 0)) {
      best = ef;
      val = v;
    }
  }
  return val;
}

function setEffectKeyAt(
  beatFrac: Frac,
  key: 'hs' | 'sign' | 'showbar' | 'ggt' | 'scroll',
  val: number
): void {
  const arr = getEffectsSorted();
  let pt = arr.find((e) => eqFrac(beatArrToFrac(e.beat), beatFrac));
  if (!pt) {
    pt = { beat: fracToBeatArr(beatFrac) };
    arr.push(pt);
  }
  pt[key] = val;
  sortAndCleanEffects();
  scheduleAutoSave();
}

function deleteEffectKeyAt(
  beatFrac: Frac,
  key: 'hs' | 'sign' | 'showbar' | 'ggt' | 'scroll'
): void {
  const pt = getEffectsSorted().find((e) => eqFrac(beatArrToFrac(e.beat), beatFrac));
  if (pt) {
    delete pt[key];
    sortAndCleanEffects();
    scheduleAutoSave();
  }
}

function eraseAllEffectsAt(beatFrac: Frac): void {
  const pt = getEffectsSorted().find((e) => eqFrac(beatArrToFrac(e.beat), beatFrac));
  if (pt) {
    delete pt.hs;
    delete pt.sign;
    delete pt.showbar;
    delete pt.ggt;
    delete pt.scroll;
    sortAndCleanEffects();
    scheduleAutoSave();
  }
}

function getBarLines(maxBeat: number): number[] {
  const barBeginRaw = state.chart?.meta?.mode_ext?.bar_begin;
  const barBegin = barBeginRaw !== undefined ? beatArrToFrac(barBeginRaw) : frac(0, 1);
  const signPoints = getEffectsSorted()
    .filter((e) => e.sign !== undefined)
    .map((e) => ({ f: beatArrToFrac(e.beat), sign: floatToFrac(Math.min(1e6, Math.max(0.01, Number(e.sign) || 4))) }))
    .sort((a, b) => cmpFrac(a.f, b.f));
  const showPoints = getEffectsSorted()
    .filter((e) => e.showbar !== undefined)
    .map((e) => ({ f: beatArrToFrac(e.beat), on: Number(e.showbar) !== 0 }));
  let showIdx = 0;
  let showOn = true;

  const lines: number[] = [];
  let cur = barBegin;
  let curSign = frac(4, 1);
  let spIdx = 0;
  while (spIdx < signPoints.length && cmpFrac(signPoints[spIdx].f, barBegin) <= 0) {
    curSign = signPoints[spIdx].sign;
    spIdx++;
  }
  let guard = 0;
  while (fracToFloat(cur) <= maxBeat + 0.001 && guard < 20000) {
    guard++;
    if (spIdx < signPoints.length && cmpFrac(signPoints[spIdx].f, cur) <= 0) {
      cur = signPoints[spIdx].f;
      curSign = signPoints[spIdx].sign;
      spIdx++;
      continue;
    }
    while (showIdx < showPoints.length && cmpFrac(showPoints[showIdx].f, cur) <= 0) {
      showOn = showPoints[showIdx].on;
      showIdx++;
    }
    if (cur.n >= 0 && showOn) lines.push(fracToFloat(cur));
    const nextBar = addFrac(cur, curSign);
    if (spIdx < signPoints.length && cmpFrac(signPoints[spIdx].f, nextBar) < 0) {
      cur = signPoints[spIdx].f;
      curSign = signPoints[spIdx].sign;
      spIdx++;
    } else {
      cur = nextBar;
    }
  }
  return lines;
}

function openChartInEditor(
  chartObj: McChart,
  chartFileName: string,
  audioBlob: Blob | null,
  audioName: string | null,
  bgBlob: Blob | null,
  bgName: string | null
): void {
  stopPlayback();
  state.chart = chartObj;
  state.chartName = chartFileName || 'chart.mc';
  if (!state.chart.meta) state.chart.meta = { mode: 5, song: { title: 'Untitled', artist: '' } };
  if (!Array.isArray(state.chart.time) || state.chart.time.length === 0) {
    state.chart.time = [{ beat: [0, 0, 1], bpm: 120 }];
  }
  if (!Array.isArray(state.chart.effect)) state.chart.effect = [];
  if (!Array.isArray(state.chart.note)) state.chart.note = [];
  if (!state.chart.extra) state.chart.extra = {};
  if (!state.chart.extra.test) {
    state.chart.extra.test = { divide: 4, speed: 100, save: 0, lock: 0, edit_mode: 0 };
  }

  const divVal = state.chart.extra.test.divide ?? 4;
  state.divide = ALL_DIVIDES.includes(divVal) ? divVal : 4;

  if (state.audioUrl) URL.revokeObjectURL(state.audioUrl);
  state.audioBlob = audioBlob;
  state.audioName = audioName;
  state.audioEl = null;
  state.audioBuffer = null;

  if (audioBlob) {
    state.audioUrl = URL.createObjectURL(audioBlob);
    const audio = new Audio(state.audioUrl);
    audio.preload = 'auto';
    audio.volume = state.songVolume / 100;
    audio.preservesPitch = true;
    (audio as unknown as { mozPreservesPitch?: boolean }).mozPreservesPitch = true;
    (audio as unknown as { webkitPreservesPitch?: boolean }).webkitPreservesPitch = true;
    audio.onloadedmetadata = () => renderAll();
    state.audioEl = audio;
    audioBlob
      .arrayBuffer()
      .then((buf) => {
        const ctx = ensureAudioCtx();
        return ctx ? ctx.decodeAudioData(buf.slice(0)) : null;
      })
      .then((decoded) => {
        if (decoded && state.audioBlob === audioBlob) {
          state.audioBuffer = decoded;
          renderAll();
        }
      })
      .catch(() => {});
  } else {
    state.audioUrl = null;
  }

  if (state.bgUrl) URL.revokeObjectURL(state.bgUrl);
  state.bgBlob = bgBlob;
  state.bgName = bgName;
  state.bgImg = null;
  if (bgBlob) {
    state.bgUrl = URL.createObjectURL(bgBlob);
    const img = new Image();
    img.onload = () => renderAll();
    img.src = state.bgUrl;
    state.bgImg = img;
  } else {
    state.bgUrl = null;
  }

  state.currentTime = 0;
  state.pendingStartBeat = null;
  state.selectionRange = null;
  state.selAnchor = null;
  $('startScreen').classList.add('hidden');
  syncUiControls();
  resizeCanvases();
  renderAllNow();
  scheduleAutoSave();
}

async function handleSelectedFiles(fileList: FileList | null): Promise<void> {
  const files = Array.from(fileList || []);
  if (files.length === 0) return;
  state.pendingFiles = { mcs: [], audios: new Map(), images: new Map() };
  let rejected = 0;
  const pushMc = (name: string, json: McChart): void => {
    if (json?.meta?.mode === 5) state.pendingFiles.mcs.push({ name, json });
    else rejected++;
  };
  const pushTja = (fileName: string, data: Uint8Array): void => {
    const charts = parseTja(decodeTjaBytes(data), fileName.replace(/\.tja$/i, ''));
    if (charts.length === 0) showToast(`${fileName} に譜面 (#START) が見つかりません`);
    for (const c of charts) state.pendingFiles.mcs.push(c);
  };
  for (const f of files) {
    const lower = f.name.toLowerCase();
    if (lower.endsWith('.mcz') || lower.endsWith('.zip')) {
      try {
        const unzipped = unzipSync(new Uint8Array(await f.arrayBuffer()));
        for (const [entryPath, data] of Object.entries(unzipped)) {
          if (entryPath.endsWith('/')) continue;
          const base = entryPath.split('/').pop() || entryPath;
          const eLower = base.toLowerCase();
          const blob = new Blob([data as Uint8Array<ArrayBuffer>]);
          if (eLower.endsWith('.mc')) {
            const txt = new TextDecoder('utf-8').decode(data).replace(/^\uFEFF/, '');
            pushMc(base, JSON.parse(txt) as McChart);
          } else if (eLower.endsWith('.tja')) {
            pushTja(base, data);
          } else if (/\.(ogg|mp3|wav|m4a|flac)$/.test(eLower)) {
            state.pendingFiles.audios.set(base, blob);
          } else if (/\.(png|jpg|jpeg|webp)$/.test(eLower)) {
            state.pendingFiles.images.set(base, blob);
          }
        }
      } catch {
        showToast('mcz の展開に失敗しました');
      }
    } else if (lower.endsWith('.mc')) {
      try {
        const txt = (await f.text()).replace(/^\uFEFF/, '');
        pushMc(f.name, JSON.parse(txt) as McChart);
      } catch {
        showToast(`${f.name} のJSON解析に失敗しました`);
      }
    } else if (lower.endsWith('.tja')) {
      try {
        pushTja(f.name, new Uint8Array(await f.arrayBuffer()));
      } catch {
        showToast(`${f.name} の読み込みに失敗しました`);
      }
    } else if (/\.(ogg|mp3|wav|m4a|flac)$/.test(lower)) {
      state.pendingFiles.audios.set(f.name, f);
    } else if (/\.(png|jpg|jpeg|webp)$/.test(lower)) {
      state.pendingFiles.images.set(f.name, f);
    }
  }
  if (rejected > 0) {
    showToast(
      state.pendingFiles.audios.size > 0
        ? `太鼓 (mode 5) 以外の譜面 ${rejected} 件は読み込みませんでした。「読み込んだ音源で新規作成」から新規作成できます`
        : `太鼓 (mode 5) 以外の譜面 ${rejected} 件は読み込みませんでした`
    );
  } else if (state.pendingFiles.mcs.length === 0 && state.pendingFiles.audios.size === 0 && state.pendingFiles.images.size === 0) {
    showToast('読み込めるファイルがありません（.mc / .mcz / .tja / 音源 / 画像）');
  }
  renderPendingFilesUI();
}

function renderPendingFilesUI(): void {
  const box = $('loadedFilesBox');
  const mcWrap = $('mcSelectWrap');
  const mcSel = $('mcSelect') as HTMLSelectElement;
  const list = $('fileSummaryList');
  if (
    state.pendingFiles.mcs.length === 0 &&
    state.pendingFiles.audios.size === 0 &&
    state.pendingFiles.images.size === 0
  ) {
    box.classList.add('hidden');
    return;
  }
  box.classList.remove('hidden');
  mcSel.innerHTML = '';
  if (state.pendingFiles.mcs.length > 0) {
    mcWrap.classList.remove('hidden');
    state.pendingFiles.mcs.forEach((m, idx) => {
      const opt = document.createElement('option');
      opt.value = String(idx);
      const title = m.json?.meta?.song?.title || m.name;
      const ver = m.json?.meta?.version ? ` [${m.json.meta.version}]` : '';
      opt.textContent = `${m.name} — ${title}${ver}`;
      mcSel.appendChild(opt);
    });
  } else {
    mcWrap.classList.add('hidden');
  }
  const audioNames = [...state.pendingFiles.audios.keys()];
  $('btnStartEditor').classList.toggle('hidden', state.pendingFiles.mcs.length === 0);
  $('btnCreateFromAudio').classList.toggle('hidden', audioNames.length === 0);
  const imgNames = [...state.pendingFiles.images.keys()];
  list.innerHTML = `<div>譜面: ${state.pendingFiles.mcs.length}件</div><div>音源: ${
    audioNames.length ? audioNames.join(', ') : 'なし'
  }</div><div>画像: ${imgNames.length ? imgNames.join(', ') : 'なし'}</div>`;
}

let rafId = 0;
let audioPlayPending = false;
let usingWebAudioClock = false;
let anchorCtxTime = 0;

function getEffectivePlaybackRate(): number {
  return Math.max(0.1, Math.min(2, state.chartSpeed));
}

function stopAudioNodes(): void {
  if (state.audioSource) {
    try {
      state.audioSource.stop();
    } catch {}
    try {
      state.audioSource.disconnect();
    } catch {}
    state.audioSource = null;
  }
  if (state.audioEl) {
    try {
      state.audioEl.pause();
    } catch {}
  }
}

function startPlayback(): void {
  if (!state.chart) return;
  const ctx = ensureAudioCtx();
  cancelAnimationFrame(rafId);
  stopAudioNodes();

  state.isPlaying = true;
  const rate = getEffectivePlaybackRate();
  state.anchorPerf = performance.now();
  state.anchorChartTime = state.currentTime;
  state.lastAutoBeat = timeToBeat(state.chart, state.currentTime) - 0.0001;
  audioPlayPending = false;
  usingWebAudioClock = false;

  const audioPos = chartTimeToAudioPos(state.currentTime);

  if (Math.abs(rate - 1.0) < 0.001 && state.audioBuffer && ctx) {
    usingWebAudioClock = true;
    anchorCtxTime = ctx.currentTime;
    if (audioPos < state.audioBuffer.duration) {
      const src = ctx.createBufferSource();
      src.buffer = state.audioBuffer;
      const gain = ctx.createGain();
      gain.gain.value = state.songVolume / 100;
      src.connect(gain).connect(ctx.destination);
      if (audioPos >= 0) src.start(anchorCtxTime, audioPos);
      else src.start(anchorCtxTime + -audioPos, 0);
      state.audioSource = src;
      state.audioGain = gain;
    }
  } else if (state.audioEl) {
    state.audioEl.preservesPitch = true;
    (state.audioEl as unknown as { mozPreservesPitch?: boolean }).mozPreservesPitch = true;
    (state.audioEl as unknown as { webkitPreservesPitch?: boolean }).webkitPreservesPitch = true;
    state.audioEl.playbackRate = rate;
    state.audioEl.volume = state.songVolume / 100;
    if (audioPos >= 0 && audioPos < (state.audioEl.duration || Infinity)) {
      try {
        state.audioEl.currentTime = audioPos;
        audioPlayPending = true;
        state.audioEl
          .play()
          .then(() => {
            audioPlayPending = false;
            if (state.isPlaying && state.audioEl) {
              state.currentTime = audioPosToChartTime(state.audioEl.currentTime);
              state.anchorPerf = performance.now();
              state.anchorChartTime = state.currentTime;
            }
          })
          .catch(() => {
            audioPlayPending = false;
          });
      } catch {
        audioPlayPending = false;
      }
    }
  }
  syncUiControls();
  rafId = requestAnimationFrame(tickPlayback);
}

function stopPlayback(resetZero = false): void {
  cancelAnimationFrame(rafId);
  const ctx = getAudioCtx();
  if (state.isPlaying) {
    if (usingWebAudioClock && ctx) {
      state.currentTime = state.anchorChartTime + (ctx.currentTime - anchorCtxTime);
    } else if (state.audioEl && !state.audioEl.paused && !audioPlayPending) {
      state.currentTime = audioPosToChartTime(state.audioEl.currentTime);
    }
  }
  state.isPlaying = false;
  audioPlayPending = false;
  usingWebAudioClock = false;
  stopAudioNodes();
  if (resetZero) state.currentTime = 0;
  syncUiControls();
  renderAll();
}

function seekToTime(sec: number): void {
  state.currentTime = Math.max(0, sec);
  state.anchorPerf = performance.now();
  state.anchorChartTime = state.currentTime;
  const ctx = getAudioCtx();
  if (ctx) anchorCtxTime = ctx.currentTime;
  state.lastAutoBeat = timeToBeat(state.chart, state.currentTime) - 0.0001;
  if (state.audioEl) {
    const audioPos = chartTimeToAudioPos(state.currentTime);
    if (audioPos >= 0) {
      try {
        state.audioEl.currentTime = Math.min(audioPos, state.audioEl.duration || audioPos);
      } catch {}
    } else if (!state.audioEl.paused) {
      state.audioEl.pause();
    }
  }
  renderAll();
}

const tpScreen = $('testPlayScreen');
const tpCanvas = $('testPlayCanvas') as HTMLCanvasElement;
const tpCtx = tpCanvas.getContext('2d', { alpha: false })!;
let tpActive = false;
let tpCombo = 0;
let tpHitFlash = 0;
let tpHitColor = '#facc15';
let tpSavedTimeBeforeOpen = 0;
let tpStartTime = 0;
let tpNotes: { st: number; nt: number; et: number; spd: number }[] = [];
let tpBars: { bt: number; spd: number }[] = [];
let tpGgt: { t: number; on: boolean }[] = [];

function buildTestPlayData(): void {
  const chart = state.chart;
  if (!chart) return;
  const spdAt = (f: Frac): number => (getBpmAtBeat(fracToFloat(f)) / 60) * getEffectiveValueAt(f, 'hs', 1);
  let maxBeat = 0;
  tpNotes = getPlayableNotes()
    .map((n) => {
      const nf = beatArrToFrac(n.beat);
      const st = n.style ?? 0;
      const eb = st >= 4 && n.endbeat ? beatFloatOf(n.endbeat) : NaN;
      maxBeat = Math.max(maxBeat, fracToFloat(nf), isNaN(eb) ? 0 : eb);
      return { st, nt: beatToTime(chart, fracToFloat(nf)), et: isNaN(eb) ? NaN : beatToTime(chart, eb), spd: spdAt(nf) };
    })
    .sort((a, b) => b.nt - a.nt);
  tpBars = getBarLines(maxBeat + 8).map((bl) => ({ bt: beatToTime(chart, bl), spd: spdAt(floatToFrac(bl)) }));
  tpGgt = getEffectsSorted()
    .filter((e) => e.ggt !== undefined)
    .map((e) => ({ t: beatToTime(chart, beatFloatOf(e.beat)), on: e.ggt === 1 }))
    .sort((a, b) => a.t - b.t);
}

function resizeTpCanvas(): void {
  const dpr = window.devicePixelRatio || 1;
  const wrap = tpCanvas.parentElement!;
  tpCanvas.width = Math.max(1, Math.floor(wrap.clientWidth * dpr));
  tpCanvas.height = Math.max(1, Math.floor(wrap.clientHeight * dpr));
  tpCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

const bgLayers = new Map<string, HTMLCanvasElement>();
function getBgLayer(w: number, h: number, base: string, alpha: number, dim: number): HTMLCanvasElement | null {
  const img = state.bgImg;
  if (!img || !img.complete || !img.width) return null;
  const dpr = window.devicePixelRatio || 1;
  const key = `${state.bgUrl}|${w}|${h}|${dpr}|${base}|${alpha}|${dim}`;
  const hit = bgLayers.get(key);
  if (hit) return hit;
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.floor(w * dpr));
  c.height = Math.max(1, Math.floor(h * dpr));
  const g = c.getContext('2d')!;
  g.scale(dpr, dpr);
  g.fillStyle = base;
  g.fillRect(0, 0, w, h);
  g.globalAlpha = alpha;
  const sc = Math.max(w / img.width, h / img.height);
  g.drawImage(img, (w - img.width * sc) / 2, (h - img.height * sc) / 2, img.width * sc, img.height * sc);
  g.globalAlpha = 1;
  g.fillStyle = `rgba(0, 0, 0, ${dim})`;
  g.fillRect(0, 0, w, h);
  if (bgLayers.size > 4) bgLayers.clear();
  bgLayers.set(key, c);
  return c;
}

function drawBackground(c: CanvasRenderingContext2D, w: number, h: number, base: string, alpha: number, dim: number): void {
  const layer = getBgLayer(w, h, base, alpha, dim);
  if (layer) {
    c.drawImage(layer, 0, 0, w, h);
  } else {
    c.fillStyle = base;
    c.fillRect(0, 0, w, h);
  }
}

function tickPlayback(now: number): void {
  if (!state.isPlaying) return;
  const rate = getEffectivePlaybackRate();
  let nextTime = state.currentTime;
  const ctx = getAudioCtx();

  if (usingWebAudioClock && ctx) {
    nextTime = state.anchorChartTime + (ctx.currentTime - anchorCtxTime);
  } else if (state.audioEl && !state.audioEl.paused && !audioPlayPending) {
    nextTime = state.anchorChartTime + ((now - state.anchorPerf) / 1000) * rate;
    const audioChartT = audioPosToChartTime(state.audioEl.currentTime);
    const drift = audioChartT - nextTime;
    if (Math.abs(drift) > 0.25) {
      nextTime = audioChartT;
      state.anchorPerf = now;
      state.anchorChartTime = nextTime;
    } else if (Math.abs(drift) > 0.015) {
      nextTime += drift * 0.06;
      state.anchorPerf = now;
      state.anchorChartTime = nextTime;
    }
  } else if (!audioPlayPending) {
    nextTime = state.anchorChartTime + ((now - state.anchorPerf) / 1000) * rate;
    if (state.audioEl) {
      const expectedAudioPos = chartTimeToAudioPos(nextTime);
      if (
        expectedAudioPos >= 0 &&
        state.audioEl.paused &&
        expectedAudioPos < (state.audioEl.duration || Infinity)
      ) {
        try {
          state.audioEl.currentTime = expectedAudioPos;
          state.audioEl.playbackRate = rate;
          audioPlayPending = true;
          state.audioEl
            .play()
            .then(() => {
              audioPlayPending = false;
            })
            .catch(() => {
              audioPlayPending = false;
            });
        } catch {
          audioPlayPending = false;
        }
      }
    }
  }
  state.currentTime = nextTime;

  const curBeat = timeToBeat(state.chart, state.currentTime);
  for (const n of getPlayableNotes()) {
    const nb = beatFloatOf(n.beat);
    if (nb > state.lastAutoBeat && nb <= curBeat) {
      if (n.style === 0 || n.style === 1) {
        playTaikoSe('don', n.style === 1, state.noteVolume);
        if (tpActive) {
          tpCombo++;
          tpHitFlash = 0.85;
          tpHitColor = '#f87171';
        }
      } else if (n.style === 2 || n.style === 3) {
        playTaikoSe('ka', n.style === 3, state.noteVolume);
        if (tpActive) {
          tpCombo++;
          tpHitFlash = 0.85;
          tpHitColor = '#38bdf8';
        }
      } else if (n.style === 6 || n.style === 7) {
        playTaikoSe('balloon', n.style === 7, state.noteVolume);
      } else {
        playTaikoSe('don', n.style === 5, state.noteVolume);
      }
    }
  }
  state.lastAutoBeat = curBeat;

  if (tpActive) renderTestPlay();
  else renderAllNow();
  rafId = requestAnimationFrame(tickPlayback);
}

const editorCanvas = $('editorCanvas') as HTMLCanvasElement;
const ctx = editorCanvas.getContext('2d', { alpha: false })!;

function drawLongNote(
  c: CanvasRenderingContext2D,
  sx: number,
  ex: number,
  mid: number,
  r: number,
  st: number
): void {
  c.fillStyle = st >= 6 ? '#f97316' : '#eab308';
  c.strokeStyle = '#ffffff';
  c.lineWidth = 2.5;
  c.beginPath();
  c.roundRect(sx - r, mid - r, Math.max(0, ex - sx) + r * 2, r * 2, r);
  c.fill();
  c.stroke();
  c.beginPath();
  c.arc(sx, mid, r, 0, Math.PI * 2);
  c.fill();
  c.stroke();
}

function getMaxChartTime(): number {
  let maxT = 30;
  let maxBeat = -1;
  for (const n of state.chart ? getPlayableNotes() : []) {
    if (n.beat) maxBeat = Math.max(maxBeat, beatFloatOf(n.beat));
    if (n.endbeat) maxBeat = Math.max(maxBeat, beatFloatOf(n.endbeat));
  }
  if (maxBeat >= 0) maxT = Math.max(maxT, beatToTime(state.chart, maxBeat) + 4);
  const songDur = state.audioBuffer
    ? state.audioBuffer.duration
    : state.audioEl && isFinite(state.audioEl.duration)
      ? state.audioEl.duration
      : 0;
  if (songDur > 0) {
    const bgm = getBgmNote();
    const bgmOff = bgm
      ? beatToTime(state.chart, beatFloatOf(bgm.beat)) +
        (Number(bgm.offset) || 0) / 1000
      : 0;
    maxT = Math.max(maxT, songDur + bgmOff);
  }
  return maxT;
}

function updatePxPerBeat(): void {
  const h = $('canvasWrap').clientHeight || 600;
  const laneH = getLaneH(h);
  const basePx = Math.max(240 * UI, Math.round(laneH * 1.5));
  state.pxPerBeat = Math.max(40, Math.min(640, basePx * state.zoomScale));
}

function resizeCanvases(): void {
  computeUiScale();
  const wrap = $('canvasWrap');
  const dpr = window.devicePixelRatio || 1;
  const w = wrap.clientWidth;
  const h = wrap.clientHeight;
  editorCanvas.width = Math.max(1, Math.floor(w * dpr));
  editorCanvas.height = Math.max(1, Math.floor(h * dpr));
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  JUDGE_X = PLAY_X + Math.max(Math.round(128 * UI), Math.round(getLaneH(h) * 0.33 + 40 * UI));
  updatePxPerBeat();

  const playBtn = $('btnPlayPause');
  playBtn.style.left = `${PLAY_X - 32 * UI}px`;
  playBtn.style.top = `${Math.floor(h / 2) - 32 * UI}px`;
}

function fmtTimeStr(sec: number): string {
  const t = Math.max(0, sec);
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  const ms = Math.floor((t % 1) * 1000);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

let renderQueued = false;
function renderAll(): void {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    if (renderQueued) renderAllNow();
  });
}

function renderAllNow(): void {
  renderQueued = false;
  if (!state.chart) return;
  const w = editorCanvas.clientWidth;
  const h = editorCanvas.clientHeight;
  drawBackground(ctx, w, h, '#0b0d12', 0.55, 0.42);

  const laneH = getLaneH(h);
  const laneTop = Math.floor((h - laneH) / 2);
  const laneMid = laneTop + laneH / 2;
  const curBeat = timeToBeat(state.chart, state.currentTime);
  const pxPerBeat = state.pxPerBeat;
  const beatToX = (b: number) => JUDGE_X + (b - curBeat) * pxPerBeat;

  ctx.fillStyle = 'rgba(8, 10, 15, 0.86)';
  ctx.fillRect(0, 0, RULER_W, h);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(RULER_W, 0);
  ctx.lineTo(RULER_W, h);
  ctx.stroke();

  const rulerPxPerBeat = Math.max(40, Math.min(140, pxPerBeat * 0.85));
  const minRulerB = Math.max(0, curBeat - h / 2 / rulerPxPerBeat - 1);
  const maxRulerB = curBeat + h / 2 / rulerPxPerBeat + 1;
  const div = state.divide;
  const rulerSubs = rulerPxPerBeat / div < 3 ? 1 : div;
  for (let b = Math.floor(minRulerB); b <= Math.ceil(maxRulerB); b++) {
    for (let s = 0; s < rulerSubs; s++) {
      const bf = b + s / div;
      const y = laneMid - (bf - curBeat) * rulerPxPerBeat;
      if (y < 0 || y > h) continue;
      if (s === 0) {
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.75)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(8, y);
        ctx.lineTo(RULER_W - 6, y);
        ctx.stroke();
        ctx.fillStyle = '#e5e7eb';
        ctx.font = `${fpx(13)}px monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillText(String(b), RULER_W / 2, y - 4);
      } else {
        const half = s * 2 === div;
        const thirdOrSixth = div % 3 === 0 && s * 4 !== div && s * 4 !== 3 * div;
        ctx.strokeStyle = half ? '#22d3ee' : thirdOrSixth ? '#34d399' : '#d946ef';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(10 * UI, y);
        ctx.lineTo(36 * UI, y);
        ctx.stroke();
      }
    }
  }
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(8, laneMid);
  ctx.lineTo(RULER_W, laneMid);
  ctx.stroke();
  ctx.fillStyle = '#f59e0b';
  ctx.beginPath();
  ctx.moveTo(2, laneMid);
  ctx.lineTo(10, laneMid - 5);
  ctx.lineTo(10, laneMid + 5);
  ctx.closePath();
  ctx.fill();

  const maxT = getMaxChartTime();
  const maxB = timeToBeat(state.chart, maxT);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
  ctx.fillRect(MINI_X, 8, MINI_W, h - 16);
  const notes = getPlayableNotes();
  for (const n of notes) {
    const nb = beatFloatOf(n.beat);
    const ratio = Math.max(0, Math.min(1, nb / Math.max(1, maxB)));
    const y = h - 14 - ratio * (h - 28);
    ctx.fillStyle =
      n.style === 2 || n.style === 3 ? '#38bdf8' : (n.style || 0) >= 4 ? '#facc15' : '#f87171';
    ctx.fillRect(MINI_X + 8 * UI, y - 1.5, 10 * UI, 3);
  }
  const curRatio = Math.max(0, Math.min(1, state.currentTime / Math.max(0.1, maxT)));
  const miniCurY = h - 14 - curRatio * (h - 28);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(MINI_X + 2, miniCurY - 1.5, MINI_W - 4, 3);

  ctx.save();
  ctx.fillStyle = '#e5e7eb';
  ctx.font = `${fpx(12)}px monospace`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.translate(MINI_X + MINI_W + 14 * UI, h - 14);
  ctx.rotate(-Math.PI / 2);
  ctx.fillText('00:00.000', 0, 0);
  ctx.restore();

  ctx.save();
  ctx.fillStyle = '#e5e7eb';
  ctx.font = `${fpx(12)}px monospace`;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.translate(MINI_X + MINI_W + 14 * UI, 14);
  ctx.rotate(-Math.PI / 2);
  ctx.fillText(fmtTimeStr(maxT), 0, 0);
  ctx.restore();

  const laneStartX = PLAY_X;
  ctx.fillStyle = 'rgba(20, 24, 34, 0.78)';
  ctx.fillRect(laneStartX, laneTop, w - laneStartX, laneH);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(laneStartX, laneTop);
  ctx.lineTo(w, laneTop);
  ctx.moveTo(laneStartX, laneTop + laneH);
  ctx.lineTo(w, laneTop + laneH);
  ctx.stroke();

  const minVisBeat = Math.max(0, curBeat - (JUDGE_X - laneStartX) / pxPerBeat - 2);
  const maxVisBeat = curBeat + (w - JUDGE_X) / pxPerBeat + 2;

  if (state.selectionRange) {
    const sx = Math.max(laneStartX, beatToX(fracToFloat(state.selectionRange.startFrac)));
    const ex = Math.max(laneStartX, beatToX(fracToFloat(state.selectionRange.endFrac)));
    ctx.fillStyle = 'rgba(56, 189, 248, 0.22)';
    ctx.fillRect(Math.min(sx, ex), laneTop, Math.abs(ex - sx), laneH);
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 3;
    ctx.beginPath();
    for (const f of [state.selectionRange.startFrac, state.selectionRange.endFrac]) {
      const x = beatToX(fracToFloat(f));
      if (x < laneStartX || x > w) continue;
      ctx.moveTo(x, laneTop - 8 * UI);
      ctx.lineTo(x, laneTop + laneH + 8 * UI);
    }
    ctx.stroke();
  }

  const isMajorSub = [1, 2, 3, 4].includes(div);
  const laneSubs = pxPerBeat / div < 4 ? 1 : div;
  for (let b = Math.floor(minVisBeat); b <= Math.ceil(maxVisBeat); b++) {
    for (let s = 0; s < laneSubs; s++) {
      const bf = b + s / div;
      const x = beatToX(bf);
      if (x < laneStartX || x > w + 10) continue;
      if (s === 0) {
        ctx.fillStyle = '#f3f4f6';
        ctx.beginPath();
        ctx.arc(x, laneMid, 8.5 * UI, 0, Math.PI * 2);
        ctx.fill();
      } else {
        const half = s * 2 === div;
        const quarter = s * 4 === div || s * 4 === 3 * div;
        const thirdOrSixth = div === 3 || div === 6 || (div % 3 === 0 && !quarter);
        let dotColor = '#9ca3af';
        let dotR = 5.0;
        if (half) {
          dotColor = '#38bdf8';
          dotR = 6.5;
        } else if (thirdOrSixth) {
          dotColor = '#34d399';
          dotR = 5.8;
        } else if (isMajorSub || quarter) {
          dotColor = '#c084fc';
          dotR = 5.2;
        }
        ctx.fillStyle = dotColor;
        ctx.beginPath();
        ctx.arc(x, laneMid, dotR * UI, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  const barLines = getBarLines(maxVisBeat + 4);
  for (const bl of barLines) {
    if (bl < minVisBeat || bl > maxVisBeat) continue;
    const x = beatToX(bl);
    if (x < laneStartX) continue;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.7)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x, laneTop);
    ctx.lineTo(x, laneTop + laneH);
    ctx.stroke();
  }

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(JUDGE_X, laneTop);
  ctx.lineTo(JUDGE_X, laneTop + laneH);
  ctx.stroke();
  ctx.strokeStyle = '#eab308';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.arc(JUDGE_X, laneMid, Math.round(laneH * 0.33), 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(234, 179, 8, 0.5)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(JUDGE_X, laneMid, Math.round(laneH * 0.23), 0, Math.PI * 2);
  ctx.stroke();

  const visNotes: { n: McNote; sb: number }[] = [];
  for (const n of notes) {
    const st = n.style ?? 0;
    const sb = beatFloatOf(n.beat);
    if (st >= 4) {
      const eb = n.endbeat ? beatFloatOf(n.endbeat) : sb;
      if (eb < minVisBeat - 2 || sb > maxVisBeat + 2) continue;
    } else {
      if (sb < minVisBeat - 1 || sb > maxVisBeat + 1) continue;
      if (beatToX(sb) < laneStartX - 30) continue;
    }
    visNotes.push({ n, sb });
  }
  visNotes.sort((a, b) => b.sb - a.sb);

  for (const { n, sb } of visNotes) {
    const st = n.style ?? 0;
    const sx = beatToX(sb);
    if (st >= 4) {
      const ex = beatToX(n.endbeat ? beatFloatOf(n.endbeat) : sb);
      const r = st === 5 || st === 7 ? Math.round(laneH * 0.3) : Math.round(laneH * 0.22);
      drawLongNote(ctx, sx, ex, laneMid, r, st);
      if (st >= 6 && n.hits !== undefined) {
        ctx.fillStyle = '#ffffff';
        ctx.font = `bold ${Math.max(fpx(13), Math.round(r * 0.8))}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(n.hits), sx, laneMid);
      }
      continue;
    }
    const isBig = st === 1 || st === 3;
    const isKa = st === 2 || st === 3;
    const r = isBig ? Math.round(laneH * 0.3) : Math.round(laneH * 0.22);
    ctx.fillStyle = isKa ? '#0ea5e9' : '#ef4444';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(sx, laneMid, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  ctx.font = `bold ${fpx(16)}px monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  let lastHsRight = -9999;
  let lastScrollRight = -9999;
  for (const e of getEffectsSorted()) {
    const eb = beatFloatOf(e.beat);
    if (eb < minVisBeat - 4 || eb > maxVisBeat + 4) continue;
    const x = beatToX(eb);
    if (x < laneStartX) continue;
    if (e.hs !== undefined) {
      const txt = String(Number(e.hs.toPrecision(6)));
      const hw = (txt.length * 11 * UI) / 2;
      if (x - hw >= lastHsRight) {
        ctx.fillStyle = '#22d3ee';
        ctx.fillText(txt, x, laneTop - 16 * UI);
        lastHsRight = x + hw + 8;
      }
    }
    if (e.scroll !== undefined) {
      const txt = `S${Number(e.scroll.toFixed(3))}`;
      const hw = (txt.length * 11 * UI) / 2;
      if (x - hw >= lastScrollRight) {
        ctx.fillStyle = '#c084fc';
        ctx.fillText(txt, x, laneTop - 38 * UI);
        lastScrollRight = x + hw + 8;
      }
    }
    if (e.sign !== undefined) {
      ctx.fillStyle = '#fb923c';
      ctx.fillText(`| ${e.sign}`, x, laneTop + laneH + 18 * UI);
    }
    if (e.showbar !== undefined) {
      ctx.fillStyle = '#9ca3af';
      ctx.fillText(e.showbar ? 'bar on' : 'bar off', x, laneTop + laneH + 40 * UI);
    }
    if (e.ggt !== undefined) {
      ctx.fillStyle = '#f87171';
      ctx.fillText(e.ggt ? 'GOGO' : 'gogo end', x, laneTop + laneH + 62 * UI);
    }
  }
  if (state.gradStart) {
    const x = beatToX(fracToFloat(state.gradStart));
    if (x >= laneStartX) {
      ctx.fillStyle = '#4ade80';
      ctx.fillText('START', x, laneTop - 60 * UI);
    }
  }
  if (state.gradEnd) {
    const x = beatToX(fracToFloat(state.gradEnd));
    if (x >= laneStartX) {
      ctx.fillStyle = '#4ade80';
      ctx.fillText('END', x, laneTop - 60 * UI);
    }
  }

  updateHud();
}

const hudCache = new Map<string, string>();
function setHudText(id: string, txt: string): void {
  if (hudCache.get(id) === txt) return;
  hudCache.set(id, txt);
  $(id).textContent = txt;
}

function updateHud(): void {
  setHudText('hudTime', fmtTimeStr(state.currentTime));
  const curB = timeToBeat(state.chart, state.currentTime);
  const snapped = snapBeat(curB, state.divide);
  setHudText('hudBeat', formatFrac(snapped));
  setHudText('hudBpm', `BPM ${getBpmAtBeat(curB)}`);
  setHudText('hudDiv', `1/${state.divide}`);

  if (state.fxOpen) {
    const hs = getEffectiveValueAt(snapped, 'hs', 1);
    const sc = getEffectiveValueAt(snapped, 'scroll', 1);
    const sg = getEffectiveValueAt(snapped, 'sign', 4);
    const ggt = getEffectiveValueAt(snapped, 'ggt', 0);
    setHudText('fxStatusLine', `here: HS ${hs}, scroll ${sc}, beats/bar ${sg}${ggt ? ', GOGO' : ''}`);
  }
}

function openTestPlay(fromCurrent = false): void {
  if (!state.chart) return;
  stopPlayback();
  tpSavedTimeBeforeOpen = state.currentTime;
  tpActive = true;
  tpCombo = 0;
  tpHitFlash = 0;
  $('tpTitle').textContent = state.chart?.meta?.song?.title || state.chartName;
  $('tpSpeedInfo').textContent = `再生速度 ${fmtRate(state.chartSpeed)}`;
  tpScreen.classList.remove('hidden');
  resizeTpCanvas();
  buildTestPlayData();

  tpStartTime = fromCurrent ? tpSavedTimeBeforeOpen : 0;
  state.currentTime = tpStartTime;
  startPlayback();
}

function retryTestPlay(): void {
  if (!tpActive) return;
  stopPlayback();
  buildTestPlayData();
  tpCombo = 0;
  tpHitFlash = 0;
  state.currentTime = tpStartTime;
  startPlayback();
}

function closeTestPlay(): void {
  if (!tpActive) return;
  stopPlayback();
  tpActive = false;
  tpScreen.classList.add('hidden');
  seekToTime(tpSavedTimeBeforeOpen);
}

function renderTestPlay(): void {
  const w = tpCanvas.clientWidth;
  const h = tpCanvas.clientHeight;
  drawBackground(tpCtx, w, h, '#0a0c12', 0.45, 0.45);

  const laneH = getLaneH(h);
  const laneTop = Math.floor((h - laneH) / 2);
  const laneMid = laneTop + laneH / 2;
  const judgeX = Math.min(220, Math.max(110, Math.floor(w * 0.18)));
  const t = state.currentTime;
  let isGgt = false;
  for (const g of tpGgt) {
    if (g.t > t + 1e-6) break;
    isGgt = g.on;
  }

  tpCtx.fillStyle = isGgt ? 'rgba(69, 26, 3, 0.82)' : 'rgba(18, 22, 32, 0.86)';
  tpCtx.fillRect(0, laneTop, w, laneH);
  tpCtx.strokeStyle = 'rgba(255,255,255,0.5)';
  tpCtx.lineWidth = 2;
  tpCtx.beginPath();
  tpCtx.moveTo(0, laneTop);
  tpCtx.lineTo(w, laneTop);
  tpCtx.moveTo(0, laneTop + laneH);
  tpCtx.lineTo(w, laneTop + laneH);
  tpCtx.stroke();

  if (tpHitFlash > 0) {
    tpCtx.save();
    tpCtx.globalAlpha = tpHitFlash;
    tpCtx.fillStyle = tpHitColor;
    tpCtx.beginPath();
    tpCtx.arc(judgeX, laneMid, Math.round(laneH * 0.4), 0, Math.PI * 2);
    tpCtx.fill();
    tpCtx.restore();
    tpHitFlash = Math.max(0, tpHitFlash - 0.12);
  }
  tpCtx.strokeStyle = '#eab308';
  tpCtx.lineWidth = 3;
  tpCtx.beginPath();
  tpCtx.arc(judgeX, laneMid, Math.round(laneH * 0.31), 0, Math.PI * 2);
  tpCtx.stroke();

  const pxPerBeat = Math.max(240 * UI, Math.round(laneH * 1.5));
  tpCtx.strokeStyle = 'rgba(255,255,255,0.45)';
  tpCtx.lineWidth = 1.5;
  tpCtx.beginPath();
  for (const b of tpBars) {
    const x = judgeX + (b.bt - t) * b.spd * pxPerBeat;
    if (x < -10 || x > w + 10) continue;
    tpCtx.moveTo(x, laneTop);
    tpCtx.lineTo(x, laneTop + laneH);
  }
  tpCtx.stroke();

  for (const { st, nt, et, spd } of tpNotes) {
    const v = spd * pxPerBeat;
    const sx = judgeX + (nt - t) * v;
    if (st >= 4 && !isNaN(et)) {
      const ex = judgeX + (et - t) * v;
      const r = st === 5 || st === 7 ? Math.round(laneH * 0.28) : Math.round(laneH * 0.21);
      if (ex + r < judgeX - 40 || sx - r > w + 60) continue;
      drawLongNote(tpCtx, sx, ex, laneMid, r, st);
    } else {
      if (nt < t - 0.02 || sx > w + 60 || sx < -60) continue;
      const isBig = st === 1 || st === 3;
      const isKa = st === 2 || st === 3;
      const r = isBig ? Math.round(laneH * 0.28) : Math.round(laneH * 0.21);
      tpCtx.fillStyle = isKa ? '#0ea5e9' : '#ef4444';
      tpCtx.strokeStyle = '#ffffff';
      tpCtx.lineWidth = 2.5;
      tpCtx.beginPath();
      tpCtx.arc(sx, laneMid, r, 0, Math.PI * 2);
      tpCtx.fill();
      tpCtx.stroke();
    }
  }

  tpCtx.fillStyle = '#ffffff';
  tpCtx.font = `bold ${fpx(28)}px monospace`;
  tpCtx.textAlign = 'center';
  tpCtx.textBaseline = 'middle';
  if (tpCombo > 0) tpCtx.fillText(`${tpCombo}`, judgeX, laneTop - 32 * UI);
}

type DragState =
  | { type: 'minimap' }
  | { type: 'rulerScroll'; startY: number; startTime: number }
  | {
      type: 'scroll' | 'noteOrDelete' | 'laneClickOrScroll';
      startX: number;
      startTime: number;
      note: McNote | null;
      moved: boolean;
    };

let dragState: DragState | null = null;

function clientToBeat(clientX: number): number {
  const rect = editorCanvas.getBoundingClientRect();
  return (
    timeToBeat(state.chart, state.currentTime) + (clientX - rect.left - JUDGE_X) / state.pxPerBeat
  );
}

function isInsideLaneY(clientY: number): boolean {
  const rect = editorCanvas.getBoundingClientRect();
  const y = clientY - rect.top;
  const h = rect.height;
  const laneH = getLaneH(h);
  const laneTop = Math.floor((h - laneH) / 2);
  return y >= laneTop - 10 && y <= laneTop + laneH + 10;
}

function findNoteAtBeat(beatFloat: number): McNote | null {
  if (!state.chart) return null;
  const tol = Math.max(0.12, 18 / state.pxPerBeat);
  const notes = state.chart.note;
  for (let i = notes.length - 1; i >= 0; i--) {
    const n = notes[i];
    if (n.style === undefined || n.type === 1) continue;
    if (Math.abs(beatFloatOf(n.beat) - beatFloat) <= tol) return n;
  }
  return null;
}

function handleLaneClickAt(clientX: number): void {
  if (!state.chart) return;
  const beatF = Math.max(0, clientToBeat(clientX));
  const snapped = snapBeat(beatF, state.divide);

  if (state.gradPickTarget) {
    if (state.gradPickTarget === 'start') {
      state.gradStart = snapped;
      state.gradFrom = getEffectiveValueAt(snapped, 'hs', 1, true);
    } else {
      state.gradEnd = snapped;
    }
    state.gradPickTarget = null;
    updateActionBanner();
    syncGradientUI();
    renderAll();
    return;
  }

  if (state.fxOpen && state.fxMode !== 'Notes') {
    applyFxAt(snapped);
    return;
  }

  handleNoteClickAt(beatF, snapped);
}

function applyFxAt(snapped: Frac): void {
  {
    if (state.fxMode === 'HS') setEffectKeyAt(snapped, 'hs', state.fxHs);
    else if (state.fxMode === 'Scroll') setEffectKeyAt(snapped, 'scroll', state.fxScroll);
    else if (state.fxMode === 'Sign') setEffectKeyAt(snapped, 'sign', state.fxSign);
    else if (state.fxMode === 'Bar') {
      const exists = getEffectsSorted().find(
        (e) => eqFrac(beatArrToFrac(e.beat), snapped) && e.sign !== undefined
      );
      if (exists) deleteEffectKeyAt(snapped, 'sign');
      else setEffectKeyAt(snapped, 'sign', getEffectiveValueAt(snapped, 'sign', 4));
    } else if (state.fxMode === 'Show') {
      const exists = getEffectsSorted().find(
        (e) => eqFrac(beatArrToFrac(e.beat), snapped) && e.showbar !== undefined
      );
      if (exists) deleteEffectKeyAt(snapped, 'showbar');
      else setEffectKeyAt(snapped, 'showbar', getEffectiveValueAt(snapped, 'showbar', 1) ? 0 : 1);
    } else if (state.fxMode === 'GGT') {
      const exists = getEffectsSorted().find(
        (e) => eqFrac(beatArrToFrac(e.beat), snapped) && e.ggt !== undefined
      );
      if (exists) deleteEffectKeyAt(snapped, 'ggt');
      else setEffectKeyAt(snapped, 'ggt', getEffectiveValueAt(snapped, 'ggt', 0) ? 0 : 1);
    } else if (state.fxMode === 'Erase') eraseAllEffectsAt(snapped);
    renderAll();
  }
}

function handleNoteClickAt(beatF: number, snapped: Frac): void {
  if (!state.chart) return;
  const existing = findNoteAtBeat(beatF);
  if (existing && !state.pendingStartBeat) {
    const idx = state.chart.note.indexOf(existing);
    if (idx >= 0) {
      state.chart.note.splice(idx, 1);
      scheduleAutoSave();
      renderAll();
    }
    return;
  }

  if (state.activeTool === 'donka') {
    const style = (state.noteColor === 0 ? 0 : 2) + (state.noteSize ? 1 : 0);
    state.chart.note.push({ beat: fracToBeatArr(snapped), column: 0, style });
    scheduleAutoSave();
    renderAll();
  } else if (state.activeTool === 'renda' || state.activeTool === 'balloon') {
    if (!state.pendingStartBeat) {
      state.pendingStartBeat = snapped;
      updateActionBanner();
    } else {
      if (cmpFrac(snapped, state.pendingStartBeat) <= 0) {
        showToast('終点は始点より後に置いてください');
        return;
      }
      const startArr = fracToBeatArr(state.pendingStartBeat);
      const endArr = fracToBeatArr(snapped);
      state.pendingStartBeat = null;
      updateActionBanner();
      if (state.activeTool === 'renda') {
        state.chart.note.push({
          beat: startArr,
          column: 0,
          style: state.noteSize ? 5 : 4,
          endbeat: endArr,
        });
        scheduleAutoSave();
        renderAll();
      } else {
        openNumericModal('風船の叩く回数', 10, (val) => {
          state.chart?.note.push({
            beat: startArr,
            column: 0,
            style: 6,
            endbeat: endArr,
            hits: Math.max(1, Math.round(val)),
          });
          scheduleAutoSave();
          renderAll();
        });
      }
    }
  }
}

function handleSelectTap(clientX: number): void {
  if (!state.chart) return;
  const f = snapBeat(Math.max(0, clientToBeat(clientX)), state.divide);
  const a = state.selAnchor;
  if (!a) {
    state.selAnchor = f;
    state.selectionRange = { startFrac: f, endFrac: f };
  } else {
    state.selectionRange = cmpFrac(f, a) >= 0 ? { startFrac: a, endFrac: f } : { startFrac: f, endFrac: a };
    state.selAnchor = null;
  }
  updateActionBanner();
  syncSelectionButtons();
  renderAll();
}

function scrubMinimapAt(clientY: number): void {
  const rect = editorCanvas.getBoundingClientRect();
  const y = clientY - rect.top;
  const h = rect.height;
  const ratio = Math.max(0, Math.min(1, (h - 14 - y) / Math.max(1, h - 28)));
  seekToTime(ratio * getMaxChartTime());
}

editorCanvas.addEventListener('contextmenu', (e) => e.preventDefault());

editorCanvas.addEventListener('pointerdown', (e) => {
  if (!state.chart) return;
  closeAllPopups();
  if (e.button === 2) {
    e.preventDefault();
    if (e.clientX - editorCanvas.getBoundingClientRect().left >= PLAY_X && isInsideLaneY(e.clientY)) {
      const hit = findNoteAtBeat(clientToBeat(e.clientX));
      const idx = hit && state.chart ? state.chart.note.indexOf(hit) : -1;
      if (idx >= 0) {
        state.chart.note.splice(idx, 1);
        scheduleAutoSave();
        renderAll();
      }
    }
    return;
  }
  try {
    editorCanvas.setPointerCapture(e.pointerId);
  } catch {}
  const rect = editorCanvas.getBoundingClientRect();
  const x = e.clientX - rect.left;

  if (x >= MINI_X - 4 && x <= MINI_X + MINI_W + 10) {
    if (state.isPlaying) stopPlayback();
    dragState = { type: 'minimap' };
    scrubMinimapAt(e.clientY);
    return;
  }
  if (x < RULER_W) {
    if (state.isPlaying) stopPlayback();
    dragState = { type: 'rulerScroll', startY: e.clientY, startTime: state.currentTime };
    return;
  }

  const inside = isInsideLaneY(e.clientY);
  const beatF = clientToBeat(e.clientX);
  const hitNote = inside ? findNoteAtBeat(beatF) : null;

  dragState = {
    type: !inside ? 'scroll' : hitNote && !state.selectMode ? 'noteOrDelete' : 'laneClickOrScroll',
    startX: e.clientX,
    startTime: state.currentTime,
    note: hitNote,
    moved: false,
  };
});

editorCanvas.addEventListener('pointermove', (e) => {
  if (!dragState) return;
  if (dragState.type === 'minimap') {
    scrubMinimapAt(e.clientY);
    return;
  }
  if (dragState.type === 'rulerScroll') {
    const dy = e.clientY - dragState.startY;
    const rulerPxPerBeat = Math.max(40, Math.min(140, state.pxPerBeat * 0.85));
    const deltaBeat = dy / rulerPxPerBeat;
    seekToTime(beatToTime(state.chart, Math.max(0, timeToBeat(state.chart, dragState.startTime) + deltaBeat)));
    return;
  }
  const dx = e.clientX - dragState.startX;
  if (Math.abs(dx) > (e.pointerType === 'mouse' ? 6 : 12)) dragState.moved = true;

  if (
    dragState.type === 'scroll' ||
    (dragState.type === 'laneClickOrScroll' && dragState.moved)
  ) {
    if (state.isPlaying) stopPlayback();
    const deltaBeat = -dx / state.pxPerBeat;
    seekToTime(beatToTime(state.chart, Math.max(0, timeToBeat(state.chart, dragState.startTime) + deltaBeat)));
  } else if (dragState.type === 'noteOrDelete' && dragState.moved && dragState.note) {
    const newBeat = snapBeat(Math.max(0, clientToBeat(e.clientX)), state.divide);
    const oldStart = beatArrToFrac(dragState.note.beat);
    if (!eqFrac(newBeat, oldStart)) {
      if (dragState.note.endbeat) {
        const len = subFrac(beatArrToFrac(dragState.note.endbeat), oldStart);
        dragState.note.endbeat = fracToBeatArr(addFrac(newBeat, len));
      }
      dragState.note.beat = fracToBeatArr(newBeat);
      scheduleAutoSave();
      renderAll();
    }
  }
});

editorCanvas.addEventListener('pointerup', (e) => {
  if (!dragState) return;
  const d = dragState;
  dragState = null;
  if ((d.type === 'laneClickOrScroll' || d.type === 'noteOrDelete') && !d.moved) {
    if (state.selectMode) handleSelectTap(e.clientX);
    else handleLaneClickAt(e.clientX);
  }
});

editorCanvas.addEventListener('pointercancel', () => {
  dragState = null;
});

editorCanvas.addEventListener(
  'wheel',
  (e) => {
    if (!state.chart) return;
    e.preventDefault();
    if (e.ctrlKey) {
      setZoom(state.pxPerBeat * (e.deltaY < 0 ? 1.06 : 0.94));
    } else {
      if (state.isPlaying) stopPlayback();
      const dir = e.deltaY + e.deltaX >= 0 ? 1 : -1;
      const curSnapped = snapBeat(timeToBeat(state.chart, state.currentTime), state.divide);
      const nextSnapped = addFrac(curSnapped, frac(dir, state.divide));
      const clamped = cmpFrac(nextSnapped, frac(0, 1)) < 0 ? frac(0, 1) : nextSnapped;
      seekToTime(beatToTime(state.chart, fracToFloat(clamped)));
    }
  },
  { passive: false }
);

function seekPrevGrid(): void {
  const prev = subFrac(snapBeat(timeToBeat(state.chart, state.currentTime), state.divide), frac(1, state.divide));
  seekToTime(beatToTime(state.chart, fracToFloat(cmpFrac(prev, frac(0, 1)) < 0 ? frac(0, 1) : prev)));
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function prepareChartForSave(): void {
  if (!state.chart) return;
  if (!state.chart.extra) state.chart.extra = {};
  if (!state.chart.extra.test) state.chart.extra.test = {};
  state.chart.extra.test.divide = state.divide;
  state.chart.extra.test.speed = Math.max(10, Math.min(100, Math.round(state.chartSpeed * 100)));
  sortAndCleanEffects();
}

function closeAllPopups(): void {
  state.moreFlyoutOpen = false;
  state.divideFlyoutOpen = false;
  state.speedFlyoutOpen = false;
  state.volumeFlyoutOpen = false;
  syncUiControls();
}

function setZoom(px: number): void {
  const h = $('canvasWrap').clientHeight || 600;
  const laneH = getLaneH(h);
  const basePx = Math.max(240 * UI, Math.round(laneH * 1.5));
  state.zoomScale = Math.max(0.2, Math.min(3.0, px / basePx));
  updatePxPerBeat();
  renderAll();
}

function updateActionBanner(): void {
  const banner = $('actionBanner');
  const txt = $('actionBannerText');
  if (state.gradPickTarget) {
    banner.classList.remove('hidden');
    txt.textContent = `Gradient ${state.gradPickTarget === 'start' ? 'Start' : 'End'} をレーン上でクリック`;
  } else if (state.selectMode && state.selAnchor) {
    banner.classList.remove('hidden');
    txt.textContent = '範囲の終点をタップしてください';
  } else if (state.pendingStartBeat) {
    banner.classList.remove('hidden');
    txt.textContent = `${state.activeTool === 'renda' ? '連打' : '風船'}の終点を入力してください`;
  } else {
    banner.classList.add('hidden');
  }
}

function syncSelectionButtons(): void {
  const has = !!state.selectionRange && !state.selAnchor;
  $('selectionBar').classList.toggle('hidden', !state.selectMode);
  ($('btnCopySel') as HTMLButtonElement).disabled = !has;
  ($('btnCutSel') as HTMLButtonElement).disabled = !has;
  ($('btnDeleteSel') as HTMLButtonElement).disabled = !has;
  ($('btnPasteSel') as HTMLButtonElement).disabled = state.clipboard.length === 0;
  ($('btnFlipPasteSel') as HTMLButtonElement).disabled = state.clipboard.length === 0;
}

function syncGradientUI(): void {
  $('gradStartLabel').textContent = state.gradStart ? formatFrac(state.gradStart) : '未設定';
  $('gradEndLabel').textContent = state.gradEnd ? formatFrac(state.gradEnd) : '未設定';
  $('gradFromVal').textContent = String(state.gradFrom);
  $('gradToVal').textContent = String(state.gradTo);
  const stEl = $('gradStatusLine');
  if (state.gradStart && state.gradEnd && cmpFrac(state.gradEnd, state.gradStart) > 0) {
    const diff = fracToFloat(subFrac(state.gradEnd, state.gradStart));
    const dSel = ($('gradDensitySelect') as HTMLSelectElement).value;
    const pts = Math.min(2049, Math.round(diff * (dSel === 'grid' ? state.divide : Number(dSel))) + 1);
    stEl.textContent = `${state.gradFrom} -> ${state.gradTo} over ${Number(diff.toFixed(2))} beats, ${pts} points`;
  } else {
    stEl.textContent = 'Start と End を設定';
  }
}

function renderDividePopup(): void {
  const grid = $('divideGrid');
  grid.innerHTML = '';
  for (let i = 0; i < STANDARD_DIVIDES.length; i++) {
    const ex = EXTRA_DIVIDES[i];
    const st = STANDARD_DIVIDES[i];
    [ex, st].forEach((d) => {
      const btn = document.createElement('button');
      btn.className =
        state.divide === d
          ? 'px-3 py-1.5 rounded-sm bg-cyan-500/25 text-cyan-300 font-bold'
          : 'px-3 py-1.5 rounded-sm hover:bg-white/10 text-gray-200';
      btn.textContent = `1/${d}`;
      btn.onclick = () => {
        state.divide = d;
        if (state.chart?.extra?.test) {
          state.chart.extra.test.divide = d;
          scheduleAutoSave();
        }
        state.divideFlyoutOpen = false;
        syncUiControls();
        renderAll();
      };
      grid.appendChild(btn);
    });
  }
}

function renderSpeedPopup(): void {
  const list = $('speedFlyout');
  list.innerHTML = '';
  SPEED_STEPS.forEach((s) => {
    const btn = document.createElement('button');
    btn.className =
      Math.abs(state.chartSpeed * 100 - s) < 1e-6
        ? 'py-1.5 rounded-sm bg-sky-500/25 text-sky-300 font-bold'
        : 'py-1.5 rounded-sm hover:bg-white/10 text-gray-200';
    btn.textContent = `${s / 100}x`;
    btn.onclick = () => {
      state.speedFlyoutOpen = false;
      setPlaybackRate(s / 100);
    };
    list.appendChild(btn);
  });
}

const fmtRate = (v: number): string => `${Number(v.toFixed(3))}x`;

function setPlaybackRate(v: number): void {
  state.chartSpeed = Number(Math.max(0.1, Math.min(2, v)).toFixed(3));
  saveSettings();
  $('chartSpeedModalVal').textContent = fmtRate(state.chartSpeed);
  $('tpSpeedInfo').textContent = `再生速度 ${fmtRate(state.chartSpeed)}`;
  syncUiControls();
  if (state.isPlaying) {
    stopPlayback();
    startPlayback();
  }
}

function syncUiControls(): void {
  $('iconPlay').classList.toggle('hidden', state.isPlaying);
  $('iconPause').classList.toggle('hidden', !state.isPlaying);
  $('btnTpPause').textContent = state.isPlaying ? '一時停止' : '再開';
  const rateTxt = fmtRate(state.chartSpeed);
  const rateLbl = $('chartSpeedLabel');
  rateLbl.textContent = rateTxt;
  rateLbl.style.fontSize = rateTxt.length > 5 ? '9px' : rateTxt.length > 4 ? '10px' : '';

  $('moreFlyout').classList.toggle('hidden', !state.moreFlyoutOpen);
  $('divideFlyout').classList.toggle('hidden', !state.divideFlyoutOpen);
  $('speedFlyout').classList.toggle('hidden', !state.speedFlyoutOpen);
  $('volumeFlyout').classList.toggle('hidden', !state.volumeFlyoutOpen);
  ($('songVolSlider') as HTMLInputElement).value = String(state.songVolume);
  $('songVolLabel').textContent = `${state.songVolume}%`;
  ($('noteVolSlider') as HTMLInputElement).value = String(state.noteVolume);
  $('noteVolLabel').textContent = `${state.noteVolume}%`;

  $('fxDrawer').classList.toggle('hidden', !state.fxOpen);
  $('gradientPanel').classList.toggle('hidden', !state.gradOpen);
  $('fxPanelHS').classList.toggle('hidden', state.gradOpen || state.fxMode !== 'HS');
  $('fxPanelScroll').classList.toggle('hidden', state.gradOpen || state.fxMode !== 'Scroll');
  $('fxPanelSign').classList.toggle('hidden', state.gradOpen || state.fxMode !== 'Sign');
  $('btnFxApply').classList.toggle('hidden', state.gradOpen || state.fxMode === 'Notes');

  $('btnSelectMode').innerHTML = `範囲<br>${state.selectMode ? 'ON' : 'OFF'}`;
  $('btnSelectMode').className = state.selectMode
    ? 'py-2.5 px-1 rounded-xl border-2 border-sky-400 bg-sky-500/25 text-sky-200 text-[13px] leading-tight font-bold'
    : 'py-2.5 px-1 rounded-xl border-2 border-gray-700 bg-gray-800/80 hover:bg-gray-700 text-[13px] leading-tight font-semibold';

  $('toolSizeBadge').textContent = state.noteSize ? '大' : '小';
  $('labelDonKa').textContent = state.noteColor === 0 ? 'ドン' : 'カッ';
  $('dotDonKa').className =
    state.noteColor === 0
      ? 'note-ico w-5 h-5 rounded-full bg-rose-500 border-2 border-white shadow-sm'
      : 'note-ico w-5 h-5 rounded-full bg-sky-500 border-2 border-white shadow-sm';
  $('toolDonKa').classList.toggle('note-big', !!state.noteSize);
  $('toolRenda').classList.toggle('note-big', !!state.noteSize);

  const setToolActive = (id: string, active: boolean) => {
    const el = $(id);
    el.classList.toggle('bg-sky-500/25', active);
    el.classList.toggle('border-sky-400', active);
    el.classList.toggle('border-transparent', !active);
  };
  setToolActive('toolDonKa', state.activeTool === 'donka' && (!state.fxOpen || state.fxMode === 'Notes'));
  setToolActive('toolRenda', state.activeTool === 'renda' && (!state.fxOpen || state.fxMode === 'Notes'));
  setToolActive('toolBalloon', state.activeTool === 'balloon' && (!state.fxOpen || state.fxMode === 'Notes'));
  setToolActive('toolFx', state.fxOpen);

  document.querySelectorAll<HTMLButtonElement>('#fxModesGrid button').forEach((btn) => {
    const active = state.fxMode === btn.dataset.fxmode;
    btn.className = active
      ? 'py-2 rounded-md border border-cyan-400 bg-cyan-500/25 text-cyan-200 text-xs font-bold'
      : 'py-2 rounded-md border border-gray-700 bg-gray-800 hover:bg-gray-700 text-xs font-semibold';
  });
  $('fxHsVal').textContent = String(state.fxHs);
  $('fxScrollVal').textContent = String(state.fxScroll);
  $('fxSignVal').textContent = String(state.fxSign);

  if (state.divideFlyoutOpen) renderDividePopup();
  if (state.speedFlyoutOpen) renderSpeedPopup();
  syncSelectionButtons();
  syncGradientUI();
}

let numCallback: ((val: number) => void) | null = null;
function openNumericModal(title: string, initialVal: number, cb: (val: number) => void): void {
  $('numInputTitle').textContent = title;
  const inp = $('numInputField') as HTMLInputElement;
  inp.value = String(initialVal);
  numCallback = cb;
  $('numInputModal').classList.remove('hidden');
  window.setTimeout(() => inp.focus(), 50);
}
$('btnNumCancel').addEventListener('click', () => {
  $('numInputModal').classList.add('hidden');
  numCallback = null;
});
$('btnNumOk').addEventListener('click', () => {
  const val = parseFloat(($('numInputField') as HTMLInputElement).value);
  $('numInputModal').classList.add('hidden');
  if (!isNaN(val) && numCallback) numCallback(val);
  numCallback = null;
});

const dropZone = $('dropZone');
const fileInput = $('fileInput') as HTMLInputElement;
dropZone.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => handleSelectedFiles(fileInput.files));
dropZone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropZone.classList.add('border-sky-400');
});
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('border-sky-400'));
dropZone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropZone.classList.remove('border-sky-400');
  handleSelectedFiles(e.dataTransfer?.files || null);
});

$('btnResetFiles').addEventListener('click', () => {
  state.pendingFiles = { mcs: [], audios: new Map(), images: new Map() };
  fileInput.value = '';
  renderPendingFilesUI();
});

$('btnStartEditor').addEventListener('click', () => {
  const idx = Number(($('mcSelect') as HTMLSelectElement).value) || 0;
  const mcEntry = state.pendingFiles.mcs[idx];
  if (!mcEntry) return;
  const chartObj = mcEntry.json;
  const chartName = mcEntry ? mcEntry.name : 'new_chart.mc';
  const bgm = (chartObj.note || []).find((n) => n.type === 1 || n.sound);
  const ws = bgm?.sound;
  const wb = chartObj.meta?.background;
  const audioBlob =
    (ws && state.pendingFiles.audios.get(ws)) || [...state.pendingFiles.audios.values()][0] || null;
  const audioName =
    ws && state.pendingFiles.audios.has(ws) ? ws : [...state.pendingFiles.audios.keys()][0] || null;
  const bgBlob =
    (wb && state.pendingFiles.images.get(wb)) || [...state.pendingFiles.images.values()][0] || null;
  const bgName =
    wb && state.pendingFiles.images.has(wb) ? wb : [...state.pendingFiles.images.keys()][0] || null;
  openChartInEditor(chartObj, chartName, audioBlob, audioName, bgBlob, bgName);
});

$('btnOpenDemo').addEventListener('click', () =>
  openChartInEditor(createDemoChart(), 'demo.mc', createDemoWavBlob(136, 8), 'demo.wav', null, null)
);
function createNewFromPending(): void {
  const chart = createEmptyChart();
  const audioName = [...state.pendingFiles.audios.keys()][0] || null;
  const audioBlob = audioName ? state.pendingFiles.audios.get(audioName) || null : null;
  const bgName = [...state.pendingFiles.images.keys()][0] || null;
  const bgBlob = bgName ? state.pendingFiles.images.get(bgName) || null : null;
  if (audioName) {
    chart.note.unshift({ beat: [0, 0, 1], sound: audioName, vol: 100, offset: 0, type: 1 });
    const t = audioName.replace(/\.[^.]+$/, '');
    if (t) chart.meta.song = { ...chart.meta.song, title: t };
  }
  if (bgName) chart.meta.background = bgName;
  openChartInEditor(chart, 'new_chart.mc', audioBlob, audioName, bgBlob, bgName);
}

$('btnCreateNew').addEventListener('click', () =>
  openChartInEditor(createEmptyChart(), 'new_chart.mc', null, null, null, null)
);
$('btnCreateFromAudio').addEventListener('click', () => createNewFromPending());
$('btnBackToStart').addEventListener('click', () => {
  stopPlayback();
  $('startScreen').classList.remove('hidden');
});

$('btnPlayPause').addEventListener('click', () => (state.isPlaying ? stopPlayback() : startPlayback()));
$('btnStop').addEventListener('click', () => stopPlayback(true));
$('btnZoomIn').addEventListener('click', () => setZoom(state.pxPerBeat + 16));
$('btnZoomOut').addEventListener('click', () => setZoom(state.pxPerBeat - 16));

$('dockMore').addEventListener('click', () => {
  const next = !state.moreFlyoutOpen;
  closeAllPopups();
  state.moreFlyoutOpen = next;
  syncUiControls();
});
$('dockDivide').addEventListener('click', () => {
  const next = !state.divideFlyoutOpen;
  closeAllPopups();
  state.divideFlyoutOpen = next;
  syncUiControls();
});
$('dockSpeed').addEventListener('click', () => {
  const next = !state.speedFlyoutOpen;
  closeAllPopups();
  state.speedFlyoutOpen = next;
  syncUiControls();
});
$('dockVolume').addEventListener('click', () => {
  const next = !state.volumeFlyoutOpen;
  closeAllPopups();
  state.volumeFlyoutOpen = next;
  syncUiControls();
});
$('songVolSlider').addEventListener('input', (e) => {
  state.songVolume = Number((e.target as HTMLInputElement).value);
  $('songVolLabel').textContent = `${state.songVolume}%`;
  if (state.audioEl) state.audioEl.volume = state.songVolume / 100;
  if (state.audioGain) state.audioGain.gain.value = state.songVolume / 100;
  saveSettings();
});
$('noteVolSlider').addEventListener('input', (e) => {
  state.noteVolume = Number((e.target as HTMLInputElement).value);
  $('noteVolLabel').textContent = `${state.noteVolume}%`;
  saveSettings();
});

$('btnChartSpeed').addEventListener('click', () => {
  closeAllPopups();
  $('chartSpeedModalVal').textContent = fmtRate(state.chartSpeed);
  $('chartSpeedModal').classList.remove('hidden');
});
$('btnCsClose').addEventListener('click', () => $('chartSpeedModal').classList.add('hidden'));
$('btnCsReset').addEventListener('click', () => setPlaybackRate(1));
$('btnCsInput').addEventListener('click', () => {
  openNumericModal('再生速度 (0.1〜2.0)', state.chartSpeed, (val) => {
    if (!(val >= 0.1 && val <= 2)) {
      showToast('0.1〜2.0 の範囲で入力してください');
      return;
    }
    setPlaybackRate(val);
  });
});

const selectNoteTool = (t: 'donka' | 'renda' | 'balloon') => {
  state.activeTool = t;
  state.fxMode = 'Notes';
  state.pendingStartBeat = null;
  updateActionBanner();
  syncUiControls();
};

$('toolDonKa').addEventListener('click', () => {
  if (state.activeTool === 'donka' && (!state.fxOpen || state.fxMode === 'Notes')) {
    state.noteColor = state.noteColor ? 0 : 1;
    syncUiControls();
  } else {
    selectNoteTool('donka');
  }
});
$('toolRenda').addEventListener('click', () => selectNoteTool('renda'));
$('toolBalloon').addEventListener('click', () => selectNoteTool('balloon'));
$('toolSize').addEventListener('click', () => {
  state.noteSize = state.noteSize ? 0 : 1;
  syncUiControls();
});
$('toolFx').addEventListener('click', () => {
  state.fxOpen = !state.fxOpen;
  if (state.fxOpen) state.moreFlyoutOpen = false;
  syncUiControls();
  renderAll();
});
$('btnCloseFx').addEventListener('click', () => {
  state.fxOpen = false;
  syncUiControls();
  renderAll();
});

$('btnSetBarBegin').addEventListener('click', () => {
  if (!state.chart) return;
  const snapped = snapBeat(timeToBeat(state.chart, state.currentTime), state.divide);
  if (!state.chart.meta.mode_ext) state.chart.meta.mode_ext = {};
  state.chart.meta.mode_ext.bar_begin = fracToBeatArr(snapped);
  scheduleAutoSave();
  closeAllPopups();
  renderAll();
  showToast(`bar_begin を ${formatFrac(snapped)} に設定しました`);
});
$('btnCancelAction').addEventListener('click', () => {
  state.pendingStartBeat = null;
  state.gradPickTarget = null;
  if (state.selAnchor) {
    state.selAnchor = null;
    state.selectionRange = null;
    syncSelectionButtons();
    renderAll();
  }
  updateActionBanner();
});

$('btnSelectMode').addEventListener('click', () => {
  state.selectMode = !state.selectMode;
  state.selectionRange = null;
  state.selAnchor = null;
  updateActionBanner();
  closeAllPopups();
  renderAll();
});
function copySelection(silent = false): void {
  if (!state.selectionRange) return;
  const { startFrac, endFrac } = state.selectionRange;
  state.clipboard = getPlayableNotes()
    .filter((n) => {
      const nf = beatArrToFrac(n.beat);
      return cmpFrac(nf, startFrac) >= 0 && cmpFrac(nf, endFrac) <= 0;
    })
    .map((n) => ({
      ...(JSON.parse(JSON.stringify(n)) as McNote),
      _relStart: subFrac(beatArrToFrac(n.beat), startFrac),
      _len: n.endbeat ? subFrac(beatArrToFrac(n.endbeat), beatArrToFrac(n.beat)) : null,
    }));
  syncSelectionButtons();
  if (!silent) showToast(`${state.clipboard.length} 件コピーしました`);
}
$('btnCopySel').addEventListener('click', () => copySelection());
function pasteClipboard(flip = false): void {
  if (!state.chart || state.clipboard.length === 0) return;
  const cur = snapBeat(timeToBeat(state.chart, state.currentTime), state.divide);
  for (const item of state.clipboard) {
    const clone = JSON.parse(JSON.stringify(item)) as McNote & { _relStart?: Frac; _len?: Frac | null };
    delete clone._relStart;
    delete clone._len;
    const nb = addFrac(cur, item._relStart);
    clone.beat = fracToBeatArr(nb);
    if (item._len) clone.endbeat = fracToBeatArr(addFrac(nb, item._len));
    if (flip) {
      if (clone.style === 0) clone.style = 2;
      else if (clone.style === 2) clone.style = 0;
      else if (clone.style === 1) clone.style = 3;
      else if (clone.style === 3) clone.style = 1;
    }
    state.chart.note.push(clone);
  }
  scheduleAutoSave();
  renderAll();
}
$('btnPasteSel').addEventListener('click', () => pasteClipboard(false));
$('btnFlipPasteSel').addEventListener('click', () => pasteClipboard(true));
$('btnCutSel').addEventListener('click', () => {
  if (!state.selectionRange) return;
  copySelection(true);
  const n = state.clipboard.length;
  deleteSelection();
  showToast(`${n} 件カットしました`);
});
$('btnDeleteSel').addEventListener('click', () => deleteSelection());
function deleteSelection(): void {
  if (!state.chart || !state.selectionRange) return;
  const { startFrac, endFrac } = state.selectionRange;
  state.chart.note = state.chart.note.filter(
    (n) =>
      n.style === undefined ||
      n.type === 1 ||
      cmpFrac(beatArrToFrac(n.beat), startFrac) < 0 ||
      cmpFrac(beatArrToFrac(n.beat), endFrac) > 0
  );
  state.selectionRange = null;
  state.selAnchor = null;
  scheduleAutoSave();
  syncUiControls();
  renderAll();
}

document.querySelectorAll<HTMLButtonElement>('#fxModesGrid button').forEach((btn) =>
  btn.addEventListener('click', () => {
    state.fxMode = btn.dataset.fxmode || 'Notes';
    syncUiControls();
  })
);
const clampHs = (v: number) => Math.max(1e-15, Math.min(1e15, Number(v.toPrecision(12))));
const clampScroll = (v: number) => Math.max(-64, Math.min(64, Number(v.toFixed(3))));
const clampSign = (v: number) => Math.max(1e-15, Math.min(1e15, Number(v.toPrecision(12))));

document.querySelectorAll<HTMLButtonElement>('[data-hs-delta]').forEach((b) =>
  b.addEventListener('click', () => {
    state.fxHs = clampHs(state.fxHs + Number(b.dataset.hsDelta));
    syncUiControls();
  })
);
$('btnFxApply').addEventListener('click', () => {
  if (!state.chart || state.fxMode === 'Notes') return;
  const snapped = snapBeat(timeToBeat(state.chart, state.currentTime), state.divide);
  applyFxAt(snapped);
  showToast(`${state.fxMode} を ${formatFrac(snapped)} に適用しました`);
});
$('btnFxHsPreset').addEventListener('click', () => {
  state.fxHs = 1;
  syncUiControls();
});
$('btnFxSignPreset').addEventListener('click', () => {
  state.fxSign = 4;
  syncUiControls();
});
$('btnFxHsInput').addEventListener('click', () =>
  openNumericModal('HS', state.fxHs, (v) => {
    if (v > 0) {
      state.fxHs = clampHs(v);
      syncUiControls();
    }
  })
);
document.querySelectorAll<HTMLButtonElement>('[data-scroll-delta]').forEach((b) =>
  b.addEventListener('click', () => {
    state.fxScroll = clampScroll(state.fxScroll + Number(b.dataset.scrollDelta));
    syncUiControls();
  })
);
$('btnFxScrollInput').addEventListener('click', () =>
  openNumericModal('Scroll (-64〜64)', state.fxScroll, (v) => {
    state.fxScroll = clampScroll(v);
    syncUiControls();
  })
);
document.querySelectorAll<HTMLButtonElement>('[data-sign-delta]').forEach((b) =>
  b.addEventListener('click', () => {
    state.fxSign = clampSign(state.fxSign + Number(b.dataset.signDelta));
    syncUiControls();
  })
);
$('btnFxSignInput').addEventListener('click', () =>
  openNumericModal('1小節の拍数 (Sign)', state.fxSign, (v) => {
    if (v > 0) {
      state.fxSign = clampSign(v);
      syncUiControls();
    }
  })
);

$('btnToggleGradient').addEventListener('click', () => {
  state.gradOpen = !state.gradOpen;
  syncUiControls();
});
$('btnGradPickStart').addEventListener('click', () => {
  state.gradPickTarget = 'start';
  updateActionBanner();
});
$('btnGradPickEnd').addEventListener('click', () => {
  state.gradPickTarget = 'end';
  updateActionBanner();
});
$('btnGradCurStart').addEventListener('click', () => {
  state.gradStart = snapBeat(timeToBeat(state.chart, state.currentTime), state.divide);
  state.gradFrom = getEffectiveValueAt(state.gradStart, 'hs', 1, true);
  syncGradientUI();
  renderAll();
});
$('btnGradCurEnd').addEventListener('click', () => {
  state.gradEnd = snapBeat(timeToBeat(state.chart, state.currentTime), state.divide);
  syncGradientUI();
  renderAll();
});
document.querySelectorAll<HTMLButtonElement>('[data-grad-from]').forEach((b) =>
  b.addEventListener('click', () => {
    state.gradFrom = clampHs(state.gradFrom + Number(b.dataset.gradFrom));
    syncGradientUI();
  })
);
document.querySelectorAll<HTMLButtonElement>('[data-grad-to]').forEach((b) =>
  b.addEventListener('click', () => {
    state.gradTo = clampHs(state.gradTo + Number(b.dataset.gradTo));
    syncGradientUI();
  })
);
$('btnGradFromInput').addEventListener('click', () =>
  openNumericModal('From HS', state.gradFrom, (v) => {
    if (v > 0) {
      state.gradFrom = clampHs(v);
      syncGradientUI();
    }
  })
);
$('btnGradToInput').addEventListener('click', () =>
  openNumericModal('To HS', state.gradTo, (v) => {
    if (v > 0) {
      state.gradTo = clampHs(v);
      syncGradientUI();
    }
  })
);
$('btnGradFromFetch').addEventListener('click', () => {
  if (!state.gradStart) {
    showToast('Start を先に設定してください');
    return;
  }
  state.gradFrom = getEffectiveValueAt(state.gradStart, 'hs', 1, true);
  syncGradientUI();
});
$('gradDensitySelect').addEventListener('change', syncGradientUI);
$('btnGradApply').addEventListener('click', () => {
  if (!state.gradStart || !state.gradEnd || cmpFrac(state.gradEnd, state.gradStart) <= 0) {
    showToast('Start と End を設定');
    return;
  }
  const diffFrac = subFrac(state.gradEnd, state.gradStart);
  const dSel = ($('gradDensitySelect') as HTMLSelectElement).value;
  const n = Math.min(
    2048,
    Math.max(1, Math.round(fracToFloat(diffFrac) * (dSel === 'grid' ? state.divide : Number(dSel))))
  );
  const curveType = ($('gradCurveSelect') as HTMLSelectElement).value;
  for (const e of getEffectsSorted()) {
    if (
      e.hs !== undefined &&
      cmpFrac(beatArrToFrac(e.beat), state.gradStart) > 0 &&
      cmpFrac(beatArrToFrac(e.beat), state.gradEnd) <= 0
    ) {
      delete e.hs;
    }
  }
  const evalCurve = (t: number) =>
    curveType === 'easeIn'
      ? t * t
      : curveType === 'easeOut'
      ? 1 - (1 - t) * (1 - t)
      : curveType === 'smoothstep'
      ? t * t * (3 - 2 * t)
      : t;
  for (let k = 0; k <= n; k++) {
    const stepOff = frac(diffFrac.n * k, diffFrac.d * n);
    setEffectKeyAt(
      addFrac(state.gradStart, stepOff),
      'hs',
      clampHs(state.gradFrom + (state.gradTo - state.gradFrom) * evalCurve(k / n))
    );
  }
  sortAndCleanEffects();
  scheduleAutoSave();
  renderAll();
  showToast(`${state.gradFrom} → ${state.gradTo}, ${n + 1} points`);
});

$('btnExportMc').addEventListener('click', () => {
  if (!state.chart) return;
  prepareChartForSave();
  downloadBlob(
    new Blob([JSON.stringify(state.chart, null, 2)], { type: 'application/json' }),
    state.chartName || 'chart.mc'
  );
  closeAllPopups();
});
$('btnExportMcz').addEventListener('click', async () => {
  if (!state.chart) return;
  prepareChartForSave();
  const folder = sanitizeFilename(state.chart?.meta?.song?.title, 'chart');
  const files: Record<string, Uint8Array> = {
    [`${folder}/${state.chartName || 'chart.mc'}`]: new TextEncoder().encode(
      JSON.stringify(state.chart, null, 2)
    ),
  };
  if (state.audioBlob) {
    files[`${folder}/${getBgmNote()?.sound || state.audioName || 'song.ogg'}`] = new Uint8Array(
      await state.audioBlob.arrayBuffer()
    );
  }
  if (state.bgBlob) {
    files[`${folder}/${state.chart?.meta?.background || state.bgName || 'bg.png'}`] = new Uint8Array(
      await state.bgBlob.arrayBuffer()
    );
  }
  const zipped = zipSync(files, { level: 0 });
  downloadBlob(
    new Blob([zipped as Uint8Array<ArrayBuffer>], { type: 'application/zip' }),
    `${folder}.mcz`
  );
  closeAllPopups();
});
async function encodeShiftJIS(str: string): Promise<Uint8Array> {
  const { default: Encoding } = await import('encoding-japanese');
  return new Uint8Array(Encoding.convert(Encoding.stringToCode(str), { to: 'SJIS', from: 'UNICODE' }));
}

$('btnExportTja').addEventListener('click', async () => {
  if (!state.chart) return;
  prepareChartForSave();
  const base = sanitizeFilename(
    state.chart?.meta?.song?.title,
    state.chartName.replace(/\.mc$/i, '')
  );
  const sjis = await encodeShiftJIS(convertMcToTjaString(state.chart));
  downloadBlob(
    new Blob([sjis as Uint8Array<ArrayBuffer>], { type: 'text/plain;charset=shift_jis' }),
    `${base}.tja`
  );
  closeAllPopups();
});
$('btnExportTjaZip').addEventListener('click', async () => {
  if (!state.chart) return;
  prepareChartForSave();
  const base = sanitizeFilename(
    state.chart?.meta?.song?.title,
    state.chartName.replace(/\.mc$/i, '')
  );
  const files: Record<string, Uint8Array> = {
    [`${base}/${base}.tja`]: await encodeShiftJIS(convertMcToTjaString(state.chart)),
  };
  if (state.audioBlob) {
    files[`${base}/${getBgmNote()?.sound || state.audioName || 'song.ogg'}`] = new Uint8Array(
      await state.audioBlob.arrayBuffer()
    );
  }
  if (state.bgBlob) {
    files[`${base}/${state.chart?.meta?.background || state.bgName || 'bg.png'}`] = new Uint8Array(
      await state.bgBlob.arrayBuffer()
    );
  }
  const zipped = zipSync(files, { level: 0 });
  downloadBlob(
    new Blob([zipped as Uint8Array<ArrayBuffer>], { type: 'application/zip' }),
    `${base}.zip`
  );
  closeAllPopups();
});

$('dockMeta').addEventListener('click', () => {
  closeAllPopups();
  if (!state.chart) return;
  const m = state.chart.meta;
  const s = m.song || {};
  const bgm = getBgmNote();
  ($('metaTitle') as HTMLInputElement).value = s.title || '';
  ($('metaArtist') as HTMLInputElement).value = s.artist || '';
  ($('metaTitleOrg') as HTMLInputElement).value = s.titleorg || s.org?.title || '';
  ($('metaArtistOrg') as HTMLInputElement).value = s.artistorg || s.org?.artist || '';
  ($('metaVersion') as HTMLInputElement).value = m.version || '';
  ($('metaCreator') as HTMLInputElement).value = m.creator || '';
  ($('metaBg') as HTMLInputElement).value = m.background || '';
  ($('metaPreview') as HTMLInputElement).value = String(m.preview ?? 0);
  ($('metaSound') as HTMLInputElement).value = bgm?.sound || '';
  ($('metaOffset') as HTMLInputElement).value = String(bgm?.offset ?? 0);
  const bbRaw = m.mode_ext?.bar_begin;
  const [bbI, bbN, bbD] = fracToBeatArr(
    bbRaw !== undefined ? beatArrToFrac(bbRaw as number | BeatArr) : frac(0, 1)
  );
  ($('metaBarInt') as HTMLInputElement).value = String(bbI);
  ($('metaBarNum') as HTMLInputElement).value = String(bbN);
  ($('metaBarDen') as HTMLInputElement).value = String(bbD);
  $('metaModal').classList.remove('hidden');
});
$('btnCloseMeta').addEventListener('click', () => $('metaModal').classList.add('hidden'));
$('btnMetaBarCur').addEventListener('click', () => {
  const [b, n, d] = fracToBeatArr(snapBeat(timeToBeat(state.chart, state.currentTime), state.divide));
  ($('metaBarInt') as HTMLInputElement).value = String(b);
  ($('metaBarNum') as HTMLInputElement).value = String(n);
  ($('metaBarDen') as HTMLInputElement).value = String(d);
});
$('btnSaveMeta').addEventListener('click', () => {
  if (!state.chart) return;
  const m = state.chart.meta;
  if (!m.song) m.song = {};
  m.song.title = ($('metaTitle') as HTMLInputElement).value;
  m.song.artist = ($('metaArtist') as HTMLInputElement).value;
  const tOrg = ($('metaTitleOrg') as HTMLInputElement).value;
  const aOrg = ($('metaArtistOrg') as HTMLInputElement).value;
  if (tOrg) m.song.titleorg = tOrg;
  if (aOrg) m.song.artistorg = aOrg;
  m.version = ($('metaVersion') as HTMLInputElement).value;
  m.creator = ($('metaCreator') as HTMLInputElement).value;
  m.background = ($('metaBg') as HTMLInputElement).value;
  m.preview = Number(($('metaPreview') as HTMLInputElement).value) || 0;
  let bgm = getBgmNote();
  const snd = ($('metaSound') as HTMLInputElement).value;
  const off = Number(($('metaOffset') as HTMLInputElement).value) || 0;
  if (!bgm && (snd || off !== 0)) {
    state.chart.note.unshift({ beat: [0, 0, 1], sound: snd, vol: 100, offset: off, type: 1 });
  } else if (bgm) {
    bgm.sound = snd;
    bgm.offset = off;
  }
  const bbI = Math.max(0, parseInt(($('metaBarInt') as HTMLInputElement).value, 10) || 0);
  const bbN = Math.max(0, parseInt(($('metaBarNum') as HTMLInputElement).value, 10) || 0);
  const bbD = Math.max(1, parseInt(($('metaBarDen') as HTMLInputElement).value, 10) || 1);
  if (!m.mode_ext) m.mode_ext = {};
  m.mode_ext.bar_begin = fracToBeatArr(frac(bbI * bbD + bbN, bbD));
  $('metaModal').classList.add('hidden');
  scheduleAutoSave();
  renderAll();
  showToast('譜面情報を更新しました');
});

let selectedBpmFrac: Frac | null = null;
function fmtBeatColon(f: Frac): string {
  const [b, n, d] = fracToBeatArr(f);
  return `${b}:${n}/${d}`;
}
function parseBeatColon(str: string): Frac | null {
  const m = String(str || '')
    .trim()
    .match(/^(\d+)\s*:\s*(\d+)\s*\/\s*(\d+)$/);
  if (m) {
    const den = Math.max(1, parseInt(m[3], 10));
    return frac(parseInt(m[1], 10) * den + parseInt(m[2], 10), den);
  }
  const num = parseFloat(str);
  if (!isNaN(num) && num >= 0) return floatToFrac(num);
  return null;
}
function renderBpmList(): void {
  const wrap = $('bpmList');
  const times = getSortedTimes(state.chart);
  wrap.innerHTML = '';
  if (!selectedBpmFrac && times.length > 0) selectedBpmFrac = times[0]._f;
  times.forEach((t) => {
    const isSel = selectedBpmFrac && eqFrac(selectedBpmFrac, t._f);
    const row = document.createElement('button');
    row.className = isSel
      ? 'w-full flex items-center justify-between px-2.5 py-1.5 rounded-sm bg-white/30 text-white font-semibold text-left'
      : 'w-full flex items-center justify-between px-2.5 py-1.5 rounded-sm hover:bg-white/10 text-sky-400 text-left';
    row.innerHTML = `<span>${fmtBeatColon(t._f)}</span><span>${Number(Number(t.bpm).toFixed(3))}</span>`;
    row.onclick = () => {
      selectedBpmFrac = t._f;
      ($('bpmBeatInput') as HTMLInputElement).value = fmtBeatColon(t._f);
      ($('bpmAddVal') as HTMLInputElement).value = String(t.bpm);
      renderBpmList();
    };
    wrap.appendChild(row);
  });
}
$('dockBpm').addEventListener('click', () => {
  const drawer = $('bpmDrawer');
  const isOpen = !drawer.classList.contains('hidden');
  closeAllPopups();
  if (isOpen) {
    drawer.classList.add('hidden');
    return;
  }
  const curF = snapBeat(timeToBeat(state.chart, state.currentTime), state.divide);
  ($('bpmBeatInput') as HTMLInputElement).value = fmtBeatColon(curF);
  ($('bpmAddVal') as HTMLInputElement).value = String(getBpmAtBeat(fracToFloat(curF)));
  renderBpmList();
  drawer.classList.remove('hidden');
});
$('btnCloseBpm').addEventListener('click', () => $('bpmDrawer').classList.add('hidden'));
$('btnBpmUseCur').addEventListener('click', () => {
  const curF = snapBeat(timeToBeat(state.chart, state.currentTime), state.divide);
  ($('bpmBeatInput') as HTMLInputElement).value = fmtBeatColon(curF);
});
$('btnBpmAdd').addEventListener('click', () => {
  if (!state.chart) return;
  const target = parseBeatColon(($('bpmBeatInput') as HTMLInputElement).value);
  const bpm = parseFloat(($('bpmAddVal') as HTMLInputElement).value);
  if (!target) {
    showToast('Beat は 整数:分子/分母 で入力してください');
    return;
  }
  if (isNaN(bpm) || bpm <= 0) {
    showToast('BPM は正の数を入力してください');
    return;
  }
  const existing = state.chart.time.find((x) => eqFrac(beatArrToFrac(x.beat), target));
  if (existing) existing.bpm = bpm;
  else state.chart.time.push({ beat: fracToBeatArr(target), bpm });
  state.chart.time.sort((a, b) => cmpFrac(beatArrToFrac(a.beat), beatArrToFrac(b.beat)));
  selectedBpmFrac = target;
  scheduleAutoSave();
  renderBpmList();
  renderAll();
});
$('btnBpmRemove').addEventListener('click', () => {
  if (!state.chart) return;
  const times = getSortedTimes(state.chart);
  if (times.length <= 1) {
    showToast('最初の BPM は削除できません');
    return;
  }
  const target = selectedBpmFrac || parseBeatColon(($('bpmBeatInput') as HTMLInputElement).value);
  if (!target) return;
  state.chart.time = state.chart.time.filter((x) => !eqFrac(beatArrToFrac(x.beat), target));
  selectedBpmFrac = getSortedTimes(state.chart)[0]?._f || null;
  scheduleAutoSave();
  renderBpmList();
  renderAll();
});

function renderKeyConfigList(): void {
  const list = $('keyConfigList');
  list.innerHTML = '';
  for (const [k, label] of Object.entries(KEY_LABELS)) {
    const row = document.createElement('div');
    row.className = 'flex items-center justify-between rounded-sm bg-gray-900 px-3 py-1.5';
    const btn = document.createElement('button');
    btn.className =
      state.rebindingKey === k
        ? 'px-3 py-1 rounded-sm bg-amber-500 text-gray-950 font-bold font-mono text-xs'
        : 'px-3 py-1 rounded-sm bg-gray-800 hover:bg-gray-700 text-sky-300 font-mono text-xs';
    btn.textContent = state.rebindingKey === k ? 'キーを押してください...' : state.keybinds[k];
    btn.onclick = () => {
      state.rebindingKey = k;
      renderKeyConfigList();
    };
    row.innerHTML = `<span>${label}</span>`;
    row.appendChild(btn);
    list.appendChild(row);
  }
}
function syncViewSliders(): void {
  ($('laneScaleSlider') as HTMLInputElement).value = String(state.laneScale);
  $('laneScaleLabel').textContent = `${state.laneScale}%`;
  ($('uiScaleSlider') as HTMLInputElement).value = String(state.uiScale);
  $('uiScaleLabel').textContent = `${state.uiScale}%`;
}
function applyViewSettings(): void {
  syncViewSliders();
  saveSettings();
  if (state.chart) {
    resizeCanvases();
    renderAllNow();
  } else {
    computeUiScale();
  }
}
$('dockConfig').addEventListener('click', () => {
  state.rebindingKey = null;
  closeAllPopups();
  syncViewSliders();
  renderKeyConfigList();
  $('keyConfigModal').classList.remove('hidden');
});
$('laneScaleSlider').addEventListener('input', (e) => {
  state.laneScale = parseInt((e.target as HTMLInputElement).value, 10) || 100;
  applyViewSettings();
});
$('uiScaleSlider').addEventListener('change', (e) => {
  state.uiScale = parseInt((e.target as HTMLInputElement).value, 10) || 100;
  applyViewSettings();
});
$('uiScaleSlider').addEventListener('input', (e) => {
  $('uiScaleLabel').textContent = `${(e.target as HTMLInputElement).value}%`;
});
$('btnResetView').addEventListener('click', () => {
  state.laneScale = 100;
  state.uiScale = 100;
  applyViewSettings();
});
$('btnCloseKeyConfig').addEventListener('click', () => {
  state.rebindingKey = null;
  saveSettings();
  $('keyConfigModal').classList.add('hidden');
});
$('btnSaveKeys').addEventListener('click', () => {
  saveSettings();
  state.rebindingKey = null;
  $('keyConfigModal').classList.add('hidden');
  showToast('キー設定を保存しました');
});
$('btnResetKeys').addEventListener('click', () => {
  state.keybinds = { ...DEFAULT_KEYBINDS };
  saveSettings();
  renderKeyConfigList();
});

$('btnOpenLicenseStart').addEventListener('click', () => $('licenseModal').classList.remove('hidden'));
$('btnOpenLicenseTop').addEventListener('click', () => $('licenseModal').classList.remove('hidden'));
$('btnCloseLicense').addEventListener('click', () => $('licenseModal').classList.add('hidden'));

$('dockTestPlay').addEventListener('click', () => {
  closeAllPopups();
  if (!state.chart) return;
  if (state.isPlaying) stopPlayback();
  $('tpStartModal').classList.remove('hidden');
});
const startTestPlayFrom = (fromCurrent: boolean): void => {
  $('tpStartModal').classList.add('hidden');
  openTestPlay(fromCurrent);
};
$('btnTpStartBegin').addEventListener('click', () => startTestPlayFrom(false));
$('btnTpStartCur').addEventListener('click', () => startTestPlayFrom(true));
$('btnTpStartCancel').addEventListener('click', () => $('tpStartModal').classList.add('hidden'));
$('btnTpRetry').addEventListener('click', retryTestPlay);
$('btnTpPause').addEventListener('click', () => {
  if (state.isPlaying) stopPlayback();
  else startPlayback();
});
$('btnTpExit').addEventListener('click', closeTestPlay);

window.addEventListener('keydown', (e) => {
  if (state.rebindingKey) {
    e.preventDefault();
    state.keybinds[state.rebindingKey] = e.code;
    state.rebindingKey = null;
    renderKeyConfigList();
    return;
  }
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  if (!state.chart || !$('startScreen').classList.contains('hidden')) return;
  const kb = state.keybinds;
  if (state.selectMode) {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.code === 'KeyC') {
      e.preventDefault();
      copySelection();
      return;
    }
    if (mod && e.code === 'KeyX') {
      e.preventDefault();
      $('btnCutSel').click();
      return;
    }
    if (mod && e.code === 'KeyV') {
      e.preventDefault();
      pasteClipboard(false);
      return;
    }
    if (e.code === 'Delete' || e.code === 'Backspace') {
      e.preventDefault();
      deleteSelection();
      return;
    }
  }
  if (e.code === kb.playPause) {
    e.preventDefault();
    state.isPlaying ? stopPlayback() : startPlayback();
  } else if (e.code === kb.gridPrev) {
    e.preventDefault();
    seekPrevGrid();
  } else if (e.code === kb.gridNext) {
    e.preventDefault();
    seekToTime(
      beatToTime(
        state.chart,
        fracToFloat(addFrac(snapBeat(timeToBeat(state.chart, state.currentTime), state.divide), frac(1, state.divide)))
      )
    );
  } else if (e.code === kb.zoomIn) {
    e.preventDefault();
    setZoom(state.pxPerBeat + 16);
  } else if (e.code === kb.zoomOut) {
    e.preventDefault();
    setZoom(state.pxPerBeat - 16);
  } else if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.repeat && !tpActive) {
    const id = TOOL_KEYS.find((k) => kb[k] === e.code);
    if (id) {
      e.preventDefault();
      $(id).click();
    }
  }
});

window.addEventListener('resize', () => {
  if (state.chart) {
    resizeCanvases();
    renderAllNow();
  }
  if (tpActive) {
    resizeTpCanvas();
    renderTestPlay();
  }
});

document.addEventListener('touchstart', () => {}, { passive: true });
const backdropClose: [string, string][] = [
  ['metaModal', 'btnCloseMeta'],
  ['tpStartModal', 'btnTpStartCancel'],
  ['keyConfigModal', 'btnCloseKeyConfig'],
  ['chartSpeedModal', 'btnCsClose'],
  ['numInputModal', 'btnNumCancel'],
  ['licenseModal', 'btnCloseLicense'],
];
for (const [modalId, closeId] of backdropClose) {
  const modal = $(modalId);
  let downOnBackdrop = false;
  modal.addEventListener('pointerdown', (e) => {
    downOnBackdrop = e.target === modal;
  });
  modal.addEventListener('click', (e) => {
    if (downOnBackdrop && e.target === modal) $(closeId).click();
    downOnBackdrop = false;
  });
}
const unlockAudio = (): void => {
  const ctx = ensureAudioCtx();
  if (!ctx) return;
  try {
    const src = ctx.createBufferSource();
    src.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
    src.connect(ctx.destination);
    src.start(0);
  } catch {}
  if (ctx.state === 'running') {
    document.removeEventListener('touchend', unlockAudio, true);
    document.removeEventListener('pointerup', unlockAudio, true);
    document.removeEventListener('keydown', unlockAudio, true);
  }
};
document.addEventListener('touchend', unlockAudio, true);
document.addEventListener('pointerup', unlockAudio, true);
document.addEventListener('keydown', unlockAudio, true);

window.addEventListener('load', async () => {
  loadSettings();
  computeUiScale();
  const saved = await loadSessionFromDB();
  if (saved && saved.chart) {
    const banner = $('restoreBanner');
    $('restoreInfo').textContent = `${saved.chart?.meta?.song?.title || saved.chartName} (${new Date(
      saved.savedAt
    ).toLocaleString('ja-JP')})`;
    banner.classList.remove('hidden');
    $('btnRestoreSession').onclick = () =>
      openChartInEditor(
        saved.chart,
        saved.chartName,
        saved.audioBlob,
        saved.audioName,
        saved.bgBlob,
        saved.bgName
      );
    $('btnClearSession').onclick = async () => {
      await clearSessionDB();
      banner.classList.add('hidden');
    };
  }
});
