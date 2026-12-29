<div align="center">

<h1>MoodStems 🎚️</h1>

<p align="center">
  <img src="https://img.shields.io/badge/%E6%92%AD%E6%94%BE%E5%99%A8-%E7%B4%84%204.8%20kB%EF%BC%88gzip%EF%BC%89-c93a2b?style=for-the-badge" alt="播放器: 約 4.8 kB（gzip）">
  <img src="https://img.shields.io/badge/%E7%B7%A8%E8%BC%AF%E5%99%A8-%E4%B8%80%E5%80%8B%20HTML%20%E6%AA%94-6d3f7c?style=for-the-badge" alt="編輯器: 一個 HTML 檔">
  <img src="https://img.shields.io/badge/%E4%BD%A0%E7%9A%84%E9%9F%B3%E6%AA%94-%E5%8F%AA%E7%95%99%E5%9C%A8%E7%80%8F%E8%A6%BD%E5%99%A8-27717a?style=for-the-badge" alt="你的音檔: 只留在瀏覽器">
  <img src="https://img.shields.io/badge/%E6%8E%88%E6%AC%8A-MIT-241828?style=for-the-badge" alt="授權: MIT">
</p>

<h3><a href="README.md">English</a> | 繁體中文</h3>

把一首歌的分軌拖進網頁，設定每一軌在<b>平靜</b>、<b>緊張</b>、<b>戰鬥</b>時各要多大聲，<br>
馬上就能聽到音樂跟著拍子切換。

<br>

![編輯器打開示範曲：一列是一軌，一種顏色是一種心情，數字是那一軌在那種心情的音量](docs/editor-zh.png)

</div>

做好後用一個很小的播放器放進你的網頁遊戲。示範音樂是用這個 repo 裡的程式合成的，沒有用到任何錄音。

## 功能特色 🎯

- [x] **編輯器**：只有一個 HTML 檔。不用帳號、不用伺服器、不會上傳
- [x] **強度滑桿**：每一軌在每種心情都有自己的音量，滑桿一次帶動全部
- [x] **跟著拍子切換**：下一拍、下一小節，或循環結束時
- [x] **前奏和結尾**：前奏接進循環，結尾在小節線上把音樂收掉
- [x] **單次音效**：魔王出現、守住一波。落在拍點上，循環同時讓出空間
- [x] **檢查**：指出哪個檔案太短、開頭多了空白，或全部疊起來太大聲，並附上修正按鈕
- [x] **匯出**：一個 zip，裡面有 JSON、你的音檔、播放器和可以直接跑的範例頁

## 環境需求 📦

| 需要 | 用途 |
| :-- | :-- |
| Node 和 npm | 建置編輯器，只要一次 |
| 支援 Web Audio 的瀏覽器 | 編輯器和播放器 |
| 編曲軟體匯出的分軌 | 你自己的音樂。示範曲已經內建 |

## 快速開始 🚀

```sh
git clone https://github.com/jackychenlu/moodstems.git
cd moodstems
npm install
npm run build
```

接著用瀏覽器打開 `dist/site/index.html`，直接從硬碟開也可以。

1. 把分軌拖進頁面，或先按播放聽聽示範曲。
2. 拖曳數字，設定每一軌在每種心情的音量。
3. 播放時移動上方的滑桿，聽聽切換的效果。
4. 看**檢查**的結果，按下要用的修正，再匯出 zip。

### 準備分軌

匯出時請用同一個速度、都從第 1 小節開始、長度都一樣。比較短的分軌只要剛好是整數小節，就可以重複播放。最保險的格式是 WAV，因為 MP3 和 AAC 會在開頭加一點空白，而各瀏覽器去掉空白的方式不一定相同。

前奏的尾音可以拖過最後一小節：設定它有幾小節，循環就會在尾音底下準時開始。結尾和單次音效的長度不限。

## 運作方式 🧭

