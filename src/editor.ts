import { checkStem, mixPeak } from './check.js';
import { demoProject, demoStem } from './demo.js';
import { bakeStem } from './bake.js';
import { levelAt, introFrames, loopFrames, parseProject, partsOf, secondsPerBeat, type Mood, type Project, type Stem, type SwitchOn } from './format.js';
import { Player, sortExtras } from './player.js';
import { texts, type Language, type Text } from './text.js';
import { encodeWav } from './wav.js';
import { readZip, writeZip, type ZipEntry } from './zip.js';

/** The player and the example page as text, put here by the build so the zip can include them. */
declare const PLAYER_SOURCE: string;
declare const EXAMPLE_PAGE: string;

interface Source {
  buffer: AudioBuffer;
  channels: Float32Array[];
  /** The file as the user gave it. Demo stems have none until they are exported. */
  bytes?: Uint8Array<ArrayBuffer>;
  demo?: boolean;
}

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

type Child = Node | string | null | undefined | false;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value as EventListener);
    else if (key in node) (node as unknown as Record<string, unknown>)[key] = value;
    else node.setAttribute(key, String(value));
  }
  node.append(...children.filter((child): child is Node | string => child !== null && child !== undefined && child !== false));
  return node;
}

let language: Language = /^zh/i.test(navigator.language) ? 'zh' : 'en';
try { language = (localStorage.getItem('moodstems-language') as Language | null) ?? language; } catch { /* private mode */ }
let t: Text = texts[language];

/** Names from the demo are shown in the reader's language. Anything the user typed stays as typed. */
const shown = (name: string): string => {
  const known = (t as unknown as Record<string, unknown>)[name];
  return ['calm', 'tense', 'battle', 'mist', 'bells', 'pulse', 'clock', 'drums', 'horns', 'alarm'].includes(name) ? String(known) : name;
};

const blank = (): Project => ({
  format: 'moodstems', version: 1, name: t.untitled, bpm: 120, beatsPerBar: 4, bars: 8, switchOn: 'bar', fadeBeats: 2, gain: 1,
  moods: [{ name: 'calm', at: 0 }, { name: 'tense', at: 0.5 }, { name: 'battle', at: 1 }], stems: [],
});

const AudioContextClass = window.AudioContext as typeof AudioContext | undefined;
const context = AudioContextClass ? new AudioContextClass() : null;
// iPhones mute web audio with the ringer switch unless the page says that it plays media.
try { (navigator as unknown as { audioSession: { type: string } }).audioSession.type = 'playback'; } catch { /* not supported */ }

let project = blank();
let player: Player | null = null;
let baked: Float32Array[][] = [];
let volume = 0.9;
let openStem = -1;
/** Decoded audio by the file name used in the project. */
let sources = new Map<string, Source>();
const muted = new Set<string>();
const solo = new Set<string>();
const past: { project: Project; sources: Map<string, Source> }[] = [];

// ---- State ----

function remember(): void {
  past.push({ project: structuredClone(project), sources: new Map(sources) });
  if (past.length > 100) past.shift();
  $<HTMLButtonElement>('undo').disabled = false;
}

function undo(): void {
  const last = past.pop();
  if (!last) return;
  ({ project, sources } = last);
  openStem = -1;
  rebuild();
}

/** Makes a new player after anything that changes the loop itself, and carries on from the same place. */
function rebuild(): void {
  const place = player?.playing ? player.position.seconds / player.duration : null;
  const intensity = player?.intensity ?? 0;
  player?.stop();
  player = null;
  baked = [];
  if (context && project.stems.length > 0) {
    const buffers = partsOf(project).map(({ file }) => sources.get(file)!.buffer);
    player = new Player(context, project, buffers.slice(0, project.stems.length), { extras: sortExtras(project, buffers) });
    baked = project.stems.map((stem) => bakeStem(sources.get(stem.file)!.channels, context.sampleRate, project, stem));
    player.volume = volume;
    applyMutes();
    player.setIntensity(Math.min(intensity, project.moods[project.moods.length - 1].at));
    if (place !== null) player.play({ from: place * player.duration });
  }
  render();
  save();
}

function applyMutes(): void {
  project.stems.forEach(({ file }, i) => player?.mute(i, muted.has(file) || (solo.size > 0 && !solo.has(file))));
}

/** True while every stem is still the demo's, so the user's own files should replace them and not join them. */
const demoOnly = (): boolean => project.stems.length > 0 && project.stems.every(({ file }) => sources.get(file)!.demo);

const edit = (change: () => void): void => { remember(); change(); rebuild(); };

// ---- Mood axis: every mood gets an equal share of the width ----

const centre = (index: number): number => (index + 0.5) / project.moods.length;

/** Intensity to a 0 to 1 position across the field. */
function across(intensity: number): number {
  const { moods } = project;
  if (intensity <= moods[0].at) return centre(0);
  for (let i = 1; i < moods.length; i++) {
    if (intensity <= moods[i].at) return centre(i - 1) + (centre(i) - centre(i - 1)) * ((intensity - moods[i - 1].at) / (moods[i].at - moods[i - 1].at));
  }
  return centre(moods.length - 1);
}

/** The slider runs evenly over the moods, wherever they sit on the intensity scale. */
function fromSlider(value: number): number {
  const { moods } = project;
  const place = value * (moods.length - 1);
  const i = Math.min(moods.length - 2, Math.floor(place));
  return moods[i].at + (moods[i + 1].at - moods[i].at) * (place - i);
}
const toSlider = (intensity: number): number => {
  const count = project.moods.length;
  return count < 2 ? 0 : (across(intensity) - centre(0)) / (centre(count - 1) - centre(0));
};

