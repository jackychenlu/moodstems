# MoodStems

[繁體中文](README.zh-TW.md)

Drop the stems of a song into a web page, say how loud each one is when things are calm, tense or a fight, and hear the music move between them in time. Then take the result into your web game with a player of about 4.8 kB (gzipped).

- **Editor:** one HTML file. No account, no server, no upload. Your audio stays in the browser.
- **Intensity slider:** every stem has a level per mood, and the slider moves through all of them at once.
- **Intro, ending and hits:** an intro that leads into the loop, an ending that closes it on the bar, and one-off hits (a boss appears, a wave is won) that land on the beat while the loop makes room.
- **Checks:** it tells you which file is too short, padded with silence or too loud together with the rest, and offers the fix.
- **Export:** a zip with the JSON, your audio, the player and a working example page.

MIT licence. The demo music is synthesised by the code in this repository, so there are no recordings to clear.

## Try it

```sh
npm install
npm run build
```

Then open `dist/site/index.html` in a browser. It also works straight from disk.

Export your stems from your music software at the same tempo, all from bar 1 and all the same length. A stem that is shorter by a whole number of bars can repeat. WAV is the safest format, because MP3 and AAC add silence at the start that browsers do not all remove in the same way.

An intro may ring on past its last bar: say how many bars it has, and the loop starts under the tail. An ending and hits can be any length.

## Use it in a game

Unpack the zip next to your game and serve it over http.

```js
import { loadMoodStems } from './moodstems.js';

const music = await loadMoodStems('boss-fight.json');
startButton.onclick = () => music.play(); // browsers need a click or tap first

music.setMood('battle');   // waits for the next bar, or whatever the project says
music.setIntensity(0.7);   // or follow your game's own danger value, right away

// later, while it plays
music.hit('boss');         // on top of the music, on the next beat
music.end();               // the next bar brings the ending
```

It is safe to call `setMood` or `setIntensity` every frame. Asking again for the same thing does not restart the fade.

| | |
|---|---|
| `loadMoodStems(url, { context, output })` | Loads the JSON and its audio. Pass your own `AudioContext`, and an `AudioNode` to send the music to |
| `play({ from, intro })` | Starts with the intro, if there is one. `intro: false` skips it, and so does `from`, in seconds into the loop |
| `stop(fade)` | Fades out everything, in seconds |
| `end({ on, fade })` | Finishes on the next bar with the project's ending, or with a fade if it has none. Returns the seconds until the last sound is over |
| `hit(name, { on, gain })` | Plays a one-off hit in time with the music. Works while the loop is stopped too |
| `setMood(name, { on, fade })` | `on` is `'now'`, `'beat'`, `'bar'` or `'loop'`. `fade` is in seconds |
| `setIntensity(0 to 1, { on, fade })` | Starts now and takes 0.15 s, unless you say otherwise |
| `mute(name, true)` | One stem, by name or number |
| `volume` | All of the music |
| `playing`, `mood`, `intensity`, `heard`, `waiting`, `introLeft`, `position` | For drawing. `heard` is the intensity partway through a fade, `introLeft` the seconds until the loop starts |

The package is not on npm. Use `moodstems.js` from the zip, or `dist/moodstems.min.js` after a build.

## The file

```json
{
  "format": "moodstems",
  "version": 1,
  "name": "Boss Fight",
  "bpm": 120,
  "beatsPerBar": 4,
  "bars": 8,
  "switchOn": "bar",
  "fadeBeats": 2,
  "gain": 0.9,
  "moods": [
    { "name": "calm", "at": 0 },
    { "name": "battle", "at": 1 }
  ],
  "stems": [
    { "name": "pad", "file": "pad.wav", "levels": [1, 0.4] },
    { "name": "drums", "file": "drums.wav", "levels": [0, 1], "bars": 2, "offset": 0.025 }
  ],
  "intro": { "file": "intro.wav", "bars": 2, "gain": 1 },
  "ending": { "file": "ending.wav", "gain": 1 },
  "hits": [
    { "name": "boss", "file": "boss.wav", "gain": 1, "on": "beat", "duck": 0.6 }
  ]
}
```

- `levels` has one gain from 0 to 1 per mood. Between two moods the gain is a straight line.
- `at` places a mood on the 0 to 1 intensity scale. Up to 8 moods, lowest first.
- `bars` on a stem means that the file is that long and repeats. `offset` skips seconds at the start of the file.
- `intro`, `ending` and `hits` are optional. `bars` on the intro is when the loop starts. `duck` is how loud the loop stays during a hit, and 1 leaves it alone.
- Players from before these parts existed ignore them and play the loop. Take the new `moodstems.js` from the zip to hear them.
- A broken file is refused with a list of everything that is wrong and where.

## How the stems stay together

Browsers loop exactly the samples they are given. Two files that differ by one sample drift apart a little more on every pass. MoodStems cuts every stem to the same whole number of samples before it plays, and starts them all at one moment on the audio clock, so there is nothing left to drift. It also smooths the last 10 ms of each loop so that it does not click.

## What has been tested, and what has not

`npm test` runs 65 tests. The sound tests render real audio through [node-web-audio-api](https://github.com/ircam-ismm/node-web-audio-api), a Web Audio engine for Node, and look at the samples:

- Noise and the same noise upside down, from files of different lengths, still cancel to silence after 60 loops and two mood changes.
- 1,200 random mood, intensity and mute changes, many in the middle of another fade, never make a step larger than the fades allow.
- The loop starts on the exact sample where the intro's bars end, the ending on the bar, and a hit on its beat. 600 random hits, endings, stops and starts never click.
- The page runs in a simulated browser (jsdom): add files, drag levels, undo, export a zip, open it again, load it over http.

**Not tested yet:** no version of this has been heard or seen in a real browser or on a phone. That includes the layout, touch, sound delay on each browser and on Bluetooth, and how the demo music sounds. Compressed files (MP3, OGG, M4A, FLAC) have not been tried in a browser either; the tests use WAV. If something is off, please open an issue with your browser and device.

On Linux the tests need PipeWire's library (`libpipewire-0.3-0t64` on Ubuntu 24.04), because node-web-audio-api links to it.

## Limits

- Everything is decoded into memory: about 23 MB for one minute of one stereo stem at 48 kHz. Keep loops short on phones.
- One loop per project, with one intro and one ending.
- The check for distortion looks at the loop. It does not add hits on top.
- Web only. The JSON is simple enough to read elsewhere, but there is no Unity or Godot player.

## Related

[orchestre-js](https://github.com/ClementRivaille/orchestre-js) is a code library for layered music in web games. [SoundQuest](https://github.com/pascalmmk/soundquest) is a stem mixer with game states that runs on its own server. [Amplitude](https://github.com/AmplitudeAudio/sdk) is a full audio engine for native games.
