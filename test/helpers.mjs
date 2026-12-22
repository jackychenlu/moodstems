import { OfflineAudioContext } from 'node-web-audio-api';

export const project = (over = {}) => ({
  format: 'moodstems', version: 1, name: 'Test', bpm: 120, beatsPerBar: 4, bars: 2,
  switchOn: 'bar', fadeBeats: 1, gain: 1,
  moods: [{ name: 'calm', at: 0 }, { name: 'tense', at: 0.5 }, { name: 'battle', at: 1 }],
  stems: [{ name: 'a', file: 'a.wav', levels: [1, 0.5, 0] }],
  ...over,
});

export const offline = (seconds, rate = 48000, channels = 1) => new OfflineAudioContext(channels, Math.round(seconds * rate), rate);

export function bufferOf(context, data) {
  const buffer = context.createBuffer(1, data.length, context.sampleRate);
  buffer.copyToChannel(Float32Array.from(data), 0);
  return buffer;
}

/** Runs `steps` ({ time, run }) while the context renders, and returns the first channel. */
export async function render(context, steps = []) {
  // The engine can only pause between blocks of 128 samples, once per block. Aim at the middle of a block,
  // so that rounding cannot put two steps on the same edge.
  const blocks = new Map();
  for (const { time, run } of steps) {
    const block = Math.floor((time * context.sampleRate) / 128);
    blocks.set(block, [...(blocks.get(block) ?? []), run]);
  }
  const pauses = [...blocks].map(async ([block, runs]) => {
    await context.suspend(((block + 0.5) * 128) / context.sampleRate);
    for (const run of runs) run();
    await context.resume();
  });
  // The engine takes in pauses on its own threads. Starting before it has them all makes it refuse the late ones.
  if (pauses.length > 0) await new Promise((resolve) => setTimeout(resolve, 150));
  const [buffer] = await Promise.all([context.startRendering(), ...pauses]);
  return buffer.getChannelData(0);
}

/** A repeatable random source, so a failure can be run again. */
export function random(seed) {
  let state = seed;
  return () => {
    state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
    return (state >>> 0) / 2 ** 32;
  };
}

/** The biggest jump between neighbouring samples. */
export function biggestStep(data, from = 0, to = data.length) {
  let biggest = 0;
  for (let i = from + 1; i < to; i++) biggest = Math.max(biggest, Math.abs(data[i] - data[i - 1]));
  return biggest;
}
