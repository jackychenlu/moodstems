import { bakeStem } from './bake.js';
import { levelAt, loopFrames, parseProject, secondsPerBeat, type Project, type SwitchOn } from './format.js';

/** Changes are scheduled this far ahead, so the audio thread always has them in time. */
const LOOKAHEAD = 0.03;
/** The shortest fade. Anything quicker clicks. */
const MIN_FADE = 0.01;

/** A value that moves along straight lines over time and can be cut and sent elsewhere at any point. */
class Line {
  private points: { time: number; value: number }[];

  constructor(value: number, time: number) {
    this.points = [{ time, value }];
  }

  at(time: number): number {
    const after = this.points.findIndex((point) => point.time > time);
    if (after === 0) return this.points[0].value;
    if (after < 0) return this.points[this.points.length - 1].value;
    const a = this.points[after - 1];
    const b = this.points[after];
    return a.value + (b.value - a.value) * ((time - a.time) / (b.time - a.time));
  }

  /** Follows the line so far up to `start`, then heads for `value`. Returns the value at the cut. */
  bend(value: number, start: number, seconds: number, now: number): number {
    const held = this.at(start);
    const kept = this.points.filter((point) => point.time <= start);
    while (kept.length > 1 && kept[1].time <= now) kept.shift();
    this.points = [...kept, { time: start, value: held }, { time: start + seconds, value }];
    return held;
  }
}

/**
 * Drives one gain along a Line.
 *
 * A fade can be interrupted halfway by another one. Not every browser has cancelAndHoldAtTime, so this works
 * out the value at the cut itself, pins it there first, and only then removes what came after. The gain
 * follows the same line up to the cut whatever the audio thread sees in between.
 */
class Fader {
  private line: Line;

  constructor(private param: AudioParam, value: number, time: number) {
    param.setValueAtTime(value, time);
    this.line = new Line(value, time);
  }

  rampTo(value: number, start: number, seconds: number, now: number): void {
    const held = this.line.bend(value, start, seconds, now);
    this.param.linearRampToValueAtTime(held, start);
    this.param.cancelScheduledValues(start + 1e-6);
    this.param.linearRampToValueAtTime(value, start + seconds);
  }
}

export interface ChangeOptions {
  /** When the change starts. A mood waits for the project's own setting; an intensity starts now. */
  on?: SwitchOn;
  /** Length of the fade in seconds. */
  fade?: number;
}

export interface PlayerOptions {
  /** Where the music goes. Defaults to the speakers. */
  output?: AudioNode;
}

interface Voice { source: AudioBufferSourceNode; fader: Fader }

/** Plays every stem as one sample-locked loop and moves their volumes with the mood. */
export class Player {
  readonly project: Project;
  /** Exact length of the loop in seconds. */
  readonly duration: number;
  private buffers: AudioBuffer[];
  private master: GainNode;
  private muted: boolean[];
  private target: number;
  private voices: Voice[] = [];
  private gate: { node: GainNode; fader: Fader } | null = null;
  private startedAt = 0;
  /** The intensity over time, for anyone drawing it. */
  private path = new Line(0, 0);
  private change = { from: 0, start: 0, end: 0 };

  constructor(readonly context: BaseAudioContext, project: Project, sources: AudioBuffer[], options: PlayerOptions = {}) {
    if (sources.length !== project.stems.length) throw new Error(`Expected ${project.stems.length} audio buffers, got ${sources.length}`);
    this.project = project;
    const frames = loopFrames(project, context.sampleRate);
    this.duration = frames / context.sampleRate;
    this.buffers = sources.map((source, i) => {
      if (source.sampleRate !== context.sampleRate) throw new Error(`${project.stems[i].file} was decoded at ${source.sampleRate} Hz, but this audio context runs at ${context.sampleRate} Hz`);
      const channels = Array.from({ length: source.numberOfChannels }, (_, c) => source.getChannelData(c));
      const buffer = context.createBuffer(channels.length, frames, context.sampleRate);
      bakeStem(channels, context.sampleRate, project, project.stems[i]).forEach((data, c) => buffer.copyToChannel(data, c));
      return buffer;
    });
    this.muted = project.stems.map(() => false);
    this.target = project.moods[0].at;
    this.master = context.createGain();
    this.master.connect(options.output ?? context.destination);
  }

