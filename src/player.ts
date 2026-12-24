import { bakeStem } from './bake.js';
import { introFrames, levelAt, loopFrames, parseProject, partsOf, secondsPerBeat, type Project, type SwitchOn } from './format.js';

/** Changes are scheduled this far ahead, so the audio thread always has them in time. */
const LOOKAHEAD = 0.03;
/** The shortest fade. Anything quicker clicks. */
const MIN_FADE = 0.01;
/** How fast the loop makes room for a hit, and how fast it comes back. */
const DUCK = 0.03;
const UNDUCK = 0.4;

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

export interface PlayOptions {
  /** Seconds into the loop. Skips the intro. */
  from?: number;
  /** False starts with the loop itself. */
  intro?: boolean;
}

export interface EndOptions {
  /** When the loop gives way. The next bar unless you say otherwise. */
  on?: SwitchOn;
  /** Length of the loop's fade in seconds. Short when there is an ending to take over. */
  fade?: number;
}

export interface HitOptions {
  /** When it starts, instead of what the project says. */
  on?: SwitchOn;
  /** Extra gain for this one time. */
  gain?: number;
}

/** Audio for the parts that play once, in the order of the project. */
export interface Extras {
  intro?: AudioBuffer;
  ending?: AudioBuffer;
  hits?: AudioBuffer[];
}

export interface PlayerOptions {
  /** Where the music goes. Defaults to the speakers. */
  output?: AudioNode;
  extras?: Extras;
}

interface Voice { source: AudioBufferSourceNode; fader: Fader }
/** Something that plays once and can still be cut short. */
interface Shot { source: AudioBufferSourceNode; fader: Fader; until: number }

/** Plays every stem as one sample-locked loop and moves their volumes with the mood. */
export class Player {
  readonly project: Project;
  /** Exact length of the loop in seconds. */
  readonly duration: number;
  private buffers: AudioBuffer[];
  private master: GainNode;
  /** Between the loop and the master: turned down while a hit asks for room. */
  private room: GainNode;
  private roomFader: Fader;
  private ducked = { until: 0, level: 1 };
  private extras: Extras;
  private shots: Shot[] = [];
  private introShot: Shot | null = null;
  /** A loop that is on its way out after end(). */
  private leaving: { fader: Fader; sources: AudioBufferSourceNode[]; until: number } | null = null;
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
    this.extras = options.extras ?? {};
    for (const [part, buffer] of [
      [project.intro, this.extras.intro], [project.ending, this.extras.ending],
      ...(project.hits ?? []).map((hit, i) => [hit, this.extras.hits?.[i]] as const),
    ] as const) {
      if (!part) continue;
      if (!buffer) throw new Error(`No audio was given for ${part.file}`);
      if (buffer.sampleRate !== context.sampleRate) throw new Error(`${part.file} was decoded at ${buffer.sampleRate} Hz, but this audio context runs at ${context.sampleRate} Hz`);
    }
    this.muted = project.stems.map(() => false);
    this.target = project.moods[0].at;
    this.master = context.createGain();
    this.master.connect(options.output ?? context.destination);
    this.room = context.createGain();
    this.room.connect(this.master);
    this.roomFader = new Fader(this.room.gain, 1, context.currentTime);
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

  /** Seconds until the intro is over and the loop starts. 0 without an intro. */
  get introLeft(): number {
    return this.playing && this.introShot ? Math.max(0, this.startedAt - this.context.currentTime) : 0;
  }

  /** Where the loop is. Bars and beats count from 0, and stay there during an intro. */
  get position(): { seconds: number; bar: number; beat: number } {
    if (!this.playing) return { seconds: 0, bar: 0, beat: 0 };
    const latency = (this.context as AudioContext).outputLatency || 0;
    const seconds = Math.max(0, this.context.currentTime - latency - this.startedAt) % this.duration;
    const beats = Math.floor((seconds / this.duration) * this.project.bars * this.project.beatsPerBar + 1e-6);
    return { seconds, bar: Math.floor(beats / this.project.beatsPerBar), beat: beats % this.project.beatsPerBar };
  }

  /** Starts the intro, if there is one, and then the loop. Call it from a click or tap: browsers keep audio off until then. */
  play(options: PlayOptions = {}): void {
    const { context } = this;
    this.wake();
    if (this.playing) return;
    this.silence(0.05); // whatever is left of the last time
    const rate = context.sampleRate;
    const start = Math.ceil((context.currentTime + LOOKAHEAD) * rate) / rate;
    const from = Math.floor((((options.from ?? 0) % this.duration) + this.duration) % this.duration * rate) / rate;

    const node = context.createGain();
    node.connect(this.room);
    const fader = new Fader(node.gain, 0, start);
    fader.rampTo(this.project.gain, start, MIN_FADE, context.currentTime);
    this.gate = { node, fader };
    const withIntro = this.extras.intro && this.project.intro && options.from === undefined && options.intro !== false;
    const loop = withIntro ? start + introFrames(this.project, rate) / rate : start;
    if (withIntro) this.shoot(this.extras.intro!, this.project.gain * this.project.intro!.gain, start);
    this.introShot = withIntro ? this.shots[this.shots.length - 1] : null;
    this.startedAt = loop - from;
    this.path = new Line(this.target, start);
    this.change = { from: this.target, start, end: start };
    this.voices = this.buffers.map((buffer, i) => {
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      const gain = context.createGain();
      source.connect(gain).connect(node);
      source.start(loop, from);
      return { source, fader: new Fader(gain.gain, this.level(i, this.target), start) };
    });
  }

  /** Fades out and stops. The next play() starts from the top. */
  stop(fade = 0.05): void {
    if (this.gate) this.leave(this.context.currentTime + LOOKAHEAD, Math.max(MIN_FADE, fade));
    this.silence(fade);
  }

