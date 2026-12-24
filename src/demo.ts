import type { Project } from './format.js';

/**
 * "Night Watch": eight bars in D minor, written and synthesised here from sine waves and noise.
 * No samples and no recordings, so it is covered by this repository's licence like the rest of the code.
 */
export const demoProject = (): Project => ({
  format: 'moodstems',
  version: 1,
  name: 'Night Watch',
  bpm: 100,
  beatsPerBar: 4,
  bars: 8,
  switchOn: 'bar',
  fadeBeats: 2,
  gain: 0.9,
  moods: [{ name: 'calm', at: 0 }, { name: 'tense', at: 0.5 }, { name: 'battle', at: 1 }],
  stems: [
    { name: 'mist', file: 'mist.wav', levels: [0.9, 0.7, 0.45] },
    { name: 'bells', file: 'bells.wav', levels: [0.8, 0.35, 0.15] },
    { name: 'pulse', file: 'pulse.wav', levels: [0, 0.8, 0.9] },
    { name: 'clock', file: 'clock.wav', levels: [0, 0.7, 0.45] },
    { name: 'drums', file: 'drums.wav', levels: [0, 0.12, 1] },
    { name: 'horns', file: 'horns.wav', levels: [0, 0, 0.85] },
  ],
  ending: { file: 'nightfall.wav', gain: 0.9 },
  hits: [{ name: 'alarm', file: 'alarm.wav', gain: 0.8, on: 'beat', duck: 0.5 }],
});

const BEATS = 32;
const CHORDS = [
  [38, 53, 57, 62], // Dm
  [38, 53, 57, 65], // Dm
  [34, 53, 58, 62], // Bb
  [41, 53, 57, 60], // F
  [43, 55, 58, 62], // Gm
  [38, 53, 57, 62], // Dm
  [33, 52, 57, 62], // Asus
  [33, 52, 55, 61], // A7
];
const pitch = (midi: number): number => 440 * 2 ** ((midi - 69) / 12);

/** A note that runs past the end of the loop carries on at the start, so the loop has no seam to hide. */
class Tape {
  readonly left: Float32Array<ArrayBuffer>;
  readonly right: Float32Array<ArrayBuffer>;
  readonly beat: number;
  constructor(readonly rate: number, readonly frames: number, beats = BEATS) {
    this.left = new Float32Array(frames);
    this.right = new Float32Array(frames);
    this.beat = frames / beats;
  }

  note(beat: number, seconds: number, pan: number, voice: (time: number, index: number) => number): void {
    const start = Math.round(beat * this.beat);
    const length = Math.floor(seconds * this.rate);
    const l = Math.cos(((pan + 1) * Math.PI) / 4);
    const r = Math.sin(((pan + 1) * Math.PI) / 4);
    for (let i = 0; i < length; i++) {
      const at = (start + i) % this.frames;
      const sample = voice(i / this.rate, i);
      this.left[at] += sample * l;
      this.right[at] += sample * r;
    }
  }

  /** Echoes that bounce between the sides. Two passes round the loop let them settle. */
  echo(beats: number, feedback: number, amount: number): void {
    const delay = Math.round(beats * this.beat);
    const wetL = new Float32Array(this.frames);
    const wetR = new Float32Array(this.frames);
    for (let i = 0; i < this.frames * 3; i++) {
      const at = i % this.frames;
      const from = (at - delay + this.frames) % this.frames;
      wetL[at] = (this.right[from] + wetR[from]) * feedback;
      wetR[at] = (this.left[from] + wetL[from]) * feedback;
    }
    for (let i = 0; i < this.frames; i++) {
      this.left[i] += wetL[i] * amount;
      this.right[i] += wetR[i] * amount;
    }
  }

  finish(peak: number): Float32Array<ArrayBuffer>[] {
    let loudest = 0;
    for (const side of [this.left, this.right]) for (let i = 0; i < side.length; i++) loudest = Math.max(loudest, Math.abs(side[i]));
    for (const side of [this.left, this.right]) for (let i = 0; i < side.length; i++) side[i] *= peak / loudest;
    return [this.left, this.right];
  }
}

/** One cycle of a waveform from its harmonics, read with interpolation. */
function wave(harmonics: number[]): (phase: number) => number {
  const size = 2048;
  const table = new Float32Array(size + 1);
  harmonics.forEach((level, h) => {
    for (let i = 0; i <= size; i++) table[i] += level * Math.sin((2 * Math.PI * (h + 1) * i) / size);
  });
  return (phase) => {
    const x = (phase - Math.floor(phase)) * size;
    const i = Math.floor(x);
    return table[i] + (table[i + 1] - table[i]) * (x - i);
  };
}

