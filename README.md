<div align="center">

<h1>MoodStems 🎚️</h1>

<p align="center">
  <img src="https://img.shields.io/badge/player-about%204.8%20kB%20gzipped-c93a2b?style=for-the-badge" alt="player: about 4.8 kB gzipped">
  <img src="https://img.shields.io/badge/editor-one%20HTML%20file-6d3f7c?style=for-the-badge" alt="editor: one HTML file">
  <img src="https://img.shields.io/badge/your%20audio-stays%20in%20the%20browser-27717a?style=for-the-badge" alt="your audio: stays in the browser">
  <img src="https://img.shields.io/badge/license-MIT-241828?style=for-the-badge" alt="license: MIT">
</p>

<h3>English | <a href="README.zh-TW.md">繁體中文</a></h3>

Drop the stems of a song into a web page, say how loud each one is when things are<br>
<b>calm</b>, <b>tense</b> or <b>a fight</b>, and hear the music move between them in time.

<br>

![The editor with the demo song: one row per stem, one colour per mood, and the level of each stem in each mood](docs/editor.png)

</div>

Then take the result into your web game with a small player. The demo music is synthesised by the code in this repository, so there are no recordings to clear.

## Features 🎯

- [x] **Editor:** one HTML file. No account, no server, no upload
- [x] **Intensity slider:** every stem has a level per mood, and the slider moves through all of them at once
- [x] **Changes in time:** on the beat, the next bar or the end of the loop
- [x] **Intro and ending:** an intro that leads into the loop, an ending that closes it on the bar
- [x] **Hits:** a boss appears, a wave is won. They land on the beat while the loop makes room
- [x] **Checks:** it says which file is too short, padded with silence or too loud together with the rest, and offers the fix
- [x] **Export:** a zip with the JSON, your audio, the player and a working example page

## Requirements 📦

| You need | For |
| :-- | :-- |
| Node and npm | Building the editor once |
| A browser with Web Audio | The editor and the player |
| Stems from your music software | Your own music. The demo song is built in |

## Quick start 🚀

```sh
git clone https://github.com/jackychenlu/moodstems.git
cd moodstems
npm install
npm run build
```

Then open `dist/site/index.html` in a browser. It also works straight from disk.

1. Drop your stems on the page, or press play and listen to the demo song first.
2. Drag the numbers: one level per stem and mood.
3. Move the slider at the top while it plays, and listen to the changes.
4. Read **Checks**, press the fixes you want, and export the zip.

### Preparing your stems

Export them at the same tempo, all from bar 1 and all the same length. A stem that is shorter by a whole number of bars can repeat. WAV is the safest format, because MP3 and AAC add silence at the start that browsers do not all remove in the same way.

An intro may ring on past its last bar: say how many bars it has, and the loop starts under the tail. An ending and hits can be any length.

## How it works 🧭

```mermaid
flowchart LR
    F["Your stems<br>pad.wav, drums.wav …"] --> E["Editor<br>levels per mood"]
    E --> Z["Zip<br>JSON, audio, player,<br>example page"]
    Z --> P["Player in your game"]
    G["setMood('battle')<br>setIntensity(0.7)<br>hit('boss')"] --> P
    P --> O["Every stem starts at one moment<br>and changes on the beat"]
```

Browsers loop exactly the samples they are given. Two files that differ by one sample drift apart a little more on every pass. MoodStems cuts every stem to the same whole number of samples before it plays, and starts them all at one moment on the audio clock, so there is nothing left to drift. It also smooths the last 10 ms of each loop so that it does not click.

## Use it in a game 🕹️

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

## The file 📄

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

## What has been tested, and what has not ✅

`npm test` runs 65 tests. The sound tests render real audio through [node-web-audio-api](https://github.com/ircam-ismm/node-web-audio-api), a Web Audio engine for Node, and look at the samples:

- Noise and the same noise upside down, from files of different lengths, still cancel to silence after 60 loops and two mood changes.
- 1,200 random mood, intensity and mute changes, many in the middle of another fade, never make a step larger than the fades allow.
- The loop starts on the exact sample where the intro's bars end, the ending on the bar, and a hit on its beat. 600 random hits, endings, stops and starts never click.
- The page runs in a simulated browser (jsdom): add files, drag levels, undo, export a zip, open it again, load it over http.

**Not tested yet:** no person has heard or tried this in a browser or on a phone. The picture above shows that the editor opens and draws in headless Chromium 158 on Linux, and no more than that. Still open: the layout on a phone, touch, sound delay on each browser and on Bluetooth, and how the demo music sounds. Compressed files (MP3, OGG, M4A, FLAC) have not been tried in a browser either; the tests use WAV. If something is off, please open an issue with your browser and device.

On Linux the tests need PipeWire's library (`libpipewire-0.3-0t64` on Ubuntu 24.04), because node-web-audio-api links to it.

## Limits ⚠️

- Everything is decoded into memory: about 23 MB for one minute of one stereo stem at 48 kHz. Keep loops short on phones.
- One loop per project, with one intro and one ending.
- The check for distortion looks at the loop. It does not add hits on top.
- Web only. The JSON is simple enough to read elsewhere, but there is no Unity or Godot player.

## Questions 🤔

### ❓ I pressed play in my game and hear nothing

Browsers need a click or a tap before a page may make sound. Call `music.play()` from a button, as in the example.

### ❓ There is a gap where the loop starts again

Look at **Checks**. A file that is a little too short or starts with silence is the usual cause, and the button there fixes it.

### ❓ Can I use it in Unity or Godot?

There is no player for them. The JSON is simple enough to read yourself.

## Similar tools 🧰

[orchestre-js](https://github.com/ClementRivaille/orchestre-js) is a code library for layered music in web games. [SoundQuest](https://github.com/pascalmmk/soundquest) is a stem mixer with game states that runs on its own server. [Amplitude](https://github.com/AmplitudeAudio/sdk) is a full audio engine for native games.

## License 📝

MIT, see [LICENSE](LICENSE).
