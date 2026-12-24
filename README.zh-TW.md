# MoodStems

[English](README.md)

把一首歌的分軌拖進網頁，設定每一軌在平靜、緊張、戰鬥時各要多大聲，馬上就能聽到音樂跟著拍子切換。做好後用一個約 4.8 kB（gzip 後）的播放器放進你的網頁遊戲。

- **編輯器：** 只有一個 HTML 檔。不用帳號、不用伺服器、不會上傳，音檔只留在瀏覽器裡。
- **強度滑桿：** 每一軌在每種心情都有自己的音量，滑桿一次帶動全部。
- **前奏、結尾和單次音效：** 前奏接進循環，結尾在小節線上把音樂收掉，單次音效（魔王出現、守住一波）會落在拍點上，循環同時讓出空間。
- **檢查：** 會指出哪個檔案太短、開頭多了空白，或全部疊起來太大聲，並附上修正按鈕。
- **匯出：** 一個 zip，裡面有 JSON、你的音檔、播放器和可以直接跑的範例頁。

採用 MIT 授權。示範音樂是用這個 repo 裡的程式合成的，沒有用到任何錄音。

## 試試看

```sh
npm install
npm run build
```

接著用瀏覽器打開 `dist/site/index.html`，直接從硬碟開也可以。

從編曲軟體匯出分軌時，請用同一個速度、都從第 1 小節開始、長度都一樣。比較短的分軌只要剛好是整數小節，就可以重複播放。最保險的格式是 WAV，因為 MP3 和 AAC 會在開頭加一點空白，而各瀏覽器去掉空白的方式不一定相同。

前奏的尾音可以拖過最後一小節：設定它有幾小節，循環就會在尾音底下準時開始。結尾和單次音效的長度不限。

## 放進遊戲

把 zip 解壓縮到遊戲旁邊，用 http 伺服器開啟。

```js
import { loadMoodStems } from './moodstems.js';

const music = await loadMoodStems('boss-fight.json');
startButton.onclick = () => music.play(); // 瀏覽器規定要先點一下才能出聲

music.setMood('battle');   // 等下一小節才換，或照專案的設定
music.setIntensity(0.7);   // 也可以直接跟著遊戲的危險程度走，馬上生效

// 之後，播放途中
music.hit('boss');         // 疊在音樂上，落在下一拍
music.end();               // 到下一小節換成結尾
```

每一格畫面都呼叫 `setMood` 或 `setIntensity` 也沒關係，重複要求同一件事不會讓淡入淡出重來。

| | |
|---|---|
| `loadMoodStems(url, { context, output })` | 載入 JSON 和音檔。可以傳入自己的 `AudioContext`，以及音樂要送去的 `AudioNode` |
| `play({ from, intro })` | 有前奏就從前奏開始。`intro: false` 會跳過前奏，指定 `from`（循環裡的第幾秒）也會 |
| `stop(fade)` | 全部淡出，單位是秒 |
| `end({ on, fade })` | 在下一小節用專案的結尾收掉，沒有結尾就淡出。回傳到最後一個聲音結束還有幾秒 |
| `hit(name, { on, gain })` | 跟著拍子播一次單次音效。循環停著時也能用 |
| `setMood(name, { on, fade })` | `on` 是 `'now'`、`'beat'`、`'bar'` 或 `'loop'`，`fade` 是秒數 |
| `setIntensity(0 到 1, { on, fade })` | 沒有指定時馬上開始，花 0.15 秒 |
| `mute(name, true)` | 靜音一軌，用名稱或編號 |
| `volume` | 整體音量 |
| `playing`、`mood`、`intensity`、`heard`、`waiting`、`introLeft`、`position` | 畫畫面用。`heard` 是淡入淡出途中當下的強度，`introLeft` 是循環開始前還有幾秒 |

目前沒有發佈到 npm。請用 zip 裡的 `moodstems.js`，或建置後的 `dist/moodstems.min.js`。

## 檔案格式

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

- `levels` 是每種心情各一個 0 到 1 的音量，兩種心情之間走直線。
- `at` 是這種心情在 0 到 1 強度上的位置，最多 8 種，由低到高排。
- 分軌的 `bars` 表示檔案只有這麼長，會重複播放。`offset` 是檔案開頭要跳過的秒數。
- `intro`、`ending`、`hits` 都可以不寫。前奏的 `bars` 決定循環什麼時候開始。`duck` 是單次音效播放時循環保留多大聲，1 表示不變。
- 之前匯出的舊播放器會略過這三項，只播循環。要聽到它們，請改用 zip 裡新的 `moodstems.js`。
- 檔案有錯時會拒絕載入，並一次列出所有問題和位置。

## 分軌怎麼保持同步

瀏覽器會照拿到的取樣數原封不動地循環，所以兩個檔案只要差一個取樣，每循環一次就會再錯開一點。MoodStems 播放前會把每一軌切成完全相同的整數取樣數，並在音訊時鐘的同一刻一起開始，所以不會越跑越開。每次循環的最後 10 毫秒也會修平，避免喀一聲。

## 測過什麼、沒測過什麼

`npm test` 會跑 65 項測試。聲音測試是用 Node 版的 Web Audio 引擎 [node-web-audio-api](https://github.com/ircam-ismm/node-web-audio-api) 真的算出音訊，再檢查每個取樣：

- 一軌雜訊和一軌上下顛倒的同一段雜訊，檔案長度不同，循環 60 次、切換兩次心情後，仍然完全抵消成無聲。
- 1,200 次隨機的心情、強度和靜音變化，很多次發生在另一次淡入淡出的途中，都沒有出現超過淡入淡出範圍的跳動。
- 循環準確從前奏結束的那個取樣開始，結尾落在小節線上，單次音效落在拍點上。隨機 600 次單次音效、結尾、停止和重播，都沒有喀聲。
- 網頁在模擬瀏覽器（jsdom）裡跑過：加入檔案、拖曳音量、復原、匯出 zip、重新開啟、用 http 載入。

**還沒測過：** 目前沒有任何人在真的瀏覽器或手機上看過、聽過這一版。版面、觸控、各瀏覽器和藍牙的聲音延遲，以及示範音樂好不好聽，都還不知道。MP3、OGG、M4A、FLAC 也還沒在瀏覽器試過，測試只用 WAV。遇到問題請開 issue，附上瀏覽器和裝置。

在 Linux 上跑測試需要 PipeWire 的函式庫（Ubuntu 24.04 是 `libpipewire-0.3-0t64`），因為 node-web-audio-api 會用到它。

## 限制

- 音檔會全部解碼到記憶體：48 kHz 立體聲一軌一分鐘約 23 MB。手機上請用短一點的循環。
- 一個專案只有一段循環，加上一段前奏和一段結尾。
- 破音檢查只看循環，不會把單次音效疊上去算。
- 只支援網頁。JSON 很單純，別的環境也讀得懂，但還沒有 Unity 或 Godot 的播放器。

## 相關專案

[orchestre-js](https://github.com/ClementRivaille/orchestre-js) 是給網頁遊戲用的分層音樂函式庫。[SoundQuest](https://github.com/pascalmmk/soundquest) 是有遊戲狀態的分軌混音器，需要自己的伺服器。[Amplitude](https://github.com/AmplitudeAudio/sdk) 是給原生遊戲用的完整音訊引擎。