// ---- Drawing ----

const BANDS = ['#27707a', '#36568c', '#6b3f7a', '#99355a', '#c93a29'];
const band = (index: number, count: number): string => BANDS[count === 1 ? 0 : Math.round((index * 4) / (count - 1))];
const LANE = 88;
const PAD = 16;
const levelTop = (level: number): number => PAD + (1 - level) * (LANE - 2 * PAD);

const ms = (seconds: number): string => (seconds < 1 ? `${Math.round(seconds * 1000)} ms` : `${seconds.toFixed(1)} s`);

function render(): void {
  document.documentElement.lang = language === 'zh' ? 'zh-Hant' : 'en';
  document.body.classList.toggle('empty', project.stems.length === 0);
  const name = $<HTMLInputElement>('name');
  name.value = project.name;
  name.setAttribute('aria-label', t.title);
  $('undo').textContent = t.undo;
  $<HTMLButtonElement>('undo').disabled = past.length === 0;
  $('lang').textContent = t.otherLanguage;
  $('pick').textContent = t.add;
  $('addhint').textContent = t.addHint;
  $('vol').setAttribute('aria-label', t.volume);
  $('intensity').setAttribute('aria-label', t.intensity);
  renderField();
  renderChecks();
  renderTiming();
  renderMoods();
  renderExtras();
  renderUse();
  $('bars').replaceChildren(...Array.from({ length: Math.min(project.bars, 32) }, () => h('i', {}, h('b'))));
  $<HTMLButtonElement>('play').disabled = !player;
  drawPlay();
  tick();
}

function renderField(): void {
  const { moods } = project;
  const stops = moods.map((_, i) => `${band(i, moods.length)} ${(i * 100) / moods.length}% ${((i + 1) * 100) / moods.length}%`);
  const ground = moods.length > 1 ? `linear-gradient(90deg,${stops.join(',')})` : band(0, 1);
  $('field').style.background = ground;
  $('head').style.background = ground;

  $('moods').style.gridTemplateColumns = `repeat(${moods.length},minmax(0,1fr))`;
  $('moods').replaceChildren(...moods.map((mood) => h('button', {
    type: 'button',
    onclick: () => { player?.setMood(mood.name); showMood(); },
  }, shown(mood.name))));

  const slider = $<HTMLInputElement>('intensity');
  slider.hidden = moods.length < 2;
  slider.style.left = `calc(${centre(0) * 100}% - 16px)`;
  slider.style.width = `calc(${(1 - 1 / moods.length) * 100}% + 32px)`;

  // Buttons are drawn again, so put the keyboard back on the one that was in use.
  const buttons = () => [...$('lanes').querySelectorAll('button')];
  const focused = buttons().indexOf(document.activeElement as HTMLButtonElement);
  $('lanes').replaceChildren(...project.stems.map(lane));
  buttons()[focused]?.focus();
  showMood();
}

function lane(stem: Stem, index: number): HTMLElement {
  const label = shown(stem.name);
  const toggle = (set: Set<string>, text: string) => h('button', {
    type: 'button',
    'aria-pressed': set.has(stem.file),
    'aria-label': `${text} ${label}`,
    onclick: () => {
      if (!set.delete(stem.file)) set.add(stem.file);
      applyMutes();
      renderField();
    },
  }, text);
  const silent = muted.has(stem.file) || (solo.size > 0 && !solo.has(stem.file));

  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 100 ${LANE}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  svg.append(path);
  const draw = () => {
    const points = stem.levels.map((level, i) => `${centre(i) * 100} ${levelTop(level)}`);
    path.setAttribute('d', `M0 ${LANE}L0 ${levelTop(stem.levels[0])}L${points.join('L')}L100 ${levelTop(stem.levels[stem.levels.length - 1])}L100 ${LANE}Z`);
  };
  draw();

  const curve = h('div', { className: 'curve' });
  curve.append(svg, h('div', { className: 'dot' }), ...project.moods.map((mood, m) => knob(stem, m, `${t.level(label, shown(mood.name))}`, curve, draw)));
  return h('div', { className: silent ? 'lane off' : 'lane' },
    h('div', { className: 'top' },
      h('div', { className: 'title' }, label),
      toggle(solo, t.solo), toggle(muted, t.mute),
      h('button', { type: 'button', 'aria-expanded': openStem === index, onclick: () => { openStem = openStem === index ? -1 : index; renderField(); } }, openStem === index ? t.done : t.edit)),
    curve,
    openStem === index && details(stem, index));
}

