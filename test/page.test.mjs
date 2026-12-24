import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { JSDOM, VirtualConsole } from 'jsdom';
import { OfflineAudioContext } from 'node-web-audio-api';
import { encodeWav } from '../dist/wav.js';
import { readZip } from '../dist/zip.js';
import { biggestStep, render } from './helpers.mjs';

// The real page in jsdom, playing through a real audio engine that renders to memory. No layout, no speakers.
const RATE = 24000;
const html = await readFile(new URL('../dist/site/index.html', import.meta.url), 'utf8');

/** The little of IndexedDB that the page uses, on top of a Map that outlives the page. */
const storage = (kept) => {
  const later = (result) => { const request = { result }; setTimeout(() => request.onsuccess?.()); return request; };
  const store = { put: (value, key) => kept.set(key, structuredClone(value)), get: (key) => later(structuredClone(kept.get(key))) };
  return { open: () => later({ transaction: () => ({ objectStore: () => store }) }) };
};

async function open(t, { language = 'en', seconds = 8, kept, stems = 6 } = {}) {
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (error) => errors.push(error));
  let context;
  const saved = [];
  const { window } = new JSDOM(html, {
    runScripts: 'dangerously', pretendToBeVisual: true, url: 'https://example.test/', virtualConsole,
    beforeParse(w) {
      Object.defineProperty(w.navigator, 'language', { value: language });
      w.AudioContext = function () { return (context = new OfflineAudioContext(2, seconds * RATE, RATE)); };
      Object.assign(w, { structuredClone, TextEncoder, TextDecoder, Blob, Response, DecompressionStream, Uint8Array, Float32Array, ArrayBuffer });
      if (kept) w.indexedDB = storage(kept);
      w.moodstemsSave = async (name, blob) => { saved.push({ name, bytes: new Uint8Array(await blob.arrayBuffer()) }); };
    },
  });
  t.after(() => window.close());
  const $ = (selector) => window.document.querySelector(selector);
  const all = (selector) => [...window.document.querySelectorAll(selector)];
  const until = async (ready, what) => {
    for (let i = 0; i < 800; i++) { if (ready()) return; await new Promise((resolve) => setTimeout(resolve, 10)); }
    throw new Error(`Timed out waiting for ${what}. Notice: ${$('#notice').textContent}`);
  };
  const button = (text, inside = 'body') => all(`${inside} button`).find((node) => node.textContent === text);
  const change = (node, value) => { node.value = value; node.dispatchEvent(new window.Event('change', { bubbles: true })); };
  const give = (...files) => {
    const list = files.map(({ name, bytes }) => ({ name, arrayBuffer: async () => bytes.slice().buffer }));
    const drop = new window.Event('drop', { bubbles: true, cancelable: true });
    drop.dataTransfer = { files: list };
    window.dispatchEvent(drop);
  };
  const names = () => all('.title').map((node) => node.textContent);
  const json = async () => {
    button(window.document.documentElement.lang === 'en' ? 'Save the JSON only' : '只存 JSON').click();
    const count = saved.length;
    await until(() => saved.length > count, 'the JSON');
    return JSON.parse(new TextDecoder().decode(saved.at(-1).bytes));
  };
  await until(() => names().length === stems, stems === 6 ? 'the demo' : 'the work from last time');
  return { window, $, all, until, button, change, give, names, json, saved, errors, context: () => context };
}

const tone = (name, seconds, hz = 220, quiet = 0) => ({
  name,
  bytes: encodeWav([Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) => (i < quiet * RATE ? 0 : 0.4 * Math.sin((2 * Math.PI * hz * i) / RATE)))], RATE),
});

test('opens with the demo ready to play, in the reader\'s language', async (t) => {
  const page = await open(t, { language: 'zh-TW' });
  assert.deepEqual(page.all('#moods button').map((node) => node.textContent), ['平靜', '緊張', '戰鬥']);
  assert.deepEqual(page.names(), ['薄霧', '鐘琴', '脈動', '時鐘', '戰鼓', '號角']);
  assert.equal(page.$('#checks ul').children.length, 0);
  page.$('#lang').click();
  assert.deepEqual(page.names(), ['mist', 'bells', 'pulse', 'clock', 'drums', 'horns']);
  assert.deepEqual(page.errors, []);
});

