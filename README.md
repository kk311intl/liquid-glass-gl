# Liquid Glass GL

單檔、零相依的 WebGL 液態玻璃。把頁面桌布畫成紋理，在玻璃元素邊緣依 Snell 定律折射（含色散），中間沿用元素自己的 `backdrop-filter` 磨砂。WebGL2 不可用時不做任何事，元素保留原本的 CSS 磨砂。

直接用瀏覽器打開 `index.html` 就能看示範。

## 特點

- 邊緣折射、色散、內陰影、亮線與斜面高光
- 磨砂參數直接讀元素的 `backdrop-filter`（`blur`、`saturate`、`brightness`）
- 捲動時玻璃與桌布保持對齊；固定、黏住或在 `<dialog>` 裡的玻璃也能畫
- 開關與滑桿的玻璃透鏡（彈簧動畫）
- `.glass-tabs` 分頁列的滑動透鏡
- 失效（沒有 WebGL2、GPU 環境遺失、桌布畫不出來）時自動退回 CSS

## 快速開始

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

開關、滑桿與分頁列需要的樣式見 `index.html` 開頭「引擎需要的樣式」一段。

## 桌布與玻璃元素

- 桌布依序找 `.wallpaper` 元素、`.console-wallpaper` 元素（有背景圖時）、`body::before`。支援同源的 `url()` 圖片、`linear-gradient`、`radial-gradient`；不支援 `repeating-*` 與 `conic-gradient`。
- 引擎只看得到桌布，看不到頁面其他內容。
- 玻璃元素用半透明的 `background-color`；有 `background-image` 的元素會被略過。
- 畫好第一幀才會在元素上標 `data-lg`，CSS 這時才關掉原本的 `backdrop-filter`。

## API 摘要

`LiquidGlassGL`

| 方法 | 說明 |
| --- | --- |
| `sync(owner, items)` | 以 `owner` 為鍵登記一組玻璃元素，不在清單裡的會卸下。`items` 可以是元素或 `[元素, { pseudo: '::before' }]` |
| `attach(el, opt)`／`detach(el)` | 單獨掛上／卸下一個元素 |
| `paint()` | 版面或桌布變了時重讀樣式並重畫 |
| `kick(ms)` | 接下來 `ms` 毫秒持續重畫（自訂動畫時用） |
| `view(top, height)` | 頁面放在被撐成全高的 iframe 裡時，由外層傳入目前可見的那一段，只畫這一段 |
| `ok()`／`ready()`／`flat()` | WebGL 是否可用／桌布紋理是否就緒／是否處於減少動態模式 |
| `onFail(fn)` | 引擎失效、退回 CSS 時呼叫 |
| `probe(x, y)`／`off()` | 測試用：讀共用畫布某點的顏色／畫布位移 |

光影可用 CSS 變數調整：`--lg-gl-rim`、`--lg-gl-shine`、`--lg-gl-disp`、`--lg-gl-shade`、`--lg-gl-frost`（模糊倍率）、`--lg-gl-bezel`（折射帶寬度，px）、`--lg-gl-depth`（折射強度）。

`LiquidGlassControls`

- `observe(root)`：在文件或 shadow root 裡自動接上 `input.ios-switch`、`input[type=range].ios-range`、`.segments`；`select[data-tabs]` 會換成分段按鈕。
- 顏色用 `--lgc-on`、`--lgc-off`、`--lgc-fill`、`--lgc-rest`、`--lgc-track`、`--lgc-track-h` 設定。
- 其他：`kick()`、`tabs(select)`、`views()`、`ok`、`onFail(fn)`。

`LiquidGlassTabs`

- 載入後自動掃描 `.glass-tabs`，選中的按鈕（`.active`、`aria-current=page`、`aria-selected=true`、`aria-pressed=true`）下方放一顆會滑動的 `.tab-lens`。把 `.tab-lens` 也交給 `LiquidGlassGL.sync` 就會是玻璃。
- `scan(root)` 用於 shadow root；`place(bar)` 立即對齊。

## 瀏覽器需求與備援

- 需要 WebGL2 與 CSS `:has()`（近期的 Chrome、Edge、Safari、Firefox）。
- 沒有 WebGL2、偏好減少透明度（`prefers-reduced-transparency`）、GPU 環境遺失或桌布畫不出來時，移除所有畫布，元素保留 CSS 磨砂。
- 偏好減少動態（`prefers-reduced-motion`）或 `<html data-reduce-motion>` 時暫時卸下玻璃、不算折射，關掉後自動重新掛上。

## 參考

- [bilalgursen/liquid-glass](https://github.com/bilalgursen/liquid-glass)（MIT）：光影做法；開關與滑桿的透鏡著色器與彈簧移植自此專案。

## 授權

MIT，見 [LICENSE](LICENSE)。
