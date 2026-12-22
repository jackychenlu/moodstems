import assert from 'node:assert/strict';
import test from 'node:test';
import { levelAt, loopFrames, parseProject } from '../dist/format.js';
import { project } from './helpers.mjs';

test('a good file comes back unchanged', () => {
  const input = project({ stems: [{ name: 'a', file: 'a.wav', levels: [1, 0.5, 0], offset: 0.02, bars: 1 }] });
  assert.deepEqual(parseProject(JSON.parse(JSON.stringify(input))), input);
});

test('gain may be left out, and unknown fields are dropped', () => {
  const { gain, ...rest } = project();
  const parsed = parseProject({ ...rest, extra: 1 });
  assert.equal(parsed.gain, 1);
  assert.equal('extra' in parsed, false);
});

test('one error lists every problem, with where it is', () => {
  const bad = project({ bpm: '120', switchOn: 'later', stems: [{ name: '', file: 'a.wav', levels: [1, 2] }, null] });
  assert.throws(() => parseProject(bad), (error) => {
    for (const part of ['bpm must be', 'switchOn must be one of now, beat, bar, loop', 'stems[0].name', 'stems[0].levels must have 3 numbers', 'stems[0].levels[1]', 'stems[1] must be an object']) {
      assert.ok(error.message.includes(part), `missing: ${part}\n${error.message}`);
    }
    return true;
  });
});

for (const [what, input, message] of [
  ['something else', { hello: 1 }, /"format" must be "moodstems"/],
  ['not an object', [], /expected a JSON object/],
  ['a newer version', project({ version: 2 }), /version 1, not 2/],
  ['moods out of order', project({ moods: [{ name: 'a', at: 0 }, { name: 'b', at: 0 }, { name: 'c', at: 1 }] }), /moods\[1\]\.at must be higher/],
  ['two moods with one name', project({ moods: [{ name: 'a', at: 0 }, { name: 'a', at: 0.5 }, { name: 'c', at: 1 }] }), /"a" is used twice/],
  ['a stem that cannot repeat evenly', project({ bars: 4, stems: [{ name: 'a', file: 'a', levels: [1, 1, 1], bars: 3 }] }), /divide the project's 4 bars/],
]) test(`refuses ${what}`, () => assert.throws(() => parseProject(input), message));

test('levels run in straight lines between moods and hold outside them', () => {
  const moods = [{ name: 'a', at: 0.2 }, { name: 'b', at: 0.4 }, { name: 'c', at: 1 }];
  const at = (x) => Math.round(levelAt([0, 1, 0.4], moods, x) * 1e6) / 1e6;
  assert.deepEqual([0, 0.2, 0.3, 0.4, 0.7, 1, 2].map(at), [0, 0, 0.5, 1, 0.7, 0.4, 0.4]);
});

test('an odd tempo still gives a whole number of samples', () => {
  assert.equal(loopFrames(project({ bpm: 97, bars: 7 }), 44100), Math.round((7 * 4 * 60 * 44100) / 97));
});