function knob(stem: Stem, mood: number, label: string, curve: HTMLElement, draw: () => void): HTMLElement {
  const node = h('div', { className: 'knob', role: 'slider', tabIndex: 0, 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-orientation': 'vertical' });
  node.style.left = `${centre(mood) * 100}%`;
  const show = () => {
    const percent = Math.round(stem.levels[mood] * 100);
    node.style.top = `${levelTop(stem.levels[mood])}px`;
    node.textContent = String(percent);
    node.setAttribute('aria-valuenow', String(percent));
  };
  const set = (level: number) => {
    stem.levels[mood] = Math.round(Math.min(1, Math.max(0, level)) * 100) / 100;
    show();
    draw();
    player?.refresh();
    tick();
  };
  const settled = () => { renderChecks(); renderUse(); save(); };
  let grab: number | null = null;
  let moved = false;
  node.addEventListener('pointerdown', (event) => {
    node.setPointerCapture?.(event.pointerId);
    moved = false;
    grab = event.clientY - curve.getBoundingClientRect().top - levelTop(stem.levels[mood]);
  });
  node.addEventListener('pointermove', (event) => {
    if (grab === null) return;
    if (!moved) { remember(); moved = true; }
    const y = event.clientY - curve.getBoundingClientRect().top - grab;
    set(1 - (y - PAD) / (LANE - 2 * PAD));
  });
  const drop = () => { if (grab !== null) { grab = null; if (moved) settled(); } };
  node.addEventListener('pointerup', drop);
  node.addEventListener('pointercancel', drop);
  node.addEventListener('keydown', (event) => {
    const steps: Record<string, number> = { ArrowUp: 0.05, ArrowRight: 0.05, ArrowDown: -0.05, ArrowLeft: -0.05, PageUp: 0.2, PageDown: -0.2, Home: -1, End: 1 };
    const step = steps[event.key];
    if (step === undefined) return;
    event.preventDefault();
    remember();
    set(stem.levels[mood] + step);
    settled();
  });
  show();
  return node;
}

function details(stem: Stem, index: number): HTMLElement {
  const source = sources.get(stem.file)!;
  const { stems } = project;
  const swap = (other: number) => edit(() => { [stems[index], stems[other]] = [stems[other], stems[index]]; openStem = other; });
  const lengths = Array.from({ length: project.bars }, (_, i) => i + 1).filter((bars) => project.bars % bars === 0 && bars < project.bars);
  const length = h('select', { onchange: (event: Event) => edit(() => {
    const bars = Number((event.target as HTMLSelectElement).value);
    if (bars) stem.bars = bars; else delete stem.bars;
  }) }, h('option', { value: '0' }, t.whole), ...lengths.map((bars) => h('option', { value: String(bars) }, t.nBars(bars))));
  length.value = String(stem.bars ?? 0);
  return h('div', { className: 'more' },
    wave(baked[index]),
    h('p', {}, `${stem.file}, ${(source.buffer.length / source.buffer.sampleRate).toFixed(3)} s`),
    h('div', { className: 'fields' },
      h('label', {}, t.name, h('input', { value: stem.name, maxLength: 40, onchange: (event: Event) => {
        const value = (event.target as HTMLInputElement).value.trim();
        if (value) edit(() => { stem.name = value; }); else renderField();
      } })),
      h('label', {}, t.length, length),
      h('label', {}, t.offset, h('input', { type: 'number', inputMode: 'decimal', min: '0', max: '60000', step: '1', value: String(Math.round((stem.offset ?? 0) * 100000) / 100), onchange: (event: Event) => {
        const value = Number((event.target as HTMLInputElement).value);
        edit(() => { if (value > 0) stem.offset = Math.min(60, value / 1000); else delete stem.offset; });
      } }))),
    h('div', { className: 'row' },
      h('button', { type: 'button', disabled: index === 0, onclick: () => swap(index - 1) }, t.up),
      h('button', { type: 'button', disabled: index === stems.length - 1, onclick: () => swap(index + 1) }, t.down),
      h('button', { type: 'button', onclick: () => pick((files) => replaceStem(index, files[0])) }, t.replace),
      h('button', { type: 'button', onclick: () => edit(() => { stems.splice(index, 1); openStem = -1; }) }, t.removeStem)));
}

function wave(channels: Float32Array[] | undefined): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'wave');
  svg.setAttribute('viewBox', '0 -1 300 2');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  if (!channels) return svg;
  const data = channels[0];
  const step = data.length / 300;
  let loudest = 0.01;
  const peaks = Array.from({ length: 300 }, (_, x) => {
    let peak = 0;
    for (let i = Math.floor(x * step); i < (x + 1) * step; i += 4) peak = Math.max(peak, Math.abs(data[i] ?? 0));
    loudest = Math.max(loudest, peak);
    return peak;
  });
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', peaks.map((peak, x) => { const y = Math.max(0.01, (peak / loudest) * 0.9).toFixed(3); return `M${x + 0.5} -${y}V${y}`; }).join(''));
  svg.append(path);
  return svg;
}

function renderChecks(): void {
  const box = $('checks');
  const items: HTMLElement[] = [];
  const add = (text: string, action?: string, fix?: () => void) => items.push(h('li', {}, text, action && h('button', { type: 'button', onclick: () => edit(fix!) }, action)));
  if (context) {
    for (const stem of project.stems) {
      const name = shown(stem.name);
      const found = checkStem(sources.get(stem.file)!.channels, context.sampleRate, project, stem);
      if (!found) continue;
      if (found.kind === 'silent') add(t.silent(name));
      if (found.kind === 'short') add(t.short(name, ms(found.seconds)));
      if (found.kind === 'long') add(t.long(name, ms(found.seconds)));
      if (found.kind === 'padded') add(t.padded(name, ms(found.seconds)), t.skip, () => { stem.offset = Math.round(((stem.offset ?? 0) + found.seconds) * 1e5) / 1e5; });
      if (found.kind === 'repeats') add(t.repeats(name, found.bars), t.repeat, () => { stem.bars = found.bars; });
    }
    if (project.intro) {
      const { buffer } = sources.get(project.intro.file)!;
      const gap = introFrames(project, context.sampleRate) / context.sampleRate - buffer.length / buffer.sampleRate;
      if (gap > 0.01) add(t.introShort(ms(gap)));
    }
    const peaks = project.moods.map((mood) => mixPeak(project, baked, mood.at));
    const worst = peaks.indexOf(Math.max(...peaks));
    if (peaks[worst] > 1) {
      add(t.clips(shown(project.moods[worst].name), (20 * Math.log10(peaks[worst])).toFixed(1)), t.turnDown, () => { project.gain = Math.floor((project.gain * 95) / peaks[worst]) / 100; });
    }
  }
  box.querySelector('h2')!.textContent = t.checks;
  box.querySelector('ul')!.replaceChildren(...items);
  const note = box.querySelector('p')!;
  note.hidden = items.length > 0;
  note.textContent = !context ? t.noAudio : project.stems.length ? t.allGood : t.noStems;
}

