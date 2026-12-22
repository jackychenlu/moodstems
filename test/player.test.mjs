import assert from 'node:assert/strict';
import test from 'node:test';
import { Player } from '../dist/player.js';
import { biggestStep, bufferOf, offline, project, random, render } from './helpers.mjs';

// These render real audio through a full Web Audio engine (node-web-audio-api) and look at the samples.
const RATE = 48000;
const START = Math.ceil(0.03 * RATE);

const flat = (length) => new Float32Array(length).fill(1);
const stem = (name, levels, more = {}) => ({ name, file: `${name}.wav`, levels, ...more });

test('stems stay together to the sample over 60 loops, whatever their files look like', async () => {
  // Noise, and the same noise upside down. Together they are silence, but only if they line up exactly.
  // The second file is cut at a different place, and the tempo does not give a whole number of samples.
  const next = random(5);
  const noise = Float32Array.from({ length: 40000 }, () => next() - 0.5);
  const p = project({ bpm: 173.3, beatsPerBar: 1, bars: 2, stems: [stem('a', [1, 1, 1]), stem('b', [1, 1, 0])] });
  const length = Math.round((2 * 60 * RATE) / 173.3);
  const context = offline((length * 60) / RATE + 0.1);
  const a = noise.slice(0, length + 2000);
  const b = noise.slice(0, length + 3000).map((x) => -x);
  const player = new Player(context, p, [bufferOf(context, a), bufferOf(context, b)]);
  player.play();
  // Moods come and go; at the end b is back at full level and the two must cancel again.
  const out = await render(context, [
    { time: 10, run: () => player.setMood('battle') },
    { time: 20, run: () => player.setMood('calm') },
  ]);
  const loud = (from, to) => out.slice(from * RATE, to * RATE).reduce((most, x) => Math.max(most, Math.abs(x)), 0);
  assert.equal(loud(0, 10), 0);
  assert.ok(loud(12, 20) > 0.4);
  assert.ok(loud(22, 41) < 1e-7, `left over: ${loud(22, 41)}`);
});

test('a mood change starts on the bar and lasts as long as the project says', async () => {
  const context = offline(5);
  const player = new Player(context, project(), [bufferOf(context, flat(4 * RATE))]);
  player.play();
  let waiting;
  const out = await render(context, [{ time: 0.7, run: () => { player.setMood('battle'); waiting = player.waiting; } }]);
  const bar = START + 2 * RATE;
  assert.ok(Math.abs(waiting - (bar / RATE - 0.7)) < 0.005);
  assert.equal(out[bar - 1], 1);
  assert.ok(out[bar + 200] < 1);
  assert.ok(Math.abs(out[bar + RATE / 4] - 0.5) < 1e-3, 'halfway after half a beat');
  assert.ok(out[bar + RATE / 2 + 2] < 1e-6, 'done after one beat');
});

for (const [on, expected] of [['now', 0.7 + 0.03], ['beat', 0.03 + 1], ['bar', 0.03 + 2], ['loop', 0.03 + 4]]) {
  test(`switching on "${on}"`, async () => {
    const context = offline(4.5);
    const player = new Player(context, project(), [bufferOf(context, flat(4 * RATE))]);
    player.play();
    const out = await render(context, [{ time: 0.7, run: () => player.setMood('battle', { on, fade: 0.05 }) }]);
    const moved = out.findIndex((x, i) => i > START + 600 && x < 1) / RATE;
    assert.ok(Math.abs(moved - expected) < 0.004, `moved at ${moved}`);
  });
}

test('asking for the same mood every frame does not restart the fade', async () => {
  const context = offline(6);
  const player = new Player(context, project({ fadeBeats: 6 }), [bufferOf(context, flat(4 * RATE))]);
  player.play();
  const frames = Array.from({ length: 250 }, (_, i) => ({ time: 0.5 + i / 50, run: () => player.setMood('battle') }));
  const out = await render(context, frames);
  assert.ok(out[START + 5 * RATE + 10] < 1e-6);
});

