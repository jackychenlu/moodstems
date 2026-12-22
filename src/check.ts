import { levelAt, loopFrames, type Project, type Stem } from './format.js';

export type Finding =
  /** Ends early: the rest of the loop is silent. `seconds` is how much is missing. */
  | { kind: 'short'; seconds: number }
  /** Runs past the loop: the rest is cut. */
  | { kind: 'long'; seconds: number }
  /** A little too long, and silent at the start by about as much. Typical of MP3 and AAC files. */
  | { kind: 'padded'; seconds: number }
  /** The length fits this number of bars, so the stem can repeat. */
  | { kind: 'repeats'; bars: number }
  | { kind: 'silent' };

const TOLERANCE = 0.002;
const QUIET = 0.001;

/** Compares one decoded file with the loop it has to fill. */
export function checkStem(channels: Float32Array[], sampleRate: number, project: Project, stem: Stem): Finding | null {
  const length = channels[0].length;
  let first = length;
  for (const channel of channels) {
    const loud = channel.findIndex((sample) => Math.abs(sample) > QUIET);
    if (loud >= 0) first = Math.min(first, loud);
  }
  if (first === length) return { kind: 'silent' };

  const perBar = loopFrames(project, sampleRate) / project.bars / sampleRate;
  const seconds = length / sampleRate - (stem.offset ?? 0);
  const extra = seconds - perBar * (stem.bars ?? project.bars);
  if (Math.abs(extra) <= TOLERANCE) return null;

  if (stem.bars === undefined) {
    const bars = Math.round(seconds / perBar);
    const fits = bars >= 1 && bars < project.bars && project.bars % bars === 0;
    if (fits && Math.abs(seconds - bars * perBar) < 0.15) return { kind: 'repeats', bars };
  }
  if (extra < 0) return { kind: 'short', seconds: -extra };
  const quiet = first / sampleRate - (stem.offset ?? 0);
  if (extra < 0.2 && quiet > 0.005) return { kind: 'padded', seconds: Math.min(extra, quiet) };
  // Encoders leave a little silence at the end too. Losing that is nothing to report.
  return extra > 0.1 ? { kind: 'long', seconds: extra } : null;
}

/** The loudest sample of the full mix at one intensity. Above 1 it distorts. */
export function mixPeak(project: Project, stems: Float32Array[][], intensity: number): number {
  const gains = project.stems.map((stem) => project.gain * levelAt(stem.levels, project.moods, intensity));
  const used = stems.map((channels, i) => ({ channels, gain: gains[i] })).filter(({ gain }) => gain > 0);
  let peak = 0;
  for (let c = 0; c < 2; c++) {
    const parts = used.map(({ channels, gain }) => ({ data: channels[Math.min(c, channels.length - 1)], gain }));
    const frames = Math.max(0, ...parts.map(({ data }) => data.length));
    for (let i = 0; i < frames; i++) {
      let sum = 0;
      for (const { data, gain } of parts) sum += data[i] * gain;
      if (sum > peak) peak = sum; else if (-sum > peak) peak = -sum;
    }
  }
  return peak;
}