function renderTiming(): void {
  const field = (key: 'bpm' | 'bars' | 'beatsPerBar' | 'fadeBeats', min: number, max: number, whole: boolean) =>
    h('label', {}, t[key], h('input', { id: key, type: 'number', inputMode: whole ? 'numeric' : 'decimal', min: String(min), max: String(max), step: whole ? '1' : 'any', value: String(project[key]), onchange: (event: Event) => {
      const typed = Number((event.target as HTMLInputElement).value);
      if (!Number.isFinite(typed) || (event.target as HTMLInputElement).value === '') { renderTiming(); return; }
      const value = Math.min(max, Math.max(min, whole ? Math.round(typed) : typed));
      edit(() => {
        project[key] = value;
        if (key === 'bars') for (const stem of project.stems) if (stem.bars && value % stem.bars !== 0) delete stem.bars;
      });
    } }));
  const when = h('select', { id: 'switchOn', onchange: (event: Event) => edit(() => { project.switchOn = (event.target as HTMLSelectElement).value as SwitchOn; }) },
    ...(['now', 'beat', 'bar', 'loop'] as const).map((value) => h('option', { value }, t[value])));
  when.value = project.switchOn;
  $('timing').replaceChildren(
    h('h2', {}, t.timing),
    h('div', { className: 'fields' }, field('bpm', 20, 400, false), field('bars', 1, 512, true), field('beatsPerBar', 1, 32, true), field('fadeBeats', 0, 64, false), h('label', {}, t.switchOn, when)),
    h('button', { type: 'button', disabled: project.stems.length === 0, onclick: () => edit(() => {
      const longest = Math.max(...project.stems.map((stem) => sources.get(stem.file)!.buffer.length / sources.get(stem.file)!.buffer.sampleRate - (stem.offset ?? 0)));
      project.bpm = Math.min(400, Math.max(20, Math.round((project.bars * project.beatsPerBar * 60000) / longest) / 1000));
    }) }, t.fromLength));
}

function renderMoods(): void {
  const { moods, stems } = project;
  const spread = (list: Mood[]) => list.forEach((mood, i) => { mood.at = list.length === 1 ? 0 : Math.round((i / (list.length - 1)) * 1000) / 1000; });
  $('moods-edit').replaceChildren(
    h('h2', {}, t.moods),
    h('ul', { id: 'moodlist' }, ...moods.map((mood, i) => h('li', {},
      h('label', {}, t.moodName(i + 1), h('input', { value: mood.name, maxLength: 24, onchange: (event: Event) => {
        const value = (event.target as HTMLInputElement).value.trim();
        if (value && !moods.some((other) => other.name === value)) edit(() => { mood.name = value; }); else renderMoods();
      } })),
      h('button', { type: 'button', disabled: moods.length === 1, 'aria-label': `${t.remove} ${mood.name}`, onclick: () => edit(() => {
        moods.splice(i, 1); spread(moods); for (const stem of stems) stem.levels.splice(i, 1);
      }) }, t.remove)))),
    h('button', { type: 'button', disabled: moods.length >= 5, onclick: () => edit(() => {
      let n = moods.length + 1;
      while (moods.some((mood) => mood.name === `${t.newMood}${n}`)) n++;
      moods.push({ name: `${t.newMood}${n}`, at: 1 }); spread(moods);
      for (const stem of stems) stem.levels.push(stem.levels[stem.levels.length - 1]);
    }) }, t.addMood));
}