  /**
   * Finishes the music: at the next bar the loop gives way to the ending. Without an ending the loop fades out.
   * `playing` is false from here on. Returns the seconds until the last sound is over.
   */
  end(options: EndOptions = {}): number {
    const now = this.context.currentTime;
    if (!this.gate) return Math.max(0, (this.leaving?.until ?? 0) - now, ...this.shots.map(({ until }) => until - now));
    const { ending } = this.project;
    const start = this.nextBoundary(options.on ?? 'bar', now + LOOKAHEAD);
    const fade = Math.max(MIN_FADE, options.fade ?? (ending ? 0.05 : this.project.fadeBeats * secondsPerBeat(this.project)));
    let until = start + fade;
    if (this.introShot && this.startedAt > start) {
      // The intro has not even finished. It leaves together with the loop.
      this.introShot.fader.rampTo(0, start, fade, now);
      this.introShot.source.stop(start + fade + 0.01);
    }
    if (ending) until = Math.max(until, this.shoot(this.extras.ending!, this.project.gain * ending.gain, start));
    this.leave(start, fade);
    return until - now;
  }

  /** Plays one of the project's hits on top of the music, in time with it. Works without the loop too. */
  hit(name: string, options: HitOptions = {}): void {
    const { hits = [] } = this.project;
    const index = hits.findIndex((item) => item.name === name);
    const hit = hits[index];
    if (!hit) throw new Error(`No hit called "${name}". This project has: ${hits.map((item) => item.name).join(', ') || 'none'}`);
    this.wake();
    const now = this.context.currentTime;
    const soon = now + LOOKAHEAD;
    const start = this.playing ? this.nextBoundary(options.on ?? hit.on, soon) : soon;
    const until = this.shoot(this.extras.hits![index], this.project.gain * hit.gain * (options.gain ?? 1), start);
    if (hit.duck >= 1) return;
    // Two hits at once: the quieter level and the later end count.
    const together = this.ducked.until > start;
    this.ducked = { until: Math.max(until, together ? this.ducked.until : 0), level: Math.min(hit.duck, together ? this.ducked.level : 1) };
    this.roomFader.rampTo(this.ducked.level, start, DUCK, now);
    this.roomFader.rampTo(1, Math.max(this.ducked.until, start + DUCK), UNDUCK, now);
  }

  /** Browsers keep audio asleep until a click or a tap. */
  private wake(): void {
    const { context } = this;
    if (context.state !== 'running' && 'close' in context) (context as AudioContext).resume().catch(() => {});
  }

  /** Lets the loop fade from `start` and forgets about it. */
  private leave(start: number, fade: number): void {
    const { node, fader } = this.gate!;
    fader.rampTo(0, start, fade, this.context.currentTime);
    const sources = this.voices.map(({ source }) => source);
    for (const source of sources) source.stop(start + fade + 0.01);
    if (sources[0]) sources[0].onended = () => node.disconnect();
    this.leaving = { fader, sources, until: start + fade };
    this.voices = [];
    this.gate = null;
  }

  /** Cuts everything that is still sounding or waiting to, except a loop that plays on. */
  private silence(fade: number): void {
    const now = this.context.currentTime;
    const start = now + LOOKAHEAD;
    const seconds = Math.max(MIN_FADE, fade);
    const over = start + seconds;
    if (this.leaving && this.leaving.until > over) {
      this.leaving.fader.rampTo(0, start, seconds, now);
      for (const source of this.leaving.sources) source.stop(over + 0.01);
    }
    this.leaving = null;
    for (const { source, fader, until } of this.shots) {
      if (until <= start) continue;
      fader.rampTo(0, start, seconds, now);
      source.stop(over + 0.01);
    }
    this.shots = [];
    if (this.ducked.until > now) this.roomFader.rampTo(1, start, seconds, now);
    this.ducked = { until: 0, level: 1 };
  }

  /** Plays a buffer once from `start`. Returns when it is over. */
  private shoot(buffer: AudioBuffer, gain: number, start: number): number {
    const { context } = this;
    const node = context.createGain();
    node.connect(this.master);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(node);
    source.onended = () => node.disconnect();
    source.start(start);
    const until = start + buffer.duration;
    this.shots = this.shots.filter((shot) => shot.until > context.currentTime);
    this.shots.push({ source, fader: new Fader(node.gain, gain, context.currentTime), until });
    return until;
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

/** Picks the parts that play once out of a list in the order of `partsOf`. */
export function sortExtras(project: Project, buffers: AudioBuffer[]): Extras {
  const rest = buffers.slice(project.stems.length);
  return { intro: project.intro && rest.shift(), ending: project.ending && rest.shift(), hits: rest };
}

/** Loads a MoodStems JSON file and the audio files beside it. */
export async function loadMoodStems(url: string, options: LoadOptions = {}): Promise<Player> {
  const context = options.context ?? new AudioContext();
  const base = new URL(url, globalThis.location?.href);
  const response = await fetch(base);
  if (!response.ok) throw new Error(`Could not load ${url} (HTTP ${response.status})`);
  const project = parseProject(await response.json());
  const buffers = await Promise.all(partsOf(project).map(async ({ file }) => {
    const audio = await fetch(new URL(file, base));
    if (!audio.ok) throw new Error(`Could not load ${file} (HTTP ${audio.status})`);
    try {
      return await context.decodeAudioData(await audio.arrayBuffer());
    } catch {
      throw new Error(`This browser could not decode ${file}`);
    }
  }));
  return new Player(context, project, buffers.slice(0, project.stems.length), { ...options, extras: sortExtras(project, buffers) });
}
