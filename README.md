# River of Embers 余烬之河

A quiet winter night for the web: a full scene, or just its light on a transparent layer.
一个可离线使用的冬夜组件：可以是完整夜景，也可以只是叠加在任意内容上的透明特效。

**[Watch it live 在线观看](https://claire-carrotsfere.github.io/river-of-embers/)**: pick a colour, then click the sky or drag across it. `E` plays the full show. 选一个颜色，点击夜空，或按住拖动连续放；按 `E` 放终曲。

![Golden fireworks over a snowy river town](screenshot.jpg)

| File | |
| --- | --- |
| `atmosphere.js` | The engine. One plain script, no dependencies. 引擎，单文件。 |
| `preview.html` | The demo page. Keep it next to `atmosphere.js` and double-click it. 演示页，与引擎放在同一文件夹，双击打开。 |
| `index.html` | The same page with the engine inside. 内嵌引擎的演示页。 |
| `music.mp3` | The music of the demo page, composed and synthesised in code for it. The engine does not use it; without the file the page is silent. 演示页的背景音乐，用代码谱写并合成；引擎不依赖它，缺少时页面无声。 |
| `example-config.json` | Sample options, ready to pass to the engine. 示例配置，可直接传给引擎。 |

## Use 使用

```html
<section style="position: relative">
  <div id="sky" style="position: absolute; inset: 0"></div>
  <h1 style="position: relative">…</h1>
</section>

<script src="./atmosphere.js"></script>
<script>
  const fx = createAtmosphere(document.getElementById('sky'), { mode: 'overlay', preset: 'quiet', seed: 42 });
  fx.setPreset('panorama', 1200);
  fx.burst('double', { points: [[0.25, 0.28], [0.78, 0.19]], delayMs: 500 });
  fx.setTimeScale(0, 900);
  fx.setTimeScale(1, 650);
  fx.destroy();
</script>
```

You position the host (`relative`, `absolute` or `fixed`); the engine puts one `pointer-events: none` canvas inside it and touches nothing else.
宿主由你定位；引擎只在其中放一张不响应指针的画布，不改动宿主样式，也不监听键盘和鼠标。

## Methods 方法

All times are milliseconds. After `destroy()` every method is a safe no-op. 所有时间均为毫秒；销毁后再调用任何方法都不会报错。

| | |
| --- | --- |
| `play()` / `pause()` | Pause stops the loop; play continues from the same moment. 暂停后从原处继续。 |
| `setPreset(name, transitionMs = 1200)` | Change mood smoothly. 平滑切换氛围。 |
| `setOptions(patch)` | Change any option below. Passing `seed` restarts from the first second. 修改任意选项；传入 `seed` 会从头开始。 |
| `burst(kind, overrides)` | Launch `'single'`, `'double'` or `'finale'`. Returns its length in ms. 触发烟花，返回时长。 |
| `setTimeScale(value, transitionMs = 0)` | 0 holds the world still, 1 is normal, up to 4. 0 为凝停，1 为正常。 |
| `resize()` | Only needed if the host changes size in a way `ResizeObserver` cannot see. 通常无需调用。 |
| `destroy()` | Removes the canvas, frame loop, listeners and observers. Safe to repeat. 可重复调用。 |

## Presets 氛围

| | |
| --- | --- |
| `quiet` | Snow, distant windows, a star that glints now and then. No fireworks of its own; choosing it also ends a finale that is still running. 静夜，不自动放烟花；切到这里会结束正在进行的终曲。 |
| `window` | The same view through a window. Small, soft fireworks with 10–20 s between them. In `overlay` the bars only mask. 隔窗远望；overlay 中窗格只作遮挡。 |
| `panorama` | Wider sky, rounds of willow, rose and silver with 4–8 s of quiet after each round. 开阔夜空，每轮之间留白。 |
| `still` | Time eases to a stop: snow and trails hang, a few glints go on. Any other preset resumes in place. 时间缓缓停住，切走后从原处继续。 |
| `finale` | A stage that waits. It plays nothing until `burst()` is called, then returns to the previous preset by itself. 等待触发，演完自动回到先前氛围。 |

## Options 选项

| Field | Default | |
| --- | --- | --- |
| `mode` | `'background'` | `'background'` full scene, `'overlay'` effects only. 完整夜景或透明特效。 |
| `preset` | `'quiet'` | See above. 见上表。 |
| `seed` | `42` | Number or string. Same seed: same town, same fireworks. 相同种子得到相同的城与烟花。 |
| `autoplay` | `true` | `false` draws one frame and waits for `play()`. 为 `false` 时只画一帧。 |
| `density` | `1` | 0–2. Snow, stars, sparks, how often rounds come. 雪、星、火花与烟花频度。 |
| `brightness` | `1` | 0–2. Effects only. 只影响特效。 |
| `speed` | `1` | 0–3 |
| `wind` | `0.15` | −1 (leftwards) to 1 (rightwards). 负值向左，正值向右。 |
| `palette` | `'champagne'` | `'champagne'`, `'honey'`, `'rose'`, `'silver'`, or `{ main, accents: [] }` with tint names or `#rrggbb`. |
| `variation` | `1` | 0–1. How far each firework strays from its colour in hue, saturation and brightness. 0 keeps the colour exact. 每朵烟花在色相、饱和度与亮度上的小幅随机变化；0 为严格同色。 |
| `effects` | all `true` | `{ snow, stars, stardust, fireworks }`, or a list such as `['snow']`. 可只启用单个效果。 |
| `window` | see right | `{ enabled: 'auto', columns: 0, rows: 2, frame: 0.042, bar: 0.016, transom: 0.3, sill: 0.055 }`. `enabled` may be `true` or `false` for any preset; `columns: 0` follows the aspect ratio; sizes are shares of the short side; `transom` is the height share of the top row. 窗格设置。 |
| `regions` | empty | See below. 见下。 |
| `reducedMotion` | `'auto'` | Follows the system, or `true` / `false`. Snow and water hold still; fireworks fade in and out without moving. 减少动态。 |
| `maxDpr` | `2` | Never above 2. 上限为 2。 |
| `maxFps` | `60` | A target; faster screens skip frames to stay near it. 目标帧率。 |
| `maxParticles` | `96000` | New shells get fewer sparks once this is reached. 粒子预算。 |
| `quality` | `'auto'` | `'auto'` lowers resolution only if the machine keeps falling behind and it helps. Or `'high'`, `'low'`. |
| `onEvent` | `null` | `(type, detail) => {}`, see Events. Not part of the JSON. 回调，见下，不写入 JSON。 |

## Burst overrides 触发参数

| | |
| --- | --- |
| `point: [x, y]` / `points: [[x, y], …]` | Where it opens. Without it, `regions.targets` are used in turn, then a natural spot the regions allow. 绽放位置。 |
| `radius` / `radii: []` | Share of the stage's short side. Left out in the full scene, it follows the height above the skyline. 相对舞台短边；完整夜景中不填时，由离天际线的高度决定。 |
| `color` / `colors: []` | `champagne`, `honey`, `rose`, `silver`, `frost`, `coral`, `lilac`, `lagoon`, `wine` or `#rrggbb`. |
| `second` | A second colour: the heart of a `heart`, the ball inside a `saturn`, or the colour a `chrysanthemum` turns to. 第二种颜色：花心、星环中的球，或中途变成的颜色。 |
| `variety` / `varieties: []` | In the sky: `willow`, `brocade`, `chrysanthemum`, `palm`, `whisper`, `kamuro`, `heart`, `saturn`, `crossette`, `thousand`, `horsetail`. On the river, or along the lower edge of an overlay: `fountain`, `jet`, `fan`, `falls`. 前者开在空中，后四种立在河上（overlay 中沿下边缘）。 |
| `durationMs` | `finale` only: 12000–60000, 37000 by default. Longer shows get more movements. 终曲时长，越长乐章越多。 |
| `delayMs` | `single`, `finale`: wait before launch. `double`: gap between the two (use `startMs` to delay the pair). 单朵与终曲为起始延迟；两朵为间隔。 |
| `riseMs` | Length of the climb, 950 by default. 0 opens at once. 升空时长。 |
| `brightness`, `seed` | The same `seed` gives the same shape. 相同种子得到相同形状。 |

## Sky and land 天空与陆地

In the full scene fireworks open behind the hills, so their centres stay in the sky. A centre asked for on land or water is lifted above the skyline, high enough that most of the flower clears the ridge. If no radius is given, one that opens low is small, thin and dim, because it is far away. An overlay has no land and uses every point as given.
完整夜景中，烟花开在山后的天空里。落在陆地或水面上的中心会被抬到天际线以上，让花的大部分露出山脊；不指定半径时，位置越低就越小、越细、越暗，因为它离得更远。透明层没有陆地，坐标按原样使用。

## The finale 终曲

About 37 seconds: a call and its answer, three movements, a dark breath, a gathering run, then the golden falls open along the river under gilded crowns. The three movements are dealt from eight, so two shows in a row share none of them; positions, colours and order change as well. Give `seed` to repeat a show exactly.
约 37 秒：应答、三个乐章、一次静默、渐密，最后河上金瀑铺开，锦冠压顶。三个乐章从八个里抽取，相邻两场不会重样，位置、配色与顺序也会变；传入 `seed` 可以原样重演。

`setPreset('finale')` first tilts the view up and dims the town; afterwards the engine returns to the preset it came from. Calling `burst('finale')` alone plays the show in the current view.
先调用 `setPreset('finale')` 会抬高视角、压暗城市，演完自动回到原来的氛围；只调用 `burst('finale')` 则在当前视角里放完。

## Events 事件

| `type` | `detail` |
| --- | --- |
| `'bloom'` | `{ x, y, radius, variety }` when something opens. 一朵绽开。 |
| `'movement'` | `{ name, index, total, atMs }` as each part of a finale begins: `call`, `tide`, `crossing`, `garden`, `planets`, `arch`, `palms`, `curtain`, `solo`, `breath`, `gather`, `crown`. 终曲进入下一段。 |
| `'end'` | A triggered show is over. 触发的烟花结束。 |
| `'preset'` | `{ name }` when the finale hands back. 终曲交还氛围。 |
| `'skyline'` | `{ points: [[x, y], …] }`, where land begins, whenever the view or the town changes; `points` is `null` for an overlay. Useful for deciding which clicks are in the sky. 天际线，视角或城市变化时更新；可用来判断点击是否落在天空。 |

## Regions 区域

Coordinates run 0–1 across the stage, origin top left. `r` and `feather` are shares of its short side. Pass them as `regions` to `createAtmosphere` or `setOptions`.
坐标为相对舞台的 0–1 值，原点在左上；`r` 与 `feather` 相对短边。作为 `regions` 传给 `createAtmosphere` 或 `setOptions`。

```json
{
  "regions": {
    "targets": [{ "x": 0.7, "y": 0.27, "r": 0.24 }],
    "allow": [{ "type": "rect", "x": 0, "y": 0, "w": 1, "h": 0.86 }],
    "exclude": [{ "type": "polygon", "points": [[0.58, 0.86], [0.7, 0.6], [0.94, 0.86]] }],
    "feather": 0.03
  }
}
```

- `targets`: where fireworks open. A finale scatters its smaller flowers inside these circles. 烟花中心与半径；终曲的小花会散布在圆内。
- `allow`: effects appear only inside these shapes. Empty means everywhere. 允许范围，留空即全部。
- `exclude`: kept completely clean, whatever `allow` says. 禁绘区，优先级最高。
- The mask cuts the finished picture: sparks, trails, glow, snow and reflections. Feather always fades on the permitted side, so excluded pixels stay at exactly zero. 遮罩作用于最终画面，羽化只向允许一侧淡出。
- Shapes take 3 to 64 corners. `[x, y, w, h]` and `[[x, y], …]` also work as shorthand.

Changing `regions` replaces each list you pass and keeps the others. 传入的列表会整体替换，未传的保持不变。

## Demo page 演示页

| | |
| --- | --- |
| Click 点击 | One firework where you press 在按下处放一朵 |
| Drag 拖动 | A trail of them 沿途连续放 |
| `Space` | Pause or play 暂停或播放 |
| `1` to `5` | Scenes 切换场景 |
| `Q` `W` `E` | One, two, full show 一朵、两朵、终曲 |
| `R` | Play from the start 从头播放 |
| `H` | Hide or show the controls 收起或展开界面 |
| `F` | Full screen 全屏 |
| `M` | Music on or off; it starts with your first press 开关音乐，第一次点击时开始播放 |

## Notes 说明

- Needs WebGL2 for the full picture. Without it, or if a driver rejects a shader, the engine continues in Canvas 2D: same town, shells and masks, no glow and plainer water.
  没有 WebGL2 时自动改用 Canvas 2D，画面较简。
- The town is repainted when the host changes size: about a second of work, split into short slices while the old picture stays up.
  宿主尺寸变化后会分片重绘城市，期间保留旧画面。
- While time is held (`still`, or a time scale of 0) a new burst waits and opens when time resumes.
  时间凝停时触发的烟花会在恢复后绽放。
- Checked in Chromium 159 and WebKitGTK 2.52, both on a software renderer. Firefox and physical GPUs are still to be tried.
  已在 Chromium 159 与 WebKitGTK 2.52（软件渲染）中验证，Firefox 与实体显卡尚未测试。
- The same seed gives identical frames on one machine and browser. Another GPU can differ by tiny rounding.
  同一设备与浏览器上逐帧一致；不同 GPU 可能有极小差异。

## License 许可证

[MIT](LICENSE). Made by claire-carrotsfere together with Claude (Anthropic).
MIT 许可证。由 claire-carrotsfere 与 Claude 协作完成。
