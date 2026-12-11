export type BeatArr = [number, number, number];

export interface Frac {
  n: number;
  d: number;
}

export interface McTimePoint {
  beat: BeatArr;
  bpm: number;
  [key: string]: unknown;
}

export interface McEffectPoint {
  beat: BeatArr;
  hs?: number;
  sign?: number;
  showbar?: number;
  ggt?: number;
  scroll?: number;
  jump?: unknown;
  [key: string]: unknown;
}

export interface McNote {
  beat: BeatArr;
  column?: number;
  style?: number;
  endbeat?: BeatArr;
  hits?: number;
  sound?: string;
  vol?: number;
  offset?: number;
  type?: number;
  [key: string]: unknown;
}

export interface McMeta {
  $ver?: number;
  creator?: string;
  background?: string;
  version?: string;
  preview?: number;
  id?: number;
  mode?: number;
  time?: number;
  song?: {
    title?: string;
    artist?: string;
    id?: number;
    titleorg?: string;
    artistorg?: string;
    org?: { title?: string; artist?: string; [key: string]: unknown };
    [key: string]: unknown;
  };
  mode_ext?: {
    bar_begin?: number | BeatArr;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface McChart {
  meta: McMeta;
  time: McTimePoint[];
  effect?: McEffectPoint[];
  note: McNote[];
  extra?: {
    test?: {
      divide?: number;
      speed?: number;
      save?: number;
      lock?: number;
      edit_mode?: number;
      [key: string]: unknown;
    };
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export type Keybinds = Record<string, string>;

declare module 'encoding-japanese' {
  export function stringToCode(str: string): number[];
  export function convert(
    data: number[],
    options: { to: string; from?: string }
  ): number[];
}