/** The parts that play once. */
function renderExtras(): void {
  const { intro, ending, hits = [] } = project;
  const percent = (part: object, key: string, label: string, max: number) => {
    const values = part as Record<string, number>;
    return h('label', {}, label, h('input', { type: 'number', inputMode: 'numeric', min: '0', max: String(max), value: String(Math.round(values[key] * 100)), onchange: (event: Event) => {
      const input = event.target as HTMLInputElement;
      const typed = Number(input.value);
      if (input.value === '' || !Number.isFinite(typed)) { renderExtras(); return; }
      edit(() => { values[key] = Math.min(max, Math.max(0, Math.round(typed))) / 100; });
    } }));
  };
  const card = (title: string, file: string, listen: () => void, remove: () => void, ...fields: HTMLElement[]) => {
    const { buffer } = sources.get(file)!;
    return h('li', {},
      h('h3', {}, title),
      h('p', {}, `${file}, ${(buffer.length / buffer.sampleRate).toFixed(3)} s`),
      h('div', { className: 'fields' }, ...fields),
      h('div', { className: 'row' },
        h('button', { type: 'button', disabled: !player, 'aria-label': `${t.listen} ${title}`, onclick: () => { listen(); drawPlay(); animate(); } }, t.listen),
        h('button', { type: 'button', 'aria-label': `${t.remove} ${title}`, onclick: () => edit(remove) }, t.remove)));
  };
  const items: HTMLElement[] = [];
  if (intro) {
    items.push(card(t.intro, intro.file, () => { player!.stop(); player!.play(); }, () => { delete project.intro; },
      h('label', {}, t.introBars, h('input', { type: 'number', inputMode: 'numeric', min: '1', max: '512', value: String(intro.bars), onchange: (event: Event) => {
        const typed = Math.round(Number((event.target as HTMLInputElement).value));
        if (!(typed >= 1)) { renderExtras(); return; }
        edit(() => { intro.bars = Math.min(512, typed); });
      } })),
      percent(intro, 'gain', t.percent, 400)));
  }
  if (ending) {
    items.push(card(t.ending, ending.file, () => {
      // From a stopped player, half a bar of the loop first, so that you hear what the ending follows.
      const bar = player!.duration / project.bars;
      if (!player!.playing) player!.play({ from: player!.duration - bar / 2 });
      player!.end();
    }, () => { delete project.ending; }, percent(ending, 'gain', t.percent, 400)));
  }
  hits.forEach((hit, index) => {
    const when = h('select', { onchange: (event: Event) => edit(() => { hit.on = (event.target as HTMLSelectElement).value as SwitchOn; }) },
      ...(['now', 'beat', 'bar', 'loop'] as const).map((value) => h('option', { value }, t[value])));
    when.value = hit.on;
    items.push(card(t.hit(shown(hit.name)), hit.file, () => player!.hit(hit.name), () => { hits.splice(index, 1); if (hits.length === 0) delete project.hits; },
      h('label', {}, t.name, h('input', { value: hit.name, maxLength: 40, onchange: (event: Event) => {
        const value = (event.target as HTMLInputElement).value.trim();
        if (value && !hits.some((other) => other.name === value)) edit(() => { hit.name = value; }); else renderExtras();
      } })),
      h('label', {}, t.starts, when),
      percent(hit, 'gain', t.percent, 400),
      percent(hit, 'duck', t.duck, 100)));
  });
  const adder = (label: string, kind: 'intro' | 'ending' | 'hits') => h('button', { type: 'button', disabled: !context, onclick: () => pick((files) => void addExtras(kind, files)) }, label);
  $('extras').replaceChildren(
    h('h2', {}, t.extras),
    h('div', { className: 'stackv' },
      h('p', {}, t.extrasHint),
      items.length > 0 && h('ul', { id: 'partlist' }, ...items),
      h('div', { className: 'row' }, !intro && adder(t.addIntro, 'intro'), !ending && adder(t.addEnding, 'ending'), adder(t.addHit, 'hits'))));
}

const slug = (): string => project.name.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '') || 'music';
const json = (): string => `${JSON.stringify(project, null, 2).replace(/\[\s+([\d.,\s]+?)\s+\]/g, (_, list: string) => `[${list.replace(/\s+/g, ' ')}]`)}\n`;
const snippet = (): string => `import { loadMoodStems } from './moodstems.js';

const music = await loadMoodStems('${slug()}.json');
startButton.onclick = () => music.play();

music.setMood(${JSON.stringify(project.moods[project.moods.length - 1].name)});
music.setIntensity(0.7);${project.hits ? `\nconst onBigMoment = () => music.hit(${JSON.stringify(project.hits[0].name)});` : ''}${project.ending ? '\nconst onGameOver = () => music.end();' : ''}`;

function renderUse(): void {
  const none = project.stems.length === 0;
  $('use').replaceChildren(
    h('h2', {}, t.useIt),
    h('div', { className: 'stackv' },
      h('button', { type: 'button', className: 'main', disabled: none, onclick: () => void saveZip() }, t.saveZip),
      h('p', {}, t.zipHint),
      h('pre', { tabIndex: 0 }, snippet()),
      h('div', { className: 'row' },
        h('button', { type: 'button', disabled: none, onclick: () => void saveFile(`${slug()}.json`, new Blob([json()], { type: 'application/json' })) }, t.saveJson),
        h('button', { type: 'button', disabled: none, onclick: () => {
          const copied = navigator.clipboard?.writeText(json()) ?? Promise.reject(new Error('no clipboard'));
          copied.then(() => say(t.copied), () => say(t.noCopy));
        } }, t.copyJson)),
      h('div', { className: 'row' },
        h('button', { type: 'button', onclick: () => pick(takeFiles) }, t.open),
        h('button', { type: 'button', onclick: () => edit(() => { project = blank(); sources = new Map(); openStem = -1; }) }, t.fresh),
        h('button', { type: 'button', onclick: () => void loadDemo(true) }, t.demo)),
      h('p', {}, t.openHint)));
}

const ICON = { play: 'M6 3l15 9-15 9z', stop: 'M5 5h14v14H5z' };
function drawPlay(): void {
  const on = player?.playing ?? false;
  const button = $('play');
  button.setAttribute('aria-label', on ? t.stop : t.play);
  button.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${on ? ICON.stop : ICON.play}"/></svg>`;
}

/** Marks the mood the music is at or heading to. */
function showMood(): void {
  const intensity = player?.intensity ?? 0;
  $<HTMLInputElement>('intensity').value = String(toSlider(intensity));
  $('intensity').setAttribute('aria-valuetext', `${Math.round(intensity * 100)}%`);
  const { moods } = project;
  [...$('moods').children].forEach((button, i) => button.setAttribute('aria-pressed', String(Math.abs(moods[i].at - intensity) < 0.005)));
  tick();
}