test('press play, then battle: the sound changes on the bar and never clicks', async (t) => {
  const page = await open(t);
  page.$('#play').click();
  assert.equal(page.$('#play').getAttribute('aria-label'), 'Stop');
  let status;
  const out = await render(page.context(), [{ time: 1, run: () => {
    page.button('battle', '#moods').click();
    status = page.$('#status').textContent;
  } }]);
  assert.equal(status, 'battle in 1.4 s');
  const loud = (from, to) => Math.sqrt(out.slice(from * RATE, to * RATE).reduce((sum, x) => sum + x * x, 0) / ((to - from) * RATE));
  assert.ok(loud(0.5, 2.3) > 0.02);
  assert.ok(loud(4, 7.9) > loud(0.5, 2.3) * 1.5, 'battle is louder than calm');
  assert.ok(biggestStep(out) < 0.5);
  assert.deepEqual(page.errors, []);
});

test('levels change by keyboard and by dragging, and undo takes them back', async (t) => {
  const page = await open(t);
  const knob = () => page.$('.lane .knob');
  const { window } = page;
  knob().dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  assert.equal(knob().textContent, '85');
  const pointer = (type, y) => { const event = new window.Event(type); Object.assign(event, { clientY: y, pointerId: 1 }); knob().dispatchEvent(event); };
  const top = parseFloat(knob().style.top);
  pointer('pointerdown', top); pointer('pointermove', top + 28); pointer('pointerup', top + 28);
  assert.equal(knob().textContent, '35');
  assert.equal((await page.json()).stems[0].levels[0], 0.35);
  page.$('#undo').click();
  assert.equal(knob().textContent, '85');
  page.$('#undo').click();
  assert.equal(knob().textContent, '90');
  assert.equal(page.$('#undo').disabled, true);
});

test('your own files replace the demo, get a tempo that fits, and undo brings the demo back', async (t) => {
  const page = await open(t);
  page.give(tone('calm pad.wav', 8), tone('Drums #2.wav', 8, 110));
  await page.until(() => page.names().length === 2, 'two stems');
  assert.deepEqual(page.names(), ['calm pad', 'Drums #2']);
  assert.match(page.$('#notice').textContent, /Guessed 120 BPM and 4 bars/);
  const saved = await page.json();
  assert.deepEqual([saved.bpm, saved.bars], [120, 4]);
  assert.deepEqual(saved.stems.map((stem) => [stem.file, stem.levels]), [['calm-pad.wav', [1, 0.8, 0.5]], ['Drums-2.wav', [0, 0.4, 1]]]);
  page.give(tone('lead.wav', 8));
  await page.until(() => page.names().length === 3, 'a third stem beside the others');
  page.$('#undo').click();
  page.$('#undo').click();
  assert.equal(page.names().length, 6);
});

test('files that do not fit are named, and the offered fixes work', async (t) => {
  const page = await open(t);
  page.give(tone('a.wav', 8), tone('late.wav', 8.05, 220, 0.03), tone('half.wav', 4), tone('early.wav', 7));
  await page.until(() => page.names().length === 4, 'stems');
  page.change(page.$('#bpm'), '120');
  const list = () => page.all('#checks li').map((node) => node.firstChild.textContent);
  page.change(page.$('#bars'), '4');
  assert.deepEqual(list(), [
    'late starts with 30 ms of silence that the file format probably added, so it plays late.',
    'half is 2 bars long.',
    'early ends 1.0 s before the loop does. The gap will be silent.',
    'calm is 2.2 dB too loud and will distort.',
  ]);
  page.button('Turn the mix down').click();
  assert.equal(page.button('Turn the mix down'), undefined);
  page.button('Skip the silence').click();
  page.button('Repeat it').click();
  const saved = await page.json();
  assert.equal(saved.stems[1].offset, 0.03);
  assert.equal(saved.stems[2].bars, 2);
  assert.deepEqual(list(), ['early ends 1.0 s before the loop does. The gap will be silent.']);
});

test('moods can be added, renamed and removed', async (t) => {
  const page = await open(t);
  page.button('Add a mood').click();
  page.change(page.$('#moodlist input'), 'sleep');
  page.all('#moodlist button')[1].click();
  const saved = await page.json();
  assert.deepEqual(saved.moods, [{ name: 'sleep', at: 0 }, { name: 'battle', at: 0.5 }, { name: 'mood4', at: 1 }]);
  assert.deepEqual(saved.stems[4].levels, [0, 1, 1]);
});

