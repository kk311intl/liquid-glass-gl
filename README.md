# Liquid Glass GL · v1.1.0

[中文](#中文) / [日本語](#日本語) / [English](#english)

## 中文

單檔、零相依的 WebGL 液態玻璃。玻璃邊緣依 Snell 定律折射桌布並帶色散，中間沿用元素自己的 `backdrop-filter` 磨砂；WebGL2 不可用時退回 CSS。

不熟悉程式時，可把儲存庫連結和以下提示詞交給能讀檔、改檔的 AI：

> 請先讀這個儲存庫的 README、index.html 和 glass.js 開頭的說明，再把液態玻璃加進我的網頁。它是一支沒有相依套件的 JavaScript，把頁面桌布畫成紋理，在玻璃元素邊緣做折射。我不會寫程式，請說明每一步和預期結果，先問我的網頁檔案在哪裡、哪些元素要變成玻璃。沿用 glass.js，不要重寫；保留網頁原本的樣式與功能，讓 WebGL 不可用時仍有 CSS 磨砂。完成後用瀏覽器檢查畫面、捲動與手機寬度。

直接用瀏覽器打開 `index.html` 就能看示範。

- 邊緣折射、色散、內陰影、亮線與斜面高光，磨砂直接讀元素的 `backdrop-filter`。
- 捲動與 iPhone 頁面回彈時，玻璃與桌布保持對齊；固定、黏住或在 `<dialog>` 裡的玻璃也能畫。
- 開關、滑桿、分段控制的玻璃透鏡，以及 `.glass-tabs` 分頁列的滑動透鏡。

### 安裝

下載 `glass.js`，放進網頁：

```html
<style>
  html { background: #111; }              /* body 不要設不透明底色 */
  .wallpaper { position: fixed; inset: 0; z-index: -2;
    background: radial-gradient(circle at 30% 30%, #f66 0 20%, transparent 21%), linear-gradient(135deg, #123, #345); }
  .card { border-radius: 24px; background-color: rgba(255,255,255,.08); backdrop-filter: blur(14px) saturate(1.6); }

  /* 引擎需要的樣式 */
  .lg-lens { display: none }
  [data-lg] > .lg-lens { display: block; position: absolute !important; inset: auto; z-index: -2 !important; margin: 0 !important;
    padding: 0 !important; border: 0 !important; overflow: hidden; pointer-events: none; transform: none !important }
  .lg-lens > canvas { display: block; width: 100%; height: 100% }
  [data-lg]:has(> .lg-lens) { backdrop-filter: none !important; isolation: isolate }
  [data-lg~=static]:has(> .lg-lens) { position: relative }
  [data-lg] > .lg-lens.lg-sticky { position: sticky !important; display: block; width: 0; height: 0; overflow: visible }
  [data-lg] > .lg-lens.lg-sticky > canvas { position: absolute }
  .lg-stage { display: block; position: fixed; left: 0; top: 0; z-index: -1; margin: 0; border: 0; pointer-events: none }
  [data-lg~=flow] { backdrop-filter: none !important }
</style>

<div class="wallpaper"></div>
<div class="card">玻璃卡片</div>

<script src="glass.js"></script>
<script>
  LiquidGlassGL.sync('page', [...document.querySelectorAll('.card')]);
</script>
```

開關、滑桿與分頁列需要的樣式，見 `index.html` 開頭「Styles the engine needs」一段。

### 設定與使用

- 桌布依序找 `.wallpaper` 元素、有背景圖的 `.console-wallpaper` 元素、`body::before`。支援同源的 `url()` 圖片、`linear-gradient`、`radial-gradient`，不支援 `repeating-*` 與 `conic-gradient`。
- 引擎只看得到桌布，看不到頁面其他內容。玻璃元素用半透明的 `background-color`；有 `background-image` 的元素會略過。
- 畫好第一幀才標上 `data-lg`，CSS 這時才關掉原本的 `backdrop-filter`。

| `LiquidGlassGL` | 用途 |
| --- | --- |
| `sync(owner, items)` | 登記一組玻璃元素，不在清單裡的會卸下。`items` 是元素或 `[元素, { pseudo: '::before' }]` |
| `attach(el, opt)`、`detach(el)` | 單獨掛上、卸下一個元素 |
| `paint()` | 版面或桌布變了時重讀樣式並重畫；桌布元素改變大小時會自動重畫 |
| `kick(ms)` | 接下來 `ms` 毫秒持續重畫，自訂動畫時用 |
| `view(top, height)` | 頁面在被撐成全高的 iframe 裡時，只畫外層傳入的可見範圍 |
| `ok()`、`ready()`、`flat()` | WebGL 是否可用、桌布是否就緒、是否處於減少動態模式 |
| `onFail(fn)` | 引擎失效、退回 CSS 時呼叫 |
| `probe(x, y)`、`off()` | 測試用：讀共用畫布某點的顏色、畫布位移 |

| CSS 變數 | 用途 |
| --- | --- |
| `--lg-gl-rim`、`--lg-gl-shine`、`--lg-gl-disp`、`--lg-gl-shade` | 亮線、高光、色散、內陰影的強度 |
| `--lg-gl-frost` | 模糊倍率，越小越通透 |
| `--lg-gl-bezel`、`--lg-gl-depth` | 折射帶寬度（px）、折射強度 |
| `--lgc-on`、`--lgc-off`、`--lgc-fill`、`--lgc-rest`、`--lgc-track`、`--lgc-track-h` | 控制項的顏色與軌道高度 |

`LiquidGlassControls.observe(root)` 在文件或 shadow root 裡自動接上 `input.ios-switch`、`input[type=range].ios-range`、`.segments`，並把 `select[data-tabs]` 換成分段按鈕；另有 `kick()`、`tabs(select)`、`views()`、`ok`、`onFail(fn)`。

`LiquidGlassTabs` 載入後自動掃描 `.glass-tabs`，在選中的按鈕（`.active`、`aria-current=page`、`aria-selected=true`、`aria-pressed=true`）下方放一顆滑動的 `.tab-lens`；把 `.tab-lens` 也交給 `sync` 就會是玻璃。分頁列比畫面寬時，選中的分頁會自動捲進畫面。`scan(root)` 用於 shadow root，`place(bar)` 立即對齊。

### 維護與驗證

更新時換成新版的 `glass.js`，再打開 `index.html` 檢查：頁首應顯示「WebGL 玻璃已啟用」。

需要 WebGL2 與 CSS `:has()`，近期的 Chrome、Edge、Safari、Firefox 都支援。偏好減少透明度、GPU 環境遺失或桌布畫不出來時，移除所有畫布並保留 CSS 磨砂；偏好減少動態或設了 `<html data-reduce-motion>` 時暫時卸下玻璃，關掉後自動恢復。

光影做法參考 [bilalgursen/liquid-glass](https://github.com/bilalgursen/liquid-glass)（MIT），控制項的透鏡著色器與彈簧移植自該專案。

© 2026 kk311intl，採用 [MIT](LICENSE) 授權。

## 日本語

1 ファイル、依存なしの WebGL リキッドグラスです。ガラスの縁はスネルの法則で壁紙を屈折させて色分散を付け、内側は要素自身の `backdrop-filter` のすりガラスを使います。WebGL2 が使えないときは CSS に戻ります。

プログラミングに慣れていない場合は、リポジトリの URL と次のプロンプトを、ファイルを読み書きできる AI に渡してください。

> まずこのリポジトリの README、index.html、glass.js 冒頭の説明を読み、私の Web ページにリキッドグラスを追加してください。これは依存パッケージのない JavaScript で、ページの壁紙をテクスチャに描き、ガラス要素の縁で屈折させます。私はコードを書けないので、各手順と期待される結果を説明し、最初にページのファイルの場所と、ガラスにしたい要素を質問してください。glass.js はそのまま使い、書き直さないでください。ページの元のスタイルと機能を残し、WebGL が使えないときも CSS のすりガラスになるようにしてください。最後にブラウザで表示、スクロール、スマートフォンの幅を確認してください。

`index.html` をブラウザで開くとデモを見られます。

- 縁の屈折、色分散、内側の影、輪郭の光、面取りのハイライト。すりガラスは要素の `backdrop-filter` から読み取ります。
- スクロール中や iPhone のバウンス中も、ガラスと壁紙がずれません。固定、sticky、`<dialog>` 内のガラスにも対応します。
- スイッチ、スライダー、セグメントのガラスレンズと、`.glass-tabs` タブバーの動くレンズ。

### 導入

`glass.js` をダウンロードし、ページに追加します。

```html
<style>
  html { background: #111; }              /* body に不透明な背景色を付けない */
  .wallpaper { position: fixed; inset: 0; z-index: -2;
    background: radial-gradient(circle at 30% 30%, #f66 0 20%, transparent 21%), linear-gradient(135deg, #123, #345); }
  .card { border-radius: 24px; background-color: rgba(255,255,255,.08); backdrop-filter: blur(14px) saturate(1.6); }

  /* エンジンに必要なスタイル */
  .lg-lens { display: none }
  [data-lg] > .lg-lens { display: block; position: absolute !important; inset: auto; z-index: -2 !important; margin: 0 !important;
    padding: 0 !important; border: 0 !important; overflow: hidden; pointer-events: none; transform: none !important }
  .lg-lens > canvas { display: block; width: 100%; height: 100% }
  [data-lg]:has(> .lg-lens) { backdrop-filter: none !important; isolation: isolate }
  [data-lg~=static]:has(> .lg-lens) { position: relative }
  [data-lg] > .lg-lens.lg-sticky { position: sticky !important; display: block; width: 0; height: 0; overflow: visible }
  [data-lg] > .lg-lens.lg-sticky > canvas { position: absolute }
  .lg-stage { display: block; position: fixed; left: 0; top: 0; z-index: -1; margin: 0; border: 0; pointer-events: none }
  [data-lg~=flow] { backdrop-filter: none !important }
</style>

<div class="wallpaper"></div>
<div class="card">ガラスカード</div>

<script src="glass.js"></script>
<script>
  LiquidGlassGL.sync('page', [...document.querySelectorAll('.card')]);
</script>
```

スイッチ、スライダー、タブバーに必要なスタイルは、`index.html` 冒頭の「Styles the engine needs」にあります。

### 設定と利用

- 壁紙は `.wallpaper` 要素、背景画像のある `.console-wallpaper` 要素、`body::before` の順に探します。同一オリジンの `url()` 画像、`linear-gradient`、`radial-gradient` に対応し、`repeating-*` と `conic-gradient` には対応しません。
- エンジンに見えるのは壁紙だけで、ページの他の内容は見えません。ガラス要素には半透明の `background-color` を使います。`background-image` のある要素は対象外です。
- 最初のフレームを描いてから `data-lg` を付け、その時点で CSS が元の `backdrop-filter` を無効にします。

| `LiquidGlassGL` | 用途 |
| --- | --- |
| `sync(owner, items)` | ガラス要素の一覧を登録し、一覧にないものを外します。`items` は要素または `[要素, { pseudo: '::before' }]` |
| `attach(el, opt)`、`detach(el)` | 要素を個別に付ける、外す |
| `paint()` | レイアウトや壁紙が変わったときに読み直して描画。壁紙要素の大きさが変わったときは自動 |
| `kick(ms)` | `ms` ミリ秒のあいだ描画を続ける。独自のアニメーション用 |
| `view(top, height)` | 全高に広げた iframe 内のページで、外側から渡された表示範囲だけを描画 |
| `ok()`、`ready()`、`flat()` | WebGL が使えるか、壁紙の準備ができたか、視差効果を減らす設定中か |
| `onFail(fn)` | エンジンが停止し CSS に戻るときに呼び出し |
| `probe(x, y)`、`off()` | テスト用：共有キャンバスの色、キャンバスの位置ずれ |

| CSS 変数 | 用途 |
| --- | --- |
| `--lg-gl-rim`、`--lg-gl-shine`、`--lg-gl-disp`、`--lg-gl-shade` | 輪郭の光、ハイライト、色分散、内側の影の強さ |
| `--lg-gl-frost` | ぼかしの倍率。小さいほど透明 |
| `--lg-gl-bezel`、`--lg-gl-depth` | 屈折する縁の幅（px）、屈折の強さ |
| `--lgc-on`、`--lgc-off`、`--lgc-fill`、`--lgc-rest`、`--lgc-track`、`--lgc-track-h` | コントロールの色とトラックの高さ |

`LiquidGlassControls.observe(root)` は、文書または shadow root 内の `input.ios-switch`、`input[type=range].ios-range`、`.segments` に自動で適用し、`select[data-tabs]` をセグメントに置き換えます。ほかに `kick()`、`tabs(select)`、`views()`、`ok`、`onFail(fn)` があります。

`LiquidGlassTabs` は読み込み後に `.glass-tabs` を自動で探し、選択中のボタン（`.active`、`aria-current=page`、`aria-selected=true`、`aria-pressed=true`）の下に動く `.tab-lens` を置きます。`.tab-lens` も `sync` に渡すとガラスになります。タブバーが画面より広いときは、選択中のタブが見える位置まで自動でスクロールします。`scan(root)` は shadow root 用、`place(bar)` はすぐに位置を合わせます。

### 保守と検証

更新するときは `glass.js` を新しい版に置き換え、`index.html` を開きます。先頭に「WebGL 玻璃已啟用」（WebGL ガラス有効）と表示されれば正常です。

WebGL2 と CSS `:has()` が必要で、最近の Chrome、Edge、Safari、Firefox が対応しています。透明度を下げる設定、GPU コンテキストの喪失、壁紙を描けない場合は、キャンバスをすべて外して CSS のすりガラスを残します。視差効果を減らす設定または `<html data-reduce-motion>` のあいだはガラスを一時的に外し、解除すると自動で戻ります。

光の表現は [bilalgursen/liquid-glass](https://github.com/bilalgursen/liquid-glass)（MIT）を参考にし、コントロールのレンズシェーダーとスプリングは同プロジェクトから移植しました。

© 2026 kk311intl、[MIT](LICENSE) ライセンスで公開しています。

## English

WebGL liquid glass in a single file with no dependencies. Edges refract the wallpaper by Snell's law with dispersion, and the middle uses the element's own `backdrop-filter` frost. Without WebGL2 it falls back to CSS.

If you do not write code, give the repository link and this prompt to an AI that can read and edit files:

> First read this repository's README, index.html and the notes at the top of glass.js, then add liquid glass to my web page. It is JavaScript without dependencies that draws the page's wallpaper into a texture and refracts it at the edges of glass elements. I do not write code, so explain each step and its expected result, and first ask where my page's files are and which elements should become glass. Use glass.js as it is, without rewriting it. Keep the page's existing styles and features, and make sure it still has CSS frost when WebGL is unavailable. Finish by checking the page in a browser, including scrolling and phone width.

Open `index.html` in a browser to see the demo.

- Edge refraction, dispersion, inner shadow, rim light and bevel highlight; frost is read from the element's `backdrop-filter`.
- Glass stays aligned with the wallpaper while scrolling and during the iPhone bounce. Fixed, sticky and `<dialog>` glass works too.
- Glass lenses for switches, sliders and segments, and a sliding lens for `.glass-tabs` tab bars.

### Install

Download `glass.js` and add it to your page:

```html
<style>
  html { background: #111; }              /* keep body free of an opaque background */
  .wallpaper { position: fixed; inset: 0; z-index: -2;
    background: radial-gradient(circle at 30% 30%, #f66 0 20%, transparent 21%), linear-gradient(135deg, #123, #345); }
  .card { border-radius: 24px; background-color: rgba(255,255,255,.08); backdrop-filter: blur(14px) saturate(1.6); }

  /* styles the engine needs */
  .lg-lens { display: none }
  [data-lg] > .lg-lens { display: block; position: absolute !important; inset: auto; z-index: -2 !important; margin: 0 !important;
    padding: 0 !important; border: 0 !important; overflow: hidden; pointer-events: none; transform: none !important }
  .lg-lens > canvas { display: block; width: 100%; height: 100% }
  [data-lg]:has(> .lg-lens) { backdrop-filter: none !important; isolation: isolate }
  [data-lg~=static]:has(> .lg-lens) { position: relative }
  [data-lg] > .lg-lens.lg-sticky { position: sticky !important; display: block; width: 0; height: 0; overflow: visible }
  [data-lg] > .lg-lens.lg-sticky > canvas { position: absolute }
  .lg-stage { display: block; position: fixed; left: 0; top: 0; z-index: -1; margin: 0; border: 0; pointer-events: none }
  [data-lg~=flow] { backdrop-filter: none !important }
</style>

<div class="wallpaper"></div>
<div class="card">Glass card</div>

<script src="glass.js"></script>
<script>
  LiquidGlassGL.sync('page', [...document.querySelectorAll('.card')]);
</script>
```

The styles needed for switches, sliders and tab bars are at the top of `index.html`, under "Styles the engine needs".

### Configure and use

- The wallpaper is the first of: a `.wallpaper` element, a `.console-wallpaper` element with a background image, `body::before`. Same-origin `url()` images, `linear-gradient` and `radial-gradient` work; `repeating-*` and `conic-gradient` do not.
- The engine sees only the wallpaper, not the rest of the page. Give glass elements a translucent `background-color`; elements with a `background-image` are skipped.
- `data-lg` is set after the first frame is drawn, and only then does CSS turn off the original `backdrop-filter`.

| `LiquidGlassGL` | Purpose |
| --- | --- |
| `sync(owner, items)` | Register a list of glass elements and detach those no longer in it. `items` are elements or `[element, { pseudo: '::before' }]` |
| `attach(el, opt)`, `detach(el)` | Attach or detach one element |
| `paint()` | Read styles again and redraw after a layout or wallpaper change; automatic when the wallpaper element resizes |
| `kick(ms)` | Keep redrawing for `ms` milliseconds, for your own animations |
| `view(top, height)` | For a page in an iframe stretched to full height: draw only the visible part passed in from outside |
| `ok()`, `ready()`, `flat()` | Whether WebGL works, the wallpaper is ready, reduced motion is on |
| `onFail(fn)` | Called when the engine stops and falls back to CSS |
| `probe(x, y)`, `off()` | For tests: a color on the shared canvas, the canvas offset |

| CSS variable | Purpose |
| --- | --- |
| `--lg-gl-rim`, `--lg-gl-shine`, `--lg-gl-disp`, `--lg-gl-shade` | Strength of rim light, highlight, dispersion and inner shadow |
| `--lg-gl-frost` | Blur multiplier; lower is clearer |
| `--lg-gl-bezel`, `--lg-gl-depth` | Width of the refraction band in px, strength of refraction |
| `--lgc-on`, `--lgc-off`, `--lgc-fill`, `--lgc-rest`, `--lgc-track`, `--lgc-track-h` | Control colors and track height |

`LiquidGlassControls.observe(root)` attaches to every `input.ios-switch`, `input[type=range].ios-range` and `.segments` in a document or shadow root, and replaces `select[data-tabs]` with segments. It also has `kick()`, `tabs(select)`, `views()`, `ok` and `onFail(fn)`.

`LiquidGlassTabs` finds `.glass-tabs` by itself and puts a sliding `.tab-lens` under the selected button (`.active`, `aria-current=page`, `aria-selected=true` or `aria-pressed=true`). Pass `.tab-lens` to `sync` as well to make it glass. When the bar is wider than the screen, the selected tab scrolls into view. Use `scan(root)` for shadow roots and `place(bar)` to align at once.

### Maintain and verify

To update, replace `glass.js` with the new version and open `index.html`; the first card should say 「WebGL 玻璃已啟用」 (WebGL glass is on).

It needs WebGL2 and CSS `:has()`, which recent Chrome, Edge, Safari and Firefox support. With reduced transparency, a lost GPU context or a wallpaper that cannot be drawn, all canvases are removed and the CSS frost stays. With reduced motion or `<html data-reduce-motion>`, glass is detached for the time being and returns by itself.

The lighting follows [bilalgursen/liquid-glass](https://github.com/bilalgursen/liquid-glass) (MIT); the lens shader and springs of the controls are ported from it.

© 2026 kk311intl, licensed under [MIT](LICENSE).