/** Draws everything that moves. */
function tick(): void {
  const heard = player?.heard ?? 0;
  const left = `${across(heard) * 100}%`;
  $('line').style.left = left;
  document.querySelectorAll<HTMLElement>('.dot').forEach((dot, i) => {
    dot.style.left = left;
    dot.style.top = `${levelTop(levelAt(project.stems[i].levels, project.moods, heard))}px`;
  });
  const on = player?.playing ?? false;
  const { seconds, bar, beat } = player?.position ?? { seconds: 0, bar: 0, beat: 0 };
  const waiting = player?.waiting ?? 0;
  const target = project.moods.find((mood) => Math.abs(mood.at - (player?.intensity ?? 0)) < 0.005);
  $('status').textContent = !on ? t.stopped : player!.introLeft > 0.05 ? t.introNow(player!.introLeft.toFixed(1)) : waiting > 0.05 && target ? t.next(shown(target.name), waiting.toFixed(1)) : t.at(bar + 1, beat + 1);
  const cells = $('bars').children;
  const done = on ? (seconds / player!.duration) * cells.length : 0;
  for (let i = 0; i < cells.length; i++) (cells[i].firstElementChild as HTMLElement).style.width = `${Math.min(1, Math.max(0, done - i)) * 100}%`;
}

let frame = 0;
function animate(): void {
  cancelAnimationFrame(frame);
  tick();
  if (player?.playing) frame = requestAnimationFrame(animate);
}

let hide = 0;
function say(text: string, stay = false): void {
  const notice = $('notice');
  notice.textContent = text;
  notice.hidden = text === '';
  clearTimeout(hide);
  if (!stay && text) hide = window.setTimeout(() => { notice.hidden = true; }, 6000);
}

// ---- Files ----

let receive: (files: File[]) => void = () => {};
function pick(then: (files: File[]) => void): void {
  receive = then;
  const input = $<HTMLInputElement>('files');
  input.value = '';
  input.click();
}

/** A file name that is safe inside a URL and not taken yet. */
function safeName(name: string): string {
  const clean = name.replace(/[\\/:*?"<>|#%&{}\s]+/g, '-');
  const dot = clean.lastIndexOf('.');
  const [stem, ending] = dot > 0 ? [clean.slice(0, dot), clean.slice(dot)] : [clean, ''];
  let out = clean;
  for (let n = 2; sources.has(out); n++) out = `${stem}-${n}${ending}`;
  return out;
}

async function decode(name: string, bytes: Uint8Array<ArrayBuffer>): Promise<Source | null> {
  try {
    const buffer = await context!.decodeAudioData(bytes.slice().buffer);
    return { buffer, bytes, channels: Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c)) };
  } catch {
    say(t.cannotDecode(name));
    return null;
  }
}

/** A first guess from the file name, so that a new stem is not at full volume in every mood. */
function guessLevels(name: string): number[] {
  const shape = /drum|perc|kick|snare|taiko|brass|horn|battle|combat|fight|鼓|戰|號/i.test(name) ? [0, 0.4, 1]
    : /pad|ambien|string|piano|bell|calm|choir|harp|平|鋼琴|弦/i.test(name) ? [1, 0.8, 0.5] : [0.8, 0.8, 0.8];
  const ends = [{ name: '', at: 0 }, { name: '', at: 0.5 }, { name: '', at: 1 }];
  return project.moods.map((mood) => Math.round(levelAt(shape, ends, mood.at) * 100) / 100);
}

/** Bars and BPM that make the file an exact loop, at a tempo as close to 110 as possible. */
function guessTiming(name: string, seconds: number): { bpm: number; bars: number } {
  const written = Number(/(\d{2,3}(?:\.\d+)?)\s*-?_?bpm/i.exec(name)?.[1]);
  const at = (bars: number) => (bars * project.beatsPerBar * 60) / seconds;
  const near = written >= 20 && written <= 400 ? written : 110;
  const bars = [1, 2, 4, 8, 12, 16, 24, 32, 48, 64, 128].reduce((best, n) => (Math.abs(Math.log(at(n) / near)) < Math.abs(Math.log(at(best) / near)) ? n : best));
  return { bars, bpm: Math.min(400, Math.max(20, Math.round(at(bars) * 1000) / 1000)) };
}

const isProjectFile = (name: string): boolean => /\.(json|zip)$/i.test(name);
const baseName = (path: string): string => path.split('/').pop()!;

async function takeFiles(files: File[]): Promise<void> {
  if (!context) { say(t.noAudio); return; }
  if (files.length === 0) return;
  say(t.reading, true);
  try {
    const entries: ZipEntry[] = [];
    for (const file of files) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (/\.zip$/i.test(file.name)) entries.push(...(await readZip(bytes)).filter(({ name }) => !name.startsWith('__MACOSX/')));
      else entries.push({ name: file.name, bytes });
    }
    const isMoodStems = ({ name, bytes }: ZipEntry) => /\.json$/i.test(name) && new TextDecoder().decode(bytes).includes('"moodstems"');
    const main = entries.find(isMoodStems);
    if (main) await openProject(main, entries);
    else if (files.some(({ name }) => isProjectFile(name))) say(t.badFile(''));
    else await addStems(entries);
  } catch (error) {
    say(t.badFile(error instanceof Error ? error.message : String(error)));
  }
}

