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

async function open(t, { language = 'en', seconds = 8 } = {}) {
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
  await until(() => names().length === 6, 'the demo');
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
    music.play();
    const out = (await context.startRendering()).getChannelData(0);
    assert.ok(out.some((x) => Math.abs(x) > 0.05));
    files.delete('/drums.wav');
    await assert.rejects(loadMoodStems(`${base}/night-watch.json`, { context }), /Could not load drums\.wav \(HTTP 404\)/);
  } finally { server.close(); }
});