test('a project saved as zip opens again the same, and files that are not projects say so', async (t) => {
  const page = await open(t);
  page.give(tone('pad.wav', 4), tone('drum.wav', 4, 90));
  await page.until(() => page.names().length === 2, 'stems');
  page.change(page.$('#name'), 'Boss Fight!');
  const before = await page.json();
  page.button('Save everything as .zip').click();
  await page.until(() => page.saved.at(-1).name === 'boss-fight.zip', 'the zip');
  const zip = page.saved.at(-1);
  assert.deepEqual((await readZip(zip.bytes)).map(({ name }) => name), ['boss-fight.json', 'pad.wav', 'drum.wav', 'moodstems.js', 'example.html']);
  page.button('Start empty').click();
  assert.equal(page.names().length, 0);
  page.give(zip);
  await page.until(() => page.names().length === 2, 'the project again');
  assert.deepEqual(await page.json(), before);
  page.give({ name: 'boss-fight.json', bytes: page.saved.at(-1).bytes });
  await page.until(() => page.$('#notice').textContent.includes('also needs'), 'a list of missing files');
  assert.match(page.$('#notice').textContent, /pad\.wav, drum\.wav/);
  page.give({ name: 'notes.wav', bytes: new Uint8Array(100) });
  await page.until(() => page.$('#notice').textContent === 'This browser cannot read notes.wav.', 'a decode error');
});

/** Presses a button that opens the file picker, and picks. */
const choose = (page, label, ...files) => {
  const input = page.$('#files');
  input.click = () => {};
  page.button(label, '#extras').click();
  Object.defineProperty(input, 'files', { configurable: true, value: files.map(({ name, bytes }) => ({ name, arrayBuffer: async () => bytes.slice().buffer })) });
  input.dispatchEvent(new page.window.Event('change'));
};
const partNames = (page) => page.all('#partlist h3').map((node) => node.textContent);

test('an intro, an ending and hits can be added, set, checked, saved in the zip and opened again', async (t) => {
  const page = await open(t);
  assert.deepEqual(partNames(page), ['Ending', 'Hit: alarm'], 'the demo has some');
  choose(page, 'Add an intro', tone('lead in.wav', 4.7));
  await page.until(() => partNames(page).length === 3, 'the intro');
  page.give(tone('pad.wav', 8), tone('drum.wav', 8, 90)); // 4 bars at 120 BPM
  await page.until(() => page.names().length === 2, 'stems');
  assert.deepEqual(partNames(page), ['Intro'], 'the intro stays, the parts of the demo go');
  assert.equal((await page.json()).intro.bars, 2, 'two whole bars at the new tempo');
  choose(page, 'Add an ending', tone('end.wav', 1));
  await page.until(() => partNames(page).length === 2, 'the ending');
  choose(page, 'Add a hit', tone('boss.wav', 1, 100), tone('boss.wav', 1, 150));
  await page.until(() => partNames(page).length === 4, 'two hits');
  assert.deepEqual(partNames(page), ['Intro', 'Ending', 'Hit: boss', 'Hit: boss 2']);

  const field = (part, label) => page.all('#partlist li')[part].querySelectorAll('label').values().find((node) => node.textContent.startsWith(label)).querySelector('input,select');
  page.change(field(2, 'Loop meanwhile'), '25');
  page.change(field(3, 'Name'), 'boss'); // taken, so it stays
  page.change(field(3, 'Name'), 'win');
  page.change(field(3, 'Starts on'), 'now');
  page.change(field(1, 'Volume'), '150');
  page.change(field(0, 'Bars before'), '3');
  assert.match(page.$('#checks li').firstChild.textContent, /^The intro ends 1\.3 s before the loop starts/);
  page.change(field(0, 'Bars before'), '2');
  assert.equal(page.$('#checks li'), null);
  const before = await page.json();
  assert.deepEqual([before.intro, before.ending, before.hits], [
    { file: 'lead-in.wav', bars: 2, gain: 1 }, { file: 'end.wav', gain: 1.5 },
    [{ name: 'boss', file: 'boss.wav', gain: 1, on: 'beat', duck: 0.25 }, { name: 'win', file: 'boss-2.wav', gain: 1, on: 'now', duck: 0.6 }],
  ]);
  assert.match(page.$('#use pre').textContent, /onBigMoment = \(\) => music\.hit\("boss"\);\nconst onGameOver = \(\) => music\.end\(\);/);

  page.button('Save everything as .zip').click();
  await page.until(() => page.saved.at(-1).name.endsWith('.zip'), 'the zip');
  const zip = page.saved.at(-1);
  assert.deepEqual((await readZip(zip.bytes)).map(({ name }) => name).slice(1, 7), ['pad.wav', 'drum.wav', 'lead-in.wav', 'end.wav', 'boss.wav', 'boss-2.wav']);
  page.button('Start empty').click();
  assert.deepEqual(partNames(page), []);
  page.give(zip);
  await page.until(() => page.names().length === 2, 'the project again');
  assert.deepEqual(await page.json(), before);
  for (const title of ['Hit: win', 'Hit: boss', 'Ending', 'Intro']) page.$(`[aria-label="Remove ${title}"]`).click();
  const after = await page.json();
  assert.deepEqual(['intro', 'ending', 'hits'].filter((key) => key in after), []);
  assert.deepEqual(page.errors, []);
});

