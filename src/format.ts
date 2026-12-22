/** When a mood change is allowed to begin. */
export type SwitchOn = 'now' | 'beat' | 'bar' | 'loop';

export interface Mood {
  name: string;
  /** Where this mood sits on the 0 to 1 intensity scale. */
  at: number;
}

export interface Stem {
  name: string;
  /** Audio file, relative to the JSON file. */
  file: string;
  /** One gain from 0 to 1 per mood, in the order of `moods`. */
  levels: number[];
  /** Seconds to skip at the start of the file, such as MP3 padding. */
  offset?: number;
  /** Length of this file in bars, when it is shorter than the project and repeats. */
  bars?: number;
}

export interface Project {
  format: 'moodstems';
  version: 1;
  name: string;
  bpm: number;
  beatsPerBar: number;
  /** Length of the loop. */
  bars: number;
  switchOn: SwitchOn;
  /** Length of a mood change, in beats. */
  fadeBeats: number;
  /** Overall gain. */
  gain: number;
  moods: Mood[];
  stems: Stem[];
}

const SWITCH_ON = ['now', 'beat', 'bar', 'loop'];

/** Checks a parsed JSON file and returns it as a Project. Throws one error that lists every problem. */
export function parseProject(input: unknown): Project {
  const problems: string[] = [];
  const say = (where: string, what: string) => { problems.push(`${where} ${what}`); };
  const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
  const number = (value: unknown, where: string, min: number, max: number, whole = false): number => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (whole && !Number.isInteger(value))) {
      say(where, `must be a ${whole ? 'whole ' : ''}number from ${min} to ${max}`);
      return min;
    }
    return value;
  };
  const text = (value: unknown, where: string): string => {
    if (typeof value !== 'string' || value.trim() === '') { say(where, 'must be a non-empty string'); return ''; }
    return value;
  };

  if (!isObject(input)) throw new Error('Not a MoodStems file: expected a JSON object');
  if (input.format !== 'moodstems') throw new Error('Not a MoodStems file: "format" must be "moodstems"');
  if (input.version !== 1) throw new Error(`This player reads MoodStems version 1, not ${JSON.stringify(input.version)}`);

  const bars = number(input.bars, 'bars', 1, 512, true);
  const moodList = Array.isArray(input.moods) ? input.moods : [];
  if (moodList.length < 1 || moodList.length > 8) say('moods', 'must list 1 to 8 moods');
  const moods = moodList.map((mood: unknown, i): Mood => {
    const where = `moods[${i}]`;
    if (!isObject(mood)) { say(where, 'must be an object'); return { name: '', at: 0 }; }
    return { name: text(mood.name, `${where}.name`), at: number(mood.at, `${where}.at`, 0, 1) };
  });
  moods.forEach((mood, i) => {
    if (i > 0 && mood.at <= moods[i - 1].at) say(`moods[${i}].at`, 'must be higher than the mood before it');
    if (moods.findIndex((other) => other.name === mood.name) !== i) say(`moods[${i}].name`, `"${mood.name}" is used twice`);
  });

  if (!Array.isArray(input.stems)) say('stems', 'must be a list');
  const stems = (Array.isArray(input.stems) ? input.stems : []).map((stem: unknown, i): Stem => {
    const where = `stems[${i}]`;
    if (!isObject(stem)) { say(where, 'must be an object'); return { name: '', file: '', levels: [] }; }
    const levels = Array.isArray(stem.levels) ? stem.levels : [];
    if (levels.length !== moods.length) say(`${where}.levels`, `must have ${moods.length} numbers, one per mood`);
    const out: Stem = {
      name: text(stem.name, `${where}.name`),
      file: text(stem.file, `${where}.file`),
      levels: levels.map((level: unknown, j) => number(level, `${where}.levels[${j}]`, 0, 1)),
    };
    if (stem.offset !== undefined) out.offset = number(stem.offset, `${where}.offset`, 0, 60);
    if (stem.bars !== undefined) {
      out.bars = number(stem.bars, `${where}.bars`, 1, 512, true);
      if (bars % out.bars !== 0) say(`${where}.bars`, `must divide the project's ${bars} bars evenly`);
    }
    return out;
  });

  if (!SWITCH_ON.includes(input.switchOn as string)) say('switchOn', `must be one of ${SWITCH_ON.join(', ')}`);
  const project: Project = {
    format: 'moodstems',
    version: 1,
    name: text(input.name, 'name'),
    bpm: number(input.bpm, 'bpm', 20, 400),
    beatsPerBar: number(input.beatsPerBar, 'beatsPerBar', 1, 32, true),
    bars,
    switchOn: input.switchOn as SwitchOn,
    fadeBeats: number(input.fadeBeats, 'fadeBeats', 0, 64),
    gain: input.gain === undefined ? 1 : number(input.gain, 'gain', 0, 4),
    moods,
    stems,
  };
  if (problems.length > 0) throw new Error(`This MoodStems file has problems:\n- ${problems.join('\n- ')}`);
  return project;
}

/** The gain of one stem at an intensity, in a straight line between the moods on either side. */
export function levelAt(levels: readonly number[], moods: readonly Mood[], intensity: number): number {
  if (intensity <= moods[0].at) return levels[0];
  for (let i = 1; i < moods.length; i++) {
    const from = moods[i - 1].at;
    const to = moods[i].at;
    if (intensity <= to) return levels[i - 1] + (levels[i] - levels[i - 1]) * ((intensity - from) / (to - from));
  }
  return levels[moods.length - 1];
}

export const secondsPerBeat = (project: Project): number => 60 / project.bpm;

/** The loop as a whole number of samples. Every stem is cut to exactly this length. */
export const loopFrames = (project: Project, sampleRate: number): number =>
  Math.round(project.bars * project.beatsPerBar * secondsPerBeat(project) * sampleRate);
