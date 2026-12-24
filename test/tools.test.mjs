import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import test from 'node:test';
import { checkStem, mixPeak } from '../dist/check.js';
import { demoProject, demoStem } from '../dist/demo.js';
import { parseProject } from '../dist/format.js';
import { encodeWav } from '../dist/wav.js';
import { readZip, writeZip } from '../dist/zip.js';
import { biggestStep, offline, project } from './helpers.mjs';

const RATE = 48000;
const sound = (seconds, quiet = 0) => {
  const data = new Float32Array(Math.round(seconds * RATE)).fill(0.5);
  data.fill(0, 0, Math.round(quiet * RATE));
  return [data];
};
const check = (channels, more = {}) => {
  const p = project({ bars: 8, stems: [{ name: 'a', file: 'a', levels: [1, 1, 1], ...more }] }); // 16 s
  const found = checkStem(channels, RATE, p, p.stems[0]);
  return found && { ...found, ...(found.seconds !== undefined && { seconds: Math.round(found.seconds * 1000) }) };
};

test('checks say what is wrong with a file', () => {
  assert.equal(check(sound(16)), null);
  assert.equal(check(sound(16.008)), null, 'a little overhang is useful');
  assert.deepEqual(check(sound(15.5)), { kind: 'short', seconds: 500 });
  assert.deepEqual(check(sound(18)), { kind: 'long', seconds: 2000 });
  assert.deepEqual(check(sound(16.05, 0.03)), { kind: 'padded', seconds: 30 });
  assert.equal(check(sound(16.05, 0.03), { offset: 0.03 }), null);
  assert.deepEqual(check(sound(4)), { kind: 'repeats', bars: 2 });
  assert.equal(check(sound(4), { bars: 2 }), null);
  assert.deepEqual(check([new Float32Array(16 * RATE)]), { kind: 'silent' });
});

test('the loudest point of a mix counts levels and overall gain', () => {
  const p = project({ gain: 2, stems: [{ name: 'a', file: 'a', levels: [1, 1, 0] }, { name: 'b', file: 'b', levels: [0, 1, 1] }] });
  const stems = [[Float32Array.of(0.1, 0.4), Float32Array.of(0, 0)], [Float32Array.of(0.1, -0.3)]];
  const at = (x) => Math.round(mixPeak(p, stems, x) * 1e4) / 1e4;
  assert.deepEqual([at(0), at(0.5), at(1)], [0.8, 0.6, 0.6]);
});

test('wav files decode back to the same sound', async () => {
  const left = Float32Array.from({ length: 1000 }, (_, i) => Math.sin(i / 9));
  const bytes = encodeWav([left, left.map((x) => x / 2)], RATE);
  const buffer = await offline(1).decodeAudioData(bytes.buffer);
  assert.deepEqual([buffer.numberOfChannels, buffer.length], [2, 1000]);
  assert.ok(left.every((x, i) => Math.abs(buffer.getChannelData(0)[i] - x) < 1e-4 && Math.abs(buffer.getChannelData(1)[i] - x / 2) < 1e-4));
});

test('zips come back whole, also after the system packed them again', async () => {
  const entries = [{ name: '夜.json', bytes: new TextEncoder().encode('{}') }, { name: 'a.wav', bytes: new Uint8Array(70000).fill(7) }];
  const zip = new Uint8Array(await writeZip(entries).arrayBuffer());
  assert.deepEqual(await readZip(zip), entries);

  const body = deflateRawSync(entries[1].bytes);
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50); local.writeUInt16LE(5, 26);
  const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50); central.writeUInt16LE(8, 10);
  central.writeUInt32LE(body.length, 20); central.writeUInt16LE(5, 28);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1, 10); end.writeUInt32LE(35 + body.length, 16);
  const packed = Buffer.concat([local, Buffer.from('a.wav'), body, central, Buffer.from('a.wav'), end]);
  assert.deepEqual(await readZip(new Uint8Array(packed)), [entries[1]]);
  await assert.rejects(readZip(new Uint8Array(50)), /Not a zip/);
});

test('the demo is a valid project whose stems loop cleanly and never distort together', () => {
  const p = parseProject(demoProject());
  const rate = 24000;
  const stems = p.stems.map(({ file }) => demoStem(file, rate));
  for (const [left, right] of stems) {
    assert.equal(left.length, 8 * 4 * 0.6 * rate);
    assert.ok(Math.abs(left[0] - left.at(-1)) <= biggestStep(left) && Math.abs(right[0] - right.at(-1)) <= biggestStep(right));
  }
  for (let x = 0; x <= 1; x += 0.25) {
    const peak = mixPeak(p, stems, x);
    assert.ok(peak > 0.2 && peak < 0.97, `peak ${peak} at ${x}`);
  }
  const loudest = (channels) => Math.max(...channels.map((data) => data.reduce((max, x) => Math.max(max, Math.abs(x)), 0)));
  for (const part of [p.ending, ...p.hits]) {
    const channels = demoStem(part.file, rate);
    assert.ok(loudest(channels.map((data) => data.slice(-50))) < 0.002, `${part.file} dies away before it ends`);
    assert.ok(channels[0][0] === 0 && loudest(channels) * part.gain * p.gain + (part.duck ?? 0) * mixPeak(p, stems, 1) < 1, `${part.file} fits on top`);
  }
  assert.deepEqual(demoStem('drums.wav', 8000), demoStem('drums.wav', 8000));
});