test('a reload brings back the stems, intro, ending and hits', async (t) => {
  const kept = new Map();
  const page = await open(t, { kept });
  page.give(tone('pad.wav', 8));
  await page.until(() => page.names().length === 1, 'a stem');
  choose(page, 'Add an intro', tone('in.wav', 2));
  await page.until(() => partNames(page).length === 1, 'the intro');
  choose(page, 'Add a hit', tone('hey.wav', 0.5));
  await page.until(() => partNames(page).length === 2, 'the hit');
  await page.until(() => kept.get('files')?.length === 3 && kept.get('project').includes('hey.wav'), 'the browser storage');
  const again = await open(t, { kept, stems: 1 });
  assert.deepEqual(partNames(again), ['Intro', 'Hit: hey']);
  assert.deepEqual(await again.json(), await page.json());
});

test('Listen plays each part where the game would, and the status says when the loop starts', async (t) => {
  const page = await open(t, { seconds: 12 });
  page.give(tone('pad.wav', 8));
  await page.until(() => page.names().length === 1, 'a stem');
  choose(page, 'Add an intro', tone('in.wav', 2, 330));
  await page.until(() => partNames(page).length === 1, 'the intro');
  choose(page, 'Add an ending', tone('out.wav', 1, 550));
  await page.until(() => partNames(page).length === 2, 'the ending');
  choose(page, 'Add a hit', tone('hey.wav', 0.5, 770));
  await page.until(() => partNames(page).length === 3, 'the hit');
  const listen = (title) => page.$(`[aria-label="Listen ${title}"]`).click();
  const seen = [];
  const look = () => seen.push([page.$('#status').textContent, page.$('#play').getAttribute('aria-label')]);
  const out = await render(page.context(), [
    { time: 0.5, run: () => { listen('Intro'); look(); } },
    { time: 4, run: () => { listen('Hit: hey'); } },
    { time: 5, run: () => { listen('Ending'); look(); } },
    { time: 9, run: () => { listen('Ending'); look(); } },
  ]);
  assert.deepEqual(seen, [['Intro, loop in 2.0 s', 'Stop'], ['Stopped', 'Play'], ['Stopped', 'Play']]);
  /** How much of one pitch there is in a tenth of a second. */
  const has = (hz, from) => {
    let [re, im] = [0, 0];
    const start = Math.round(from * RATE);
    for (let i = 0; i < RATE / 10; i++) { re += out[start + i] * Math.cos((2 * Math.PI * hz * i) / RATE); im += out[start + i] * Math.sin((2 * Math.PI * hz * i) / RATE); }
    return Math.hypot(re, im) / (RATE / 20) > 0.1;
  };
  const heard = (from) => [220, 330, 550, 770].filter((hz) => has(hz, from));
  assert.deepEqual([1, 3, 4.6, 5.7, 6.6, 8, 9.5, 10.3, 11.5].map(heard), [[330], [220], [220, 770], [220], [550], [], [220], [550], []]);
  assert.deepEqual(page.errors, []);
});

test('the zip works as a game would use it: served over http, loaded by its own copy of the player', async (t) => {
  const page = await open(t);
  page.button('Save everything as .zip').click();
  await page.until(() => page.saved.length > 0, 'the zip');
  const files = new Map((await readZip(page.saved[0].bytes)).map(({ name, bytes }) => [`/${name}`, bytes]));
  assert.ok(new TextDecoder().decode(files.get('/example.html')).includes("loadMoodStems('night-watch.json')"));
  const server = createServer((request, response) => {
    const body = files.get(decodeURIComponent(request.url));
    response.writeHead(body ? 200 : 404).end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const folder = await mkdtemp(join(tmpdir(), 'moodstems-'));
    await writeFile(join(folder, 'moodstems.mjs'), files.get('/moodstems.js'));
    const { loadMoodStems } = await import(pathToFileURL(join(folder, 'moodstems.mjs')));
    const context = new OfflineAudioContext(2, 2 * 44100, 44100); // not the rate it was made at
    const base = `http://127.0.0.1:${server.address().port}`;
    const music = await loadMoodStems(`${base}/night-watch.json`, { context });
    assert.equal(music.project.stems.length, 6);
    assert.deepEqual([music.project.ending.file, music.project.hits[0].name], ['nightfall.wav', 'alarm']);
    music.hit('alarm');
    music.play();
    const out = (await context.startRendering()).getChannelData(0);
    assert.ok(out.some((x) => Math.abs(x) > 0.05));
    files.delete('/drums.wav');
    await assert.rejects(loadMoodStems(`${base}/night-watch.json`, { context }), /Could not load drums\.wav \(HTTP 404\)/);
  } finally { server.close(); }
});
