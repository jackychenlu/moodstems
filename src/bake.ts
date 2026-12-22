import { loopFrames, type Project, type Stem } from './format.js';

/** Length of the touch-up that hides a loop point. */
export const SEAM_SECONDS = 0.01;

/**
 * Turns one channel of a decoded file into a loop of exactly `frames` samples.
 *
 * Browsers loop whatever samples they are given, so two files that differ by one sample drift apart
 * a little more on every pass. Giving every stem the same number of samples makes drift impossible.
 */
export function bakeChannel(input: Float32Array, frames: number, offset: number, repeats: number, blend: number): Float32Array<ArrayBuffer> {
  const out = new Float32Array(frames);
  const starts = Array.from({ length: repeats + 1 }, (_, r) => Math.round((r * frames) / repeats));

  for (let r = 0; r < repeats; r++) {
    out.set(input.subarray(offset, offset + starts[r + 1] - starts[r]), starts[r]);
  }
  for (let r = 0; r < repeats; r++) {
    const length = starts[r + 1] - starts[r];
    const fade = Math.min(blend, length);
    const rest = input.subarray(offset + length, offset + length + fade);
    const head = starts[r + 1] % frames;
    if (rest.length < fade || continues(rest, input.subarray(offset, offset + fade))) continue;
    // The file rings on past the loop point: let that die away under the next pass. The start of the
    // next pass itself stays as it is, because fading it in would soften a drum on the first beat.
    for (let i = 0; i < fade; i++) out[head + i] += rest[i] * (1 - i / fade) ** 2;
  }
  for (let r = 0; r < repeats; r++) {
    const length = starts[r + 1] - starts[r];
    const fade = Math.min(blend, length);
    const end = starts[r + 1];
    const missing = Math.max(0, offset + length - input.length);
    if (missing > 0 && missing < length) {
      const last = end - missing;
      if (missing < fade) out.fill(out[last - 1], last, end);
      else bend(out, starts[r], last, 0, fade);
    }
    bend(out, starts[r], end, out[end % frames], fade);
  }
  return out;
}

/** True when what follows the loop point is the start of the loop again, as in a file that holds two passes. */
function continues(rest: Float32Array, head: Float32Array): boolean {
  let difference = 0;
  let energy = 0;
  for (let i = 0; i < rest.length; i++) {
    difference += (rest[i] - head[i]) ** 2;
    energy += rest[i] ** 2 + head[i] ** 2;
  }
  return difference <= energy * 0.1;
}

/** Eases the samples just before `end` so that the last one lands on `target`. */
function bend(out: Float32Array, start: number, end: number, target: number, length: number): void {
  const gap = target - out[end - 1];
  for (let i = 0; i < length && end - 1 - i >= start; i++) {
    const weight = 1 - i / length;
    out[end - 1 - i] += gap * weight * weight;
  }
}

/** Every channel of one stem, cut to the project's loop. */
export function bakeStem(channels: Float32Array[], sampleRate: number, project: Project, stem: Stem): Float32Array<ArrayBuffer>[] {
  const frames = loopFrames(project, sampleRate);
  const offset = Math.round((stem.offset ?? 0) * sampleRate);
  const repeats = Math.max(1, Math.round(project.bars / (stem.bars ?? project.bars)));
  return channels.map((channel) => bakeChannel(channel, frames, offset, repeats, Math.round(SEAM_SECONDS * sampleRate)));
}