  get playing(): boolean { return this.gate !== null; }

  /** The intensity the music is at or heading to. */
  get intensity(): number { return this.target; }

  /** The mood closest to the current intensity. */
  get mood(): string {
    const { moods } = this.project;
    return moods.reduce((best, mood) => (Math.abs(mood.at - this.target) < Math.abs(best.at - this.target) ? mood : best)).name;
  }

  /** Seconds until the last requested change starts. 0 once it has. */
  get waiting(): number {
    return this.playing ? Math.max(0, this.change.start - this.context.currentTime) : 0;
  }

  /** The intensity you hear right now, partway through a change if there is one. */
  get heard(): number {
    return this.playing ? this.path.at(this.context.currentTime) : this.target;
  }

  /** Volume of all the music, 0 to 1 and up. */
  get volume(): number { return this.volumeValue; }
  set volume(value: number) {
    this.volumeValue = value;
    this.master.gain.setTargetAtTime(value, this.context.currentTime, 0.02);
  }
  private volumeValue = 1;

  /** Where the loop is. Bars and beats count from 0. */
  get position(): { seconds: number; bar: number; beat: number } {
    if (!this.playing) return { seconds: 0, bar: 0, beat: 0 };
    const latency = (this.context as AudioContext).outputLatency || 0;
    const seconds = Math.max(0, this.context.currentTime - latency - this.startedAt) % this.duration;
    const beats = Math.floor((seconds / this.duration) * this.project.bars * this.project.beatsPerBar + 1e-6);
    return { seconds, bar: Math.floor(beats / this.project.beatsPerBar), beat: beats % this.project.beatsPerBar };
  }

  /** Starts the loop. Call it from a click or tap: browsers keep audio off until then. */
  play(options: { from?: number } = {}): void {
    const { context } = this;
    if (context.state !== 'running' && 'close' in context) (context as AudioContext).resume().catch(() => {});
    if (this.playing) return;
    const rate = context.sampleRate;
    const start = Math.ceil((context.currentTime + LOOKAHEAD) * rate) / rate;
    const from = Math.floor((((options.from ?? 0) % this.duration) + this.duration) % this.duration * rate) / rate;

    const node = context.createGain();
    node.connect(this.master);
    const fader = new Fader(node.gain, 0, start);
    fader.rampTo(this.project.gain, start, MIN_FADE, context.currentTime);
    this.gate = { node, fader };
    this.startedAt = start - from;
    this.path = new Line(this.target, start);
    this.change = { from: this.target, start, end: start };
    this.voices = this.buffers.map((buffer, i) => {
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      const gain = context.createGain();
      source.connect(gain).connect(node);
      source.start(start, from);
      return { source, fader: new Fader(gain.gain, this.level(i, this.target), start) };
    });
  }

  /** Fades out and stops. The next play() starts from the top. */
  stop(fade = 0.05): void {
    if (!this.gate) return;
    const now = this.context.currentTime;
    const seconds = Math.max(MIN_FADE, fade);
    this.gate.fader.rampTo(0, now + LOOKAHEAD, seconds, now);
    for (const { source } of this.voices) source.stop(now + LOOKAHEAD + seconds + 0.01);
    const { node } = this.gate;
    if (this.voices[0]) this.voices[0].source.onended = () => node.disconnect();
    this.voices = [];
    this.gate = null;
  }

  /** Moves to a mood by name. */
  setMood(name: string, options: ChangeOptions = {}): void {
    const mood = this.project.moods.find((item) => item.name === name);
    if (!mood) throw new Error(`No mood called "${name}". This project has: ${this.project.moods.map((item) => item.name).join(', ')}`);
    this.moveTo(mood.at, options.on ?? this.project.switchOn, options.fade ?? this.project.fadeBeats * secondsPerBeat(this.project));
  }

