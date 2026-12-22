import assert from 'node:assert/strict';
import test from 'node:test';
import { bakeChannel, bakeStem } from '../dist/bake.js';
import { biggestStep, project } from './helpers.mjs';

const RATE = 48000;
const BLEND = 480;
const tone = (length, hz = 220.7, start = 0) => Float32Array.from({ length }, (_, i) => 0.8 * Math.sin((2 * Math.PI * hz * (i + start)) / RATE));
/** Two passes end to end, so the loop point is in the middle. */
const twice = (loop) => { const out = new Float32Array(loop.length * 2); out.set(loop); out.set(loop, loop.length); return out; };
const smooth = biggestStep(tone(RATE));
// A ringing end may overlap the next start for 10 ms, so steps can add up to about twice the tone's own.
const limit = smooth * 2.1;

test('a file that already fits is left alone away from the loop point', () => {
  const input = tone(9600);
  const out = bakeChannel(input, 9600, 0, 1, BLEND);
  assert.deepEqual(out.slice(0, 9600 - BLEND), input.slice(0, 9600 - BLEND));
});

for (const [what, length] of [['exactly as long', 9600], ['longer', 14000], ['a few samples longer', 9650], ['a few samples short', 9500], ['one sample short', 9599], ['much shorter', 5000]]) {
  test(`no click at the loop point when the file is ${what}`, () => {
    const out = bakeChannel(tone(length), 9600, 0, 1, BLEND);
    assert.equal(out.length, 9600);
    assert.ok(biggestStep(twice(out)) < limit, `step ${biggestStep(twice(out))}, tone alone ${smooth}`);
  });
}

test('the same check does see the click when nothing is done about it', () => {
  assert.ok(biggestStep(twice(tone(9600))) > smooth * 3);
});

test('a file that holds two passes loops exactly as recorded', () => {
  const input = tone(9600 * 2, 220); // 44 whole cycles in 9600 samples
  assert.ok(bakeChannel(input, 9600, 0, 1, BLEND).every((x, i) => Math.abs(x - input[i]) < 0.03));
});

test('a drum on the first beat keeps its attack when the file is longer than the loop', () => {
  const input = tone(14000, 90);
  for (let i = 0; i < 200; i++) input[i] += 0.5 * Math.exp(-i / 40) * Math.sin(i / 3);
  const out = bakeChannel(input, 9600, 0, 1, BLEND);
  const hit = (data) => data.slice(0, 200).map((x) => Math.abs(x)).reduce((a, b) => Math.max(a, b));
  assert.ok(hit(out) >= hit(input) * 0.95);
});

test('a short stem repeats, also when the loop does not divide into whole samples', () => {
  const input = tone(3400, 220);
  const out = bakeChannel(input, 10001, 0, 3, BLEND);
  assert.equal(out.length, 10001);
  for (const start of [0, 3334, 6667]) assert.ok(Math.abs(out[start + 1000] - input[1000]) < 1e-6);
  assert.ok(biggestStep(twice(out)) < limit);
});

test('offset skips the start of the file', () => {
  const input = new Float32Array(2000);
  input[700] = 1;
  const one = project({ bpm: 240, beatsPerBar: 1, bars: 1 });
  const [out] = bakeStem([input], 4000, one, { name: 'a', file: 'a', levels: [1, 1, 1], offset: 0.175 });
  assert.equal(out.length, 1000);
  assert.equal(out[0], 1);
});

test('every stem of a project gets the same length, whatever its file', () => {
  const p = project({ bpm: 97.3, bars: 4 });
  const lengths = [100, 400000, 473000, 473001, 900000].map((n) => bakeStem([tone(n)], RATE, p, p.stems[0])[0].length);
  assert.equal(new Set(lengths).size, 1);
});