```mermaid
flowchart LR
    F["你的分軌<br>pad.wav、drums.wav …"] --> E["編輯器<br>設定每種心情的音量"]
    E --> Z["zip<br>JSON、音檔、播放器、<br>範例頁"]
    Z --> P["遊戲裡的播放器"]
    G["setMood('battle')<br>setIntensity(0.7)<br>hit('boss')"] --> P
    P --> O["所有分軌同時開始<br>在拍點上切換"]
```

瀏覽器會照拿到的取樣數原封不動地循環，所以兩個檔案只要差一個取樣，每循環一次就會再錯開一點。MoodStems 播放前會把每一軌切成完全相同的整數取樣數，並在音訊時鐘的同一刻一起開始，所以不會越跑越開。每次循環的最後 10 毫秒也會修平，避免喀一聲。

## 放進遊戲 🕹️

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

## 檔案格式 📄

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

## 測過什麼、沒測過什麼 ✅

`npm test` 會跑 65 項測試。聲音測試是用 Node 版的 Web Audio 引擎 [node-web-audio-api](https://github.com/ircam-ismm/node-web-audio-api) 真的算出音訊，再檢查每個取樣：

- 一軌雜訊和一軌上下顛倒的同一段雜訊，檔案長度不同，循環 60 次、切換兩次心情後，仍然完全抵消成無聲。
- 1,200 次隨機的心情、強度和靜音變化，很多次發生在另一次淡入淡出的途中，都沒有出現超過淡入淡出範圍的跳動。
- 循環準確從前奏結束的那個取樣開始，結尾落在小節線上，單次音效落在拍點上。隨機 600 次單次音效、結尾、停止和重播，都沒有喀聲。
- 網頁在模擬瀏覽器（jsdom）裡跑過：加入檔案、拖曳音量、復原、匯出 zip、重新開啟、用 http 載入。

**還沒測過：** 目前沒有任何人在真的瀏覽器或手機上試過、聽過這一版。上面的截圖只代表編輯器在 Linux 的 Chromium 158 打得開、畫得出來。手機版面、觸控、各瀏覽器和藍牙的聲音延遲，以及示範音樂好不好聽，都還不知道。MP3、OGG、M4A、FLAC 也還沒在瀏覽器試過，測試只用 WAV。遇到問題請開 issue，附上瀏覽器和裝置。

在 Linux 上跑測試需要 PipeWire 的函式庫（Ubuntu 24.04 是 `libpipewire-0.3-0t64`），因為 node-web-audio-api 會用到它。

## 限制 ⚠️

- 音檔會全部解碼到記憶體：48 kHz 立體聲一軌一分鐘約 23 MB。手機上請用短一點的循環。
- 一個專案只有一段循環，加上一段前奏和一段結尾。
- 破音檢查只看循環，不會把單次音效疊上去算。
- 只支援網頁。JSON 很單純，別的環境也讀得懂，但還沒有 Unity 或 Godot 的播放器。

## 常見問題 🤔

### ❓ 在遊戲裡按了播放卻沒聲音

瀏覽器規定要先點一下或按一下，網頁才能出聲。請像範例那樣，從按鈕呼叫 `music.play()`。

### ❓ 循環接回開頭時有空隙

先看**檢查**。通常是檔案短了一點，或開頭有空白，按旁邊的修正按鈕就好。

### ❓ Unity 或 Godot 能用嗎？

還沒有它們的播放器。JSON 很單純，可以自己讀。

## 類似的工具 🧰

[orchestre-js](https://github.com/ClementRivaille/orchestre-js) 是給網頁遊戲用的分層音樂函式庫。[SoundQuest](https://github.com/pascalmmk/soundquest) 是有遊戲狀態的分軌混音器，需要自己的伺服器。[Amplitude](https://github.com/AmplitudeAudio/sdk) 是給原生遊戲用的完整音訊引擎。

## 授權 📝

MIT，見 [LICENSE](LICENSE)。
