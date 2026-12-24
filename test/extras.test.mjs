import assert from 'node:assert/strict';
import test from 'node:test';
import { parseProject } from '../dist/format.js';
import { Player, sortExtras } from '../dist/player.js';
import { biggestStep, bufferOf, offline, project, random, render } from './helpers.mjs';

const RATE = 48000;
const START = Math.ceil(0.03 * RATE);
const flat = (length, value = 1) => new Float32Array(length).fill(value);
const at = (out, seconds) => out[START + Math.round(seconds * RATE)];
const near = (got, want, what, off = 1e-6) => assert.ok(Math.abs(got - want) <= off, `${what}: ${got} instead of ${want}`);
const BAR = 2 * RATE; // 120 BPM, 4 beats

const full = (over = {}) => project({
  stems: [{ name: 'a', file: 'a.wav', levels: [1, 1, 1] }],
  intro: { file: 'intro.wav', bars: 1, gain: 0.5 },
  ending: { file: 'end.wav', gain: 0.25 },
  hits: [{ name: 'boom', file: 'boom.wav', gain: 1, on: 'beat', duck: 0.4 }, { name: 'ding', file: 'ding.wav', gain: 0.5, on: 'now', duck: 1 }],
  ...over,
});
/** Loop of 1, intro of 1 with a ring of half a second, ending of 1 for a second, hits of 0.1 for 0.6 s. */
function player(context, p = full(), loop = flat(2 * BAR)) {
  return new Player(context, p, [bufferOf(context, loop)], { extras: {
    intro: bufferOf(context, flat(BAR + RATE / 2)), ending: bufferOf(context, flat(RATE)),
    hits: (p.hits ?? []).map(() => bufferOf(context, flat(0.6 * RATE, 0.1))),
  } });
}

test('the intro plays once, rings on, and the loop starts on the exact sample after its bars', async () => {
  const context = offline(12);
  // A loop that starts with a single 1 shows where it begins.
  const loop = flat(2 * BAR, 0);
  loop[0] = 0.75;
  loop.fill(0.25, 1);
  const music = player(context, full(), loop);
  music.play();
  const seen = [];
  const out = await render(context, [
    { time: 1, run: () => seen.push(music.introLeft, music.playing, music.position) },
    { time: 3, run: () => seen.push(music.introLeft, music.position.beat) },
  ]);
  near(out[START + 1000], 0.5, 'intro at its own gain');
  near(out[START + BAR - 1], 0.5, 'nothing of the loop yet');
  near(out[START + BAR], 0.5 + 0.75, 'the first sample of the loop');
  near(out[START + BAR + 1000], 0.75, 'the intro rings on');
  near(out[START + BAR + RATE / 2 + 10], 0.25, 'and is over');
  near(out[START + 3 * BAR], 0.75, 'the second pass has no intro');
  near(seen[0], START / RATE + 2 - 1, 'introLeft', 0.005);
  assert.deepEqual([seen[1], seen[2], seen[3], seen[4]], [true, { seconds: 0, bar: 0, beat: 0 }, 0, 1]);
});

test('play({ from }) and play({ intro: false }) skip the intro', async () => {
  for (const options of [{ from: 1 }, { intro: false }]) {
    const context = offline(1);
    const music = player(context);
    music.play(options);
    assert.equal(music.introLeft, 0);
    near((await render(context))[START + 1000], 1, JSON.stringify(options));
  }
});

test('a mood picked during the intro is ready when the loop starts', async () => {
  const context = offline(3.5);
  const music = player(context, full({ stems: [{ name: 'a', file: 'a.wav', levels: [1, 1, 0.2] }], fadeBeats: 1 }));
  music.play();
  const out = await render(context, [{ time: 0.3, run: () => music.setMood('battle', { on: 'beat' }) }]);
  near(out[START + BAR + RATE * 0.75], 0.2, 'level');
});