async function openProject(main: ZipEntry, entries: ZipEntry[]): Promise<void> {
  const next = parseProject(JSON.parse(new TextDecoder().decode(main.bytes)));
  const parts = partsOf(next);
  const found = parts.map((part) => entries.find(({ name }) => baseName(name) === baseName(part.file)));
  const missing = parts.filter((_, i) => !found[i]).map(({ file }) => baseName(file));
  if (missing.length > 0) { say(t.missing([...new Set(missing)].join(', '))); return; }
  const loaded: [{ file: string }, Source][] = [];
  for (const [i, part] of parts.entries()) {
    const source = await decode(part.file, found[i]!.bytes);
    if (!source) return;
    loaded.push([part, source]);
  }
  edit(() => {
    sources = new Map();
    for (const [part, source] of loaded) { part.file = safeName(baseName(part.file)); sources.set(part.file, source); }
    project = next;
    openStem = -1;
    muted.clear();
    solo.clear();
  });
  say('');
}

/** Empties the project, except for an intro, ending or hits that the user added to the demo. */
function keepExtras(): void {
  const own = (part?: { file: string }) => part !== undefined && !sources.get(part.file)!.demo;
  const { intro, ending } = project;
  const hits = project.hits?.filter(own);
  project = { ...blank(), ...(own(intro) && { intro }), ...(own(ending) && { ending }), ...(hits?.length && { hits }) };
  sources = new Map(partsOf(project).map(({ file }) => [file, sources.get(file)!]));
}

/** Bars that fit in an intro file. What is left over rings on under the loop. */
const wholeBars = ({ buffer }: Source): number =>
  Math.min(512, Math.max(1, Math.floor((buffer.length / buffer.sampleRate + 0.05) / (project.beatsPerBar * secondsPerBeat(project)))));

async function addExtras(kind: 'intro' | 'ending' | 'hits', files: File[]): Promise<void> {
  for (const file of kind === 'hits' ? files : files.slice(0, 1)) {
    const source = await decode(file.name, new Uint8Array(await file.arrayBuffer()));
    if (!source) continue;
    edit(() => {
      const name = safeName(file.name);
      sources.set(name, source);
      if (kind === 'ending') project.ending = { file: name, gain: 1 };
      if (kind === 'intro') project.intro = { file: name, bars: wholeBars(source), gain: 1 };
      if (kind === 'hits') {
        const hits = (project.hits ??= []);
        const base = file.name.replace(/\.[^.]+$/, '').slice(0, 36) || 'hit';
        let title = base;
        for (let n = 2; hits.some((hit) => hit.name === title); n++) title = `${base} ${n}`;
        hits.push({ name: title, file: name, gain: 1, on: 'beat', duck: 0.6 });
      }
    });
  }
}

async function addStems(entries: ZipEntry[]): Promise<void> {
  const decoded: { name: string; source: Source }[] = [];
  let failed = false;
  for (const { name, bytes } of entries) {
    const source = await decode(name, bytes);
    if (source) decoded.push({ name, source }); else failed = true;
  }
  if (decoded.length === 0) return;
  const hadDemo = demoOnly();
  let guess: { bpm: number; bars: number } | null = null;
  edit(() => {
    if (hadDemo) keepExtras();
    if (project.stems.length === 0) {
      const longest = decoded.reduce((a, b) => (b.source.buffer.length > a.source.buffer.length ? b : a));
      guess = guessTiming(longest.name, longest.source.buffer.length / longest.source.buffer.sampleRate);
      Object.assign(project, guess);
      if (project.intro) project.intro.bars = wholeBars(sources.get(project.intro.file)!);
    }
    for (const { name, source } of decoded) {
      const file = safeName(name);
      sources.set(file, source);
      project.stems.push({ name: name.replace(/\.[^.]+$/, '').slice(0, 40), file, levels: guessLevels(name) });
    }
  });
  if (failed) return;
  const { bpm, bars } = guess ?? { bpm: 0, bars: 0 };
  say([guess && t.guessed(String(bpm), bars), hadDemo && t.demoAway].filter(Boolean).join(' '), false);
}

async function replaceStem(index: number, file: File | undefined): Promise<void> {
  if (!file) return;
  const source = await decode(file.name, new Uint8Array(await file.arrayBuffer()));
  if (!source) return;
  edit(() => {
    const name = safeName(file.name);
    sources.set(name, source);
    project.stems[index].file = name;
    delete project.stems[index].offset;
  });
}