test('hundreds of random changes never click, and the last one wins', async () => {
  for (const seed of [1, 2, 3, 4]) {
    const next = random(seed * 7919);
    const context = offline(12);
    const player = new Player(context, project({ bpm: 141, stems: [stem('a', [1, 0.3, 0]), stem('b', [0, 0.6, 1])] }), [bufferOf(context, flat(200000)), bufferOf(context, flat(200000).map((x) => x / 2))]);
    player.play();
    const steps = Array.from({ length: 300 }, () => ({ time: 0.1 + next() * 9.5, run: () => {
      const dice = next();
      const on = ['now', 'beat', 'bar', 'loop'][Math.floor(next() * 4)];
      if (dice < 0.45) player.setIntensity(next(), { fade: 0.05 + next() });
      else if (dice < 0.8) player.setMood(['calm', 'tense', 'battle'][Math.floor(next() * 3)], { on, fade: 0.05 + next() });
      else player.mute(next() < 0.5 ? 'a' : 1, next() < 0.4);
    } }));
    steps.push({ time: 9.8, run: () => { player.mute('a', false); player.mute('b', false); player.setMood('tense', { on: 'now', fade: 0.1 }); } });
    const out = await render(context, steps);
    // The fastest allowed fade here is 50 ms over a range of 1.5, so no sample may move further than that.
    const limit = 1.5 / (0.05 * RATE);
    assert.ok(biggestStep(out, START + 600) < limit * 1.05, `seed ${seed}: step ${biggestStep(out, START + 600)}, limit ${limit}`);
    assert.ok(Math.abs(out[11 * RATE] - (0.3 + 0.3)) < 1e-6, `seed ${seed}: ended at ${out[11 * RATE]}`);
  }
});

test('muting works at once even while a mood change waits for its bar', async () => {
  const context = offline(3.5);
  const player = new Player(context, project(), [bufferOf(context, flat(4 * RATE))]);
  player.play();
  const out = await render(context, [
    { time: 0.5, run: () => player.setMood('tense') },
    { time: 0.7, run: () => player.mute('a') },
    { time: 1.2, run: () => player.mute('a', false) },
  ]);
  assert.ok(out[0.9 * RATE] < 1e-6);
  assert.ok(Math.abs(out[1.5 * RATE] - 1) < 1e-6);
  assert.ok(Math.abs(out[3 * RATE] - 0.5) < 1e-6, 'and the change still happens');
});

test('starts and stops without a click, and starts again from the top or from a place', async () => {
  const context = offline(3);
  const ramp = Float32Array.from({ length: 4 * RATE }, (_, i) => 0.5 + i / (8 * RATE));
  const player = new Player(context, project({ stems: [stem('a', [1, 1, 1])] }), [bufferOf(context, ramp)]);
  player.play();
  const heard = [];
  const out = await render(context, [
    { time: 1, run: () => player.stop() },
    { time: 1.5, run: () => { heard.push(player.playing); player.play({ from: 2 }); } },
    { time: 2, run: () => { heard.push(player.playing); heard.push(player.position); } },
  ]);
  assert.ok(biggestStep(out) < 0.004, `step ${biggestStep(out)}`);
  assert.equal(out[1.3 * RATE], 0);
  assert.equal(heard[0], false);
  assert.equal(heard[1], true);
  assert.ok(Math.abs(heard[2].seconds - 2.47) < 0.01);
  assert.deepEqual([heard[2].bar, heard[2].beat], [1, 0]);
});

test('a mood picked before play is the one you hear first', async () => {
  const context = offline(1);
  const player = new Player(context, project(), [bufferOf(context, flat(4 * RATE))]);
  player.setMood('tense');
  assert.equal(player.mood, 'tense');
  player.play();
  assert.ok(Math.abs((await render(context))[RATE / 2] - 0.5) < 1e-6);
});

test('mistakes get a useful message', () => {
  const context = offline(1);
  const player = new Player(context, project(), [bufferOf(context, flat(100))]);
  assert.throws(() => player.setMood('sad'), /No mood called "sad"\. This project has: calm, tense, battle/);
  assert.throws(() => player.setIntensity(NaN), /must be a number/);
  assert.throws(() => player.mute('zither'), /No stem called "zither"/);
  assert.throws(() => new Player(context, project(), []), /Expected 1 audio buffers, got 0/);
  assert.throws(() => new Player(offline(1, 44100), project(), [bufferOf(context, flat(100))]), /decoded at 48000 Hz/);
});