test('end() lets the ending take over on the next bar, and says how long it all takes', async () => {
  const context = offline(6);
  const music = player(context);
  music.play({ intro: false });
  let left;
  const out = await render(context, [{ time: 0.5, run: () => { left = music.end(); assert.equal(music.playing, false); assert.equal(music.end() > 0, true); } }]);
  const bar = START + BAR;
  near(out[bar - 1], 1, 'the loop goes on until the bar');
  near(out[bar + 1], 1 + 0.25, 'the ending starts on the bar', 2e-3);
  near(out[bar + 0.06 * RATE], 0.25, 'the loop is gone');
  near(out[bar + RATE + 10], 0, 'silence');
  near(left, bar / RATE + 1 - 0.5, 'seconds left', 0.005);
});

test('end() without an ending fades out from the bar', async () => {
  const context = offline(5);
  const { ending, ...rest } = full({ fadeBeats: 2 });
  const music = player(context, rest);
  music.play({ intro: false });
  const left = [];
  const out = await render(context, [{ time: 0.5, run: () => left.push(music.end()) }, { time: 2.5, run: () => left.push(music.end()) }]);
  near(left[0] - left[1], 2, 'asking again counts the same fade', 0.01);
  near(out[START + BAR + RATE / 2], 0.5, 'halfway', 1e-3);
  near(out[START + BAR + RATE + 10], 0, 'gone');
  assert.ok(biggestStep(out, START + 600) < 1e-4);
});

test('end() during the intro takes the intro along', async () => {
  const context = offline(4);
  const music = player(context, full({ intro: { file: 'i', bars: 2, gain: 1 } }));
  music.play();
  const out = await render(context, [{ time: 0.2, run: () => music.end({ on: 'beat' }) }]);
  near(out[START + RATE / 2 - 1], 1, 'until the beat');
  near(out[START + RATE / 2 + 0.06 * RATE], 0.25, 'only the ending is left');
  near(out[START + 1.6 * RATE], 0, 'and the loop never starts');
});

test('stop() cuts the intro, the ending and hits; play() cuts an old ending', async () => {
  const context = offline(6);
  const music = player(context);
  music.play();
  const out = await render(context, [
    { time: 0.5, run: () => music.hit('ding') },
    { time: 0.7, run: () => music.stop() },
    { time: 1.5, run: () => { music.play({ intro: false }); music.end({ on: 'now' }); } },
    { time: 1.8, run: () => music.stop() },
    { time: 2.5, run: () => { music.play({ intro: false }); music.end({ on: 'now' }); } },
    { time: 2.8, run: () => music.play({ intro: false }) },
  ]);
  near(out[1 * RATE], 0, 'after stop()');
  near(out[1.7 * RATE], 0.25, 'the ending');
  near(out[2 * RATE], 0, 'stopped too');
  near(out[3 * RATE], 1, 'only the new loop');
  assert.ok(biggestStep(out, START + 600) < 0.27, 'nothing bigger than the ending coming in');
});

test('a hit lands on its beat, makes room and gives it back', async () => {
  const context = offline(4);
  const music = player(context);
  music.play({ intro: false });
  const out = await render(context, [{ time: 0.7, run: () => music.hit('boom') }]);
  const beat = START + RATE;
  near(out[beat - 1], 1, 'before');
  near(out[beat], 1.1, 'on the beat', 1e-3);
  near(out[beat + 0.04 * RATE], 0.4 + 0.1, 'room for the hit');
  near(out[beat + 0.59 * RATE], 0.5, 'as long as it lasts');
  near(out[beat + 0.6 * RATE + 0.2 * RATE], 0.7, 'on its way back', 1e-3);
  near(out[beat + 1.01 * RATE], 1, 'back');
});

test('hits on top of each other keep the room until the last one is over', async () => {
  const context = offline(4);
  const music = player(context);
  music.play({ intro: false });
  const out = await render(context, [
    { time: 0.6, run: () => music.hit('boom') },
    { time: 1.2, run: () => { music.hit('boom', { gain: 2 }); music.hit('ding'); } },
  ]);
  near(at(out, 1.75), 0.4 + 0.2 + 0.05, 'second hit, louder, and the ding', 1e-3);
  near(at(out, 2.05), 0.6, 'still room', 1e-3);
  near(at(out, 2.7), 1, 'back');
});