/** The page around the editor can take over saving, for places where links cannot download. */
type Saver = (name: string, blob: Blob) => Promise<void>;
async function saveFile(name: string, blob: Blob): Promise<void> {
  const custom = (window as unknown as { moodstemsSave?: Saver }).moodstemsSave;
  try {
    if (custom) await custom(name, blob);
    else {
      const url = URL.createObjectURL(blob);
      h('a', { href: url, download: name }).click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
    say(t.saved(name));
  } catch {
    say(t.saveFailed);
  }
}

const sourceBytes = (file: string): Uint8Array<ArrayBuffer> => {
  const source = sources.get(file)!;
  return source.bytes ??= encodeWav(source.channels, source.buffer.sampleRate);
};

async function saveZip(): Promise<void> {
  const text = (value: string) => new TextEncoder().encode(value);
  await saveFile(`${slug()}.zip`, writeZip([
    { name: `${slug()}.json`, bytes: text(json()) },
    ...partsOf(project).map(({ file }) => ({ name: file, bytes: sourceBytes(file) })),
    { name: 'moodstems.js', bytes: text(PLAYER_SOURCE) },
    { name: 'example.html', bytes: text(EXAMPLE_PAGE.replaceAll('PROJECT_FILE', encodeURIComponent(`${slug()}.json`))) },
  ]));
}

const demoSources = new Map<string, Source>();
async function demoSource(file: string): Promise<Source> {
  let source = demoSources.get(file);
  if (!source) {
    await new Promise((resolve) => setTimeout(resolve)); // let the page draw between stems
    const channels = demoStem(file, context!.sampleRate);
    const buffer = context!.createBuffer(2, channels[0].length, context!.sampleRate);
    channels.forEach((channel, c) => buffer.copyToChannel(channel, c));
    source = { buffer, channels, demo: true };
    demoSources.set(file, source);
  }
  return source;
}

async function loadDemo(keepUndo: boolean): Promise<void> {
  if (!context) return;
  const next = demoProject();
  say(t.loading, true);
  const loaded = new Map<string, Source>();
  for (const { file } of partsOf(next)) loaded.set(file, await demoSource(file));
  if (keepUndo) remember();
  project = next;
  sources = loaded;
  openStem = -1;
  muted.clear();
  solo.clear();
  say('');
  rebuild();
}

// ---- Keeping work across a reload, in this browser only ----

const database = new Promise<IDBDatabase | null>((resolve) => {
  try {
    const request = indexedDB.open('moodstems', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('kept');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
  } catch { resolve(null); }
});
let saving = 0;
let saved: (Source | undefined)[] = [];
interface KeptFile { name: string; bytes: Uint8Array<ArrayBuffer> | null }
function save(): void {
  clearTimeout(saving);
  saving = window.setTimeout(async () => {
    const db = await database;
    if (!db) return;
    try {
      const store = db.transaction('kept', 'readwrite').objectStore('kept');
      store.put(JSON.stringify(project), 'project');
      const now = partsOf(project).map(({ file }) => sources.get(file));
      if (now.length !== saved.length || now.some((source, i) => source !== saved[i])) {
        store.put(partsOf(project).map(({ file }): KeptFile => ({ name: file, bytes: sources.get(file)!.demo ? null : sourceBytes(file) })), 'files');
        saved = now;
      }
    } catch { /* storage full or blocked: the work is still on screen */ }
  }, 600);
}

async function restore(): Promise<boolean> {
  const db = await database;
  if (!db || !context) return false;
  const read = <T>(key: string) => new Promise<T | undefined>((resolve) => {
    try {
      const request = db.transaction('kept').objectStore('kept').get(key);
      request.onsuccess = () => resolve(request.result as T);
      request.onerror = () => resolve(undefined);
    } catch { resolve(undefined); }
  });
  try {
    const kept = await read<string>('project');
    if (!kept) return false;
    say(t.reading, true);
    const next = parseProject(JSON.parse(kept));
    const files = (await read<KeptFile[]>('files')) ?? [];
    const loaded = new Map<string, Source>();
    for (const { file } of partsOf(next)) {
      const entry = files.find(({ name }) => name === file);
      const source = entry && (entry.bytes ? await decode(file, entry.bytes) : await demoSource(file));
      if (!source) return false;
      loaded.set(file, source);
    }
    say('');
    project = next;
    sources = loaded;
    rebuild();
    return true;
  } catch { return false; }
}

// ---- Wiring ----

$('undo').onclick = undo;
$('lang').onclick = () => {
  language = language === 'zh' ? 'en' : 'zh';
  t = texts[language];
  try { localStorage.setItem('moodstems-language', language); } catch { /* private mode */ }
  say('');
  render();
};
$('name').onchange = () => {
  const value = $<HTMLInputElement>('name').value.trim();
  remember();
  if (value) project.name = value;
  render();
  save();
};
$('play').onclick = () => {
  if (!player) return;
  if (player.playing) player.stop(0.15); else player.play();
  drawPlay();
  animate();
};
$('intensity').oninput = () => { player?.setIntensity(fromSlider(Number($<HTMLInputElement>('intensity').value))); showMood(); };
$('vol').oninput = () => { volume = Number($<HTMLInputElement>('vol').value); if (player) player.volume = volume; };
$('pick').onclick = () => pick((files) => void takeFiles(files));
$('files').onchange = () => receive([...($<HTMLInputElement>('files').files ?? [])]);
document.addEventListener('keydown', (event) => {
  if (event.key !== ' ' || (event.target as HTMLElement).closest('input,button,select,pre,[role=slider]')) return;
  event.preventDefault();
  $('play').click();
});
addEventListener('dragover', (event) => { event.preventDefault(); document.body.classList.add('drop'); });
addEventListener('dragleave', (event) => { if (!event.relatedTarget) document.body.classList.remove('drop'); });
addEventListener('drop', (event) => {
  event.preventDefault();
  document.body.classList.remove('drop');
  void takeFiles([...(event.dataTransfer?.files ?? [])]);
});

// A phone call or a locked screen can pause the audio. Pick it up again on return.
for (const type of ['visibilitychange', 'pointerdown']) document.addEventListener(type, () => {
  if (context && player?.playing && !document.hidden && context.state !== 'running') void context.resume().catch(() => {});
});

render();
void restore().then((restored) => { if (!restored) return loadDemo(false); });