  /** Moves to any point from 0 to 1, for games that already track how tense things are. */
  setIntensity(intensity: number, options: ChangeOptions = {}): void {
    if (!Number.isFinite(intensity)) throw new Error(`Intensity must be a number from 0 to 1, not ${intensity}`);
    this.moveTo(Math.min(1, Math.max(0, intensity)), options.on ?? 'now', options.fade ?? 0.15);
  }

  /** Silences one stem, by name or index, without touching the project. */
  mute(stem: string | number, muted = true): void {
    const index = typeof stem === 'number' ? stem : this.project.stems.findIndex((item) => item.name === stem);
    if (!this.project.stems[index]) throw new Error(`No stem called "${stem}"`);
    this.muted[index] = muted;
    this.refresh();
  }

  /** Applies levels that were edited in `project.stems` while the music plays. */
  refresh(): void {
    if (!this.playing) return;
    const now = this.context.currentTime;
    const soon = now + LOOKAHEAD;
    const { from, start, end } = this.change;
    this.voices.forEach(({ fader }, i) => {
      if (start > soon) {
        // A mood change is still waiting for its bar: fix the level now, then put the change back.
        fader.rampTo(this.level(i, from), soon, 0.05, now);
        fader.rampTo(this.level(i, this.target), start, end - start, now);
      } else {
        fader.rampTo(this.level(i, this.target), soon, Math.max(0.05, end - soon), now);
      }
    });
  }

  private level(index: number, intensity: number): number {
    return this.muted[index] ? 0 : levelAt(this.project.stems[index].levels, this.project.moods, intensity);
  }

  private moveTo(intensity: number, on: SwitchOn, fade: number): void {
    if (!this.playing) {
      this.target = intensity;
      return;
    }
    const now = this.context.currentTime;
    const start = this.nextBoundary(on, now + LOOKAHEAD);
    // Games tend to call this every frame. Asking again for the same thing must not restart the fade.
    if (intensity === this.target && start >= this.change.start) return;
    const seconds = Math.max(MIN_FADE, fade);
    this.change = { from: this.path.bend(intensity, start, seconds, now), start, end: start + seconds };
    this.target = intensity;
    this.voices.forEach(({ fader }, i) => fader.rampTo(this.level(i, intensity), start, seconds, now));
  }

  /** The first beat, bar or loop start at or after `time`. */
  private nextBoundary(on: SwitchOn, time: number): number {
    if (on === 'now') return time;
    const { bars, beatsPerBar } = this.project;
    const unit = on === 'loop' ? this.duration : on === 'bar' ? this.duration / bars : this.duration / (bars * beatsPerBar);
    return this.startedAt + Math.ceil((time - this.startedAt) / unit - 1e-6) * unit;
  }
}

export interface LoadOptions extends PlayerOptions {
  /** Your game's audio context. One is made if you leave it out. */
  context?: BaseAudioContext;
}

/** Loads a MoodStems JSON file and the audio files beside it. */
export async function loadMoodStems(url: string, options: LoadOptions = {}): Promise<Player> {
  const context = options.context ?? new AudioContext();
  const base = new URL(url, globalThis.location?.href);
  const response = await fetch(base);
  if (!response.ok) throw new Error(`Could not load ${url} (HTTP ${response.status})`);
  const project = parseProject(await response.json());
  const buffers = await Promise.all(project.stems.map(async ({ file }) => {
    const audio = await fetch(new URL(file, base));
    if (!audio.ok) throw new Error(`Could not load ${file} (HTTP ${audio.status})`);
    try {
      return await context.decodeAudioData(await audio.arrayBuffer());
    } catch {
      throw new Error(`This browser could not decode ${file}`);
    }
  }));
  return new Player(context, project, buffers, options);
}