test('hits work without the loop, right away', async () => {
  const context = offline(1);
  const music = player(context);
  music.hit('boom');
  const out = await render(context);
  near(out[START - 1], 0, 'before');
  near(out[START + 10], 0.1, 'soon');
});

test('hundreds of random calls never click and leave everything at its level', async () => {
  for (const seed of [11, 12, 13]) {
    const next = random(seed * 7919);
    const context = offline(12);
    // Smooth sounds, so that any click comes from the player.
    const swell = (length, size) => Float32Array.from({ length }, (_, i) => size * Math.sin((Math.PI * i) / length) ** 2);
    const p = full({ ending: { file: 'e', gain: 1 }, intro: undefined });
    delete p.intro;
    const music = new Player(context, p, [bufferOf(context, flat(2 * BAR))], { extras: { ending: bufferOf(context, swell(RATE, 1)), hits: [bufferOf(context, swell(RATE, 1)), bufferOf(context, swell(RATE / 2, 1))] } });
    music.play();
    const steps = Array.from({ length: 200 }, () => ({ time: 0.1 + next() * 8, run: () => {
      const dice = next();
      const on = ['now', 'beat'][Math.floor(next() * 2)];
      if (dice < 0.5) music.hit(next() < 0.5 ? 'boom' : 'ding', { on, gain: next() * 0.2 });
      else if (dice < 0.6) music.end({ on });
      else if (dice < 0.7) music.stop(0.05);
      else music.play();
    } }));
    steps.push({ time: 8.2, run: () => music.stop() }, { time: 8.6, run: () => music.play() });
    const out = await render(context, steps);
    const limit = 1 / (0.01 * RATE); // play() fades in over 10 ms
    assert.ok(biggestStep(out, START + 600) < limit * 1.6, `seed ${seed}: ${biggestStep(out, START + 600)}`);
    near(out[11 * RATE], 1, `seed ${seed}: the level at the end`);
  }
});

test('the file format: read back unchanged, defaults, and every mistake listed', () => {
  const input = full();
  assert.deepEqual(parseProject(JSON.parse(JSON.stringify(input))), input);
  const short = parseProject(project({ intro: { file: 'i', bars: 1 }, ending: { file: 'e' }, hits: [{ name: 'x', file: 'x' }] }));
  assert.deepEqual([short.intro.gain, short.ending.gain, short.hits[0]], [1, 1, { name: 'x', file: 'x', gain: 1, on: 'beat', duck: 1 }]);
  assert.equal('hits' in parseProject(project()), false, 'old files stay as they were');
  assert.throws(() => parseProject(project({ intro: { file: '', bars: 0.5 }, ending: 3, hits: [{ name: 'x', file: 'x', on: 'soon', duck: 2 }, { name: 'x', file: 'y' }] })), (error) => {
    for (const part of ['intro.file must be', 'intro.bars must be a whole number', 'ending must be an object', 'hits[0].on must be one of', 'hits[0].duck must be', 'hits[1].name "x" is used twice']) assert.ok(error.message.includes(part), `missing: ${part}\n${error.message}`);
    return true;
  });
});

test('mistakes get a useful message', () => {
  const context = offline(1);
  const music = player(context);
  assert.throws(() => music.hit('bang'), /No hit called "bang"\. This project has: boom, ding/);
  assert.throws(() => new Player(context, full(), [bufferOf(context, flat(10))]), /No audio was given for intro\.wav/);
  const [a, b, c, d] = [1, 2, 3, 4].map((n) => bufferOf(context, flat(n)));
  assert.deepEqual(sortExtras(full(), [a, b, c, d, a]), { intro: b, ending: c, hits: [d, a] });
  const { intro, ...rest } = full();
  assert.deepEqual(sortExtras(rest, [a, b, c, d]), { intro: undefined, ending: b, hits: [c, d] });
});