/** The same noise every time, so the demo is the same file on every machine. */
function noise(seed: number): () => number {
  let state = seed;
  return () => {
    state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
    return (state >>> 0) / 2147483648 - 1;
  };
}

const swell = (time: number, length: number, attack: number, release: number): number =>
  Math.min(1, time / attack) * Math.min(1, Math.max(0, (length - time) / release));

/** A big drum: a sine that drops in pitch, with a little noise at the start. */
function boom(tape: Tape, hiss: () => number, beat: number, level: number, low: number, pan = 0): void {
  tape.note(beat, 0.9, pan, (t) => {
    const phase = low * t + (low * 1.4 * (1 - Math.exp(-28 * t))) / 28;
    return level * Math.min(1, t / 0.0015) * (Math.sin(2 * Math.PI * phase) * Math.exp(-5.2 * t) + 0.22 * hiss() * Math.exp(-70 * t));
  });
}

/** How long the parts that play once are, in beats. */
const ONCE: Record<string, number> = { nightfall: 8, alarm: 4 };

const parts: Record<string, (tape: Tape) => Float32Array<ArrayBuffer>[]> = {
  mist(tape) {
    const soft = wave([1, 0.5, 0.28, 0.12, 0.08, 0.03]);
    const seconds = (tape.beat * 4) / tape.rate;
    CHORDS.forEach((chord, bar) => {
      const length = seconds + 0.9;
      [chord[0] + 12, ...chord.slice(1)].forEach((midi, n) => {
        for (const [detune, pan] of [[-0.07, -0.7], [0.06, 0.7]]) {
          const f = pitch(midi + detune);
          const start = n * 0.21 + pan;
          tape.note(bar * 4, length, pan, (t) => soft(f * t + start) * swell(t, length, 0.7, 0.9) * (0.85 + 0.15 * Math.sin(2 * Math.PI * 0.4 * t + n)));
        }
      });
    });
    return tape.finish(0.34);
  },

  bells(tape) {
    const tune: [number, number, number][] = [
      [0, 74, 1], [1.5, 77, 0.7], [3, 81, 0.8], [6, 76, 0.7], [7, 77, 0.5],
      [8, 74, 0.9], [9.5, 70, 0.6], [11, 77, 0.8], [13, 72, 0.7], [14.5, 69, 0.6],
      [16, 70, 0.9], [17.5, 74, 0.7], [19, 79, 0.8], [21, 77, 0.7], [22.5, 74, 0.5],
      [24, 76, 0.9], [25.5, 74, 0.6], [27, 69, 0.7], [28, 73, 0.9], [30, 76, 0.6],
    ];
    tune.forEach(([beat, midi, level], n) => {
      const f = pitch(midi) * 2 * Math.PI;
      tape.note(beat, 2.6, n % 2 ? 0.45 : -0.45, (t) => {
        const hit = Math.min(1, t / 0.003);
        return level * hit * (Math.sin(f * t) * Math.exp(-2.1 * t) + 0.35 * Math.sin(f * 2.76 * t) * Math.exp(-6 * t) + 0.14 * Math.sin(f * 5.4 * t) * Math.exp(-14 * t));
      });
    });
    tape.echo(0.75, 0.42, 0.55);
    return tape.finish(0.34);
  },

  pulse(tape) {
    const round = wave([1, 0.7, 0.5, 0.35, 0.2, 0.1]);
    for (let step = 0; step < BEATS * 2; step++) {
      const root = CHORDS[Math.floor(step / 8)][0];
      const midi = step % 8 === 7 ? root + 7 : step % 4 === 3 ? root + 12 : root;
      const f = pitch(midi);
      const level = step % 4 === 0 ? 1 : 0.72;
      tape.note(step / 2, 0.27, 0, (t) => level * round(f * t) * swell(t, 0.27, 0.006, 0.09) * Math.exp(-3 * t));
    }
    return tape.finish(0.42);
  },

  clock(tape) {
    const hiss = noise(7);
    for (let step = 0; step < BEATS * 4; step++) {
      const accent = step % 4 === 0 ? 1 : step % 4 === 2 ? 0.6 : 0.32;
      const f = 2 * Math.PI * (step % 8 === 0 ? 1850 : 1400);
      tape.note(step / 4, 0.07, step % 2 ? 0.35 : -0.35, (t) =>
        accent * Math.min(1, t / 0.0008) * (Math.sin(f * t) * Math.exp(-85 * t) + 0.35 * hiss() * Math.exp(-150 * t)));
    }
    return tape.finish(0.24);
  },

  drums(tape) {
    const hiss = noise(99);
    const hit = (beat: number, level: number, low: number, pan = 0) => boom(tape, hiss, beat, level, low, pan);
    const crack = (beat: number, level: number) => {
      let last = 0;
      tape.note(beat, 0.28, 0.1, (t) => {
        const now = hiss();
        const bright = now - last;
        last = now;
        return level * Math.min(1, t / 0.0008) * (0.42 * bright * Math.exp(-17 * t) + 0.5 * Math.sin(2 * Math.PI * 190 * t) * Math.exp(-26 * t));
      });
    };
    for (let bar = 0; bar < 8; bar++) {
      const b = bar * 4;
      hit(b, 1, 55); hit(b + 1.5, 0.7, 55); hit(b + 2.5, 0.85, 55);
      hit(b + 0.75, 0.4, 92, -0.5); hit(b + 3.25, 0.45, 92, -0.5); hit(b + 3.5, 0.5, 76, 0.5);
      crack(b + 1, 0.8); crack(b + 3, 0.9);
      if (bar % 4 === 3) for (let i = 0; i < 4; i++) crack(b + 3.25 + i * 0.1875, 0.35 + i * 0.12);
    }
    return tape.finish(0.6);
  },

  horns(tape) {
    const dark = wave([1, 0.8, 0.5, 0.25, 0.1]);
    const bright = wave([0.7, 0.9, 0.85, 0.7, 0.55, 0.4, 0.28, 0.2, 0.12]);
    const rhythm: [number, number][] = [[0, 0.7], [0.75, 0.3], [1.5, 0.3], [2, 1.2], [3.5, 0.4]];
    const beat = tape.beat / tape.rate;
    CHORDS.forEach((chord, bar) => {
      for (const [at, beats] of rhythm) {
        const length = beats * beat + 0.12;
        const stab = at === 0 || at === 2 ? 1 : 0.75;
        [chord[1], chord[2], chord[0] + 12].forEach((midi, n) => {
          const f = pitch(midi);
          tape.note(bar * 4 + at, length, [-0.4, 0.4, 0][n], (t) => {
            const open = Math.min(1, t / 0.05) * Math.exp(-2.2 * t);
            const phase = f * t + 0.0022 * Math.sin(2 * Math.PI * 5 * t) * f * 0.1;
            return stab * swell(t, length, 0.025, 0.1) * (dark(phase) * (1 - open) + bright(phase) * open);
          });
        });
      }
    });
    tape.echo(0.5, 0.25, 0.4);
    return tape.finish(0.36);
  },

  /** The ending: one drum, the home chord dying away, three bells climbing out of it. */
  nightfall(tape) {
    const soft = wave([1, 0.5, 0.28, 0.12, 0.08, 0.03]);
    boom(tape, noise(5), 0, 1.6, 55);
    [38, 50, 57, 62, 65].forEach((midi, n) => {
      const f = pitch(midi);
      tape.note(0, 4.4, (n - 2) * 0.3, (t) => soft(f * t + n * 0.21) * swell(t, 4.4, 0.02, 1.5) * Math.exp(-0.8 * t));
    });
    [74, 81, 86].forEach((midi, n) => {
      const f = pitch(midi) * 2 * Math.PI;
      tape.note(1 + n * 0.5, 2.8, n % 2 ? 0.45 : -0.45, (t) => 0.8 * Math.min(1, t / 0.003) * swell(t, 2.8, 0.001, 0.5) * (Math.sin(f * t) + 0.3 * Math.sin(f * 2.76 * t) * Math.exp(-6 * t)) * Math.exp(-1.8 * t));
    });
    return tape.finish(0.6);
  },

  /** A hit: two quick horn notes, the second one higher and longer, on top of a drum. */
  alarm(tape) {
    const bright = wave([0.7, 0.9, 0.85, 0.7, 0.55, 0.4, 0.28, 0.2, 0.12]);
    boom(tape, noise(3), 0, 1.4, 55);
    boom(tape, noise(4), 0.5, 1.4, 62);
    for (const [beat, seconds, chord] of [[0, 0.26, [50, 57, 62]], [0.5, 1.9, [57, 64, 69]]] as const) {
      chord.forEach((midi, n) => {
        const f = pitch(midi);
        tape.note(beat, seconds, [-0.4, 0.4, 0][n], (t) => 0.6 * bright(f * t) * swell(t, seconds, 0.02, seconds * 0.4) * Math.exp(-1.2 * t));
      });
    }
    return tape.finish(0.5);
  },
};

/** Synthesises one file of the demo, as left and right channels. */
export function demoStem(file: string, sampleRate: number): Float32Array<ArrayBuffer>[] {
  const project = demoProject();
  const name = file.replace('.wav', '');
  const beats = ONCE[name] ?? BEATS;
  return parts[name](new Tape(sampleRate, Math.round((beats * 60 * sampleRate) / project.bpm), beats));
}
