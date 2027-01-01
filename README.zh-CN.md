# 余烬之河 River of Embers

[English](README.md) · **简体中文**

一个可离线使用的冬夜网页组件：可以是完整夜景，也可以只是叠加在任意内容上的透明特效。

**[在线观看](https://claire-carrotsfere.github.io/river-of-embers/?lang=zh)**：选一个颜色，点击夜空，或按住拖动连续放；按 `E` 放终曲。

![雪夜河畔小镇上空的金色烟花](screenshot.jpg)

| 文件 | |
| --- | --- |
| `atmosphere.js` | 引擎，单个普通脚本，无任何依赖。 |
| `preview.html` | 演示页。与 `atmosphere.js` 放在同一文件夹，双击打开。 |
| `index.html` | 同一个演示页，引擎已内嵌。 |
| `music.mp3` | 演示页的背景音乐，用代码谱写并合成。引擎不依赖它；缺少时页面无声。 |
| `example-config.json` | 示例配置，可直接传给引擎。 |

## 使用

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

宿主元素由你定位（`relative`、`absolute` 或 `fixed`）；引擎只在其中放一张 `pointer-events: none` 的画布，不改动宿主样式，也不监听键盘和鼠标。

## 方法

所有时间均为毫秒。调用 `destroy()` 之后，再调用任何方法都不会报错。

| | |
| --- | --- |
| `play()` / `pause()` | 暂停会停下循环，播放从原处继续。 |
| `setPreset(name, transitionMs = 1200)` | 平滑切换氛围。 |
| `setOptions(patch)` | 修改下列任意选项。传入 `seed` 会从头开始。 |
| `burst(kind, overrides)` | 触发烟花：`'single'`、`'double'` 或 `'finale'`。返回时长（毫秒）。 |
| `setTimeScale(value, transitionMs = 0)` | 0 为凝停，1 为正常，最高 4。 |
| `resize()` | 仅当宿主尺寸的变化无法被 `ResizeObserver` 察觉时才需要调用。 |
| `destroy()` | 移除画布、帧循环、监听器与观察器。可重复调用。 |

## 氛围

| | |
| --- | --- |
| `quiet` | 静夜：雪、远处的窗灯、偶尔闪烁的星。不自动放烟花；切到这里会结束正在进行的终曲。 |
| `window` | 隔窗远望同一片景色。烟花小而柔和，间隔 10–20 秒。`overlay` 模式下窗格只作遮挡。 |
| `panorama` | 开阔夜空，垂柳、暖粉与银白轮番绽放，每轮之后留 4–8 秒安静。 |
| `still` | 时间缓缓停住：雪与拖尾悬在空中，仍有几点微光。切到其他氛围后从原处继续。 |
| `finale` | 等待中的舞台。调用 `burst()` 之前什么都不放，演完自动回到先前的氛围。 |

## 选项

| 字段 | 默认值 | |
| --- | --- | --- |
| `mode` | `'background'` | `'background'` 为完整夜景，`'overlay'` 只有特效。 |
| `preset` | `'quiet'` | 见上表。 |
| `seed` | `42` | 数字或字符串。相同种子得到相同的城与烟花。 |
| `autoplay` | `true` | 为 `false` 时只画一帧，等待 `play()`。 |
| `density` | `1` | 0–2。雪、星、火花的数量与烟花的频度。 |
| `brightness` | `1` | 0–2。只影响特效。 |
| `speed` | `1` | 0–3 |
| `wind` | `0.15` | −1（向左）到 1（向右）。 |
| `palette` | `'champagne'` | `'champagne'`、`'honey'`、`'rose'`、`'silver'`，或 `{ main, accents: [] }`，其中可用颜色名或 `#rrggbb`。 |
| `variation` | `1` | 0–1。每朵烟花在色相、饱和度与亮度上偏离所选颜色的幅度；0 为严格同色。 |
| `effects` | 全部为 `true` | `{ snow, stars, stardust, fireworks }`，或列表如 `['snow']`，可只启用部分效果。 |
| `window` | 见右 | `{ enabled: 'auto', columns: 0, rows: 2, frame: 0.042, bar: 0.016, transom: 0.3, sill: 0.055 }`。`enabled` 可在任何氛围下设为 `true` 或 `false`；`columns: 0` 随宽高比决定列数；尺寸均为相对短边的比例；`transom` 为最上一行的高度占比。 |
| `regions` | 空 | 见下文“区域”。 |
| `reducedMotion` | `'auto'` | 跟随系统，或设为 `true` / `false`。开启后雪与水静止，烟花只淡入淡出，不移动。 |
| `maxDpr` | `2` | 不会超过 2。 |
| `maxFps` | `60` | 目标帧率；更快的屏幕会跳帧以接近它。 |
| `maxParticles` | `96000` | 粒子预算，达到后新烟花的火花会减少。 |
| `quality` | `'auto'` | `'auto'` 仅在设备持续跟不上、且降低分辨率确实有用时才降低。也可设为 `'high'` 或 `'low'`。 |
| `onEvent` | `null` | `(type, detail) => {}`，见下文“事件”。不写入 JSON。 |

## 触发参数

| | |
| --- | --- |
| `point: [x, y]` / `points: [[x, y], …]` | 绽放位置。不填时依次使用 `regions.targets`，再不然就在区域允许的范围内自然选点。 |
| `radius` / `radii: []` | 相对舞台短边的比例。完整夜景中不填时，由离天际线的高度决定。 |
| `color` / `colors: []` | `champagne`、`honey`、`rose`、`silver`、`frost`、`coral`、`lilac`、`lagoon`、`wine` 或 `#rrggbb`。 |
| `second` | 第二种颜色：`heart` 的花心、`saturn` 星环中的球，或 `chrysanthemum` 中途变成的颜色。 |
| `variety` / `varieties: []` | 开在空中：`willow`、`brocade`、`chrysanthemum`、`palm`、`whisper`、`kamuro`、`heart`、`saturn`、`crossette`、`thousand`、`horsetail`。立在河上（`overlay` 中沿下边缘）：`fountain`、`jet`、`fan`、`falls`。 |
| `durationMs` | 仅用于 `finale`：12000–60000，默认 37000。越长乐章越多。 |
| `delayMs` | `single`、`finale`：起始延迟。`double`：两朵之间的间隔（整体延迟请用 `startMs`）。 |
| `riseMs` | 升空时长，默认 950。0 为立即绽放。 |
| `brightness`、`seed` | 亮度与种子。相同的 `seed` 得到相同形状。 |

## 天空与陆地

完整夜景中，烟花开在山后，中心始终在天空里。落在陆地或水面上的中心会被抬到天际线以上，让花的大部分露出山脊。不指定半径时，位置越低就越小、越细、越暗，因为它离得更远。透明层没有陆地，坐标按原样使用。

## 终曲

约 37 秒：应答、三个乐章、一次静默、渐密，最后河上金瀑铺开，锦冠压顶。三个乐章从八个里抽取，相邻两场不会重样，位置、配色与顺序也会变；传入 `seed` 可以原样重演。

先调用 `setPreset('finale')` 会抬高视角、压暗城市，演完自动回到原来的氛围；只调用 `burst('finale')` 则在当前视角里放完。

## 事件

| `type` | `detail` |
| --- | --- |
| `'bloom'` | `{ x, y, radius, variety }`，有烟花绽开时触发。 |
| `'movement'` | `{ name, index, total, atMs }`，终曲每进入一段时触发：`call`、`tide`、`crossing`、`garden`、`planets`、`arch`、`palms`、`curtain`、`solo`、`breath`、`gather`、`crown`。 |
| `'end'` | 触发的烟花结束。 |
| `'preset'` | `{ name }`，终曲交还氛围时触发。 |
| `'skyline'` | `{ points: [[x, y], …] }`，陆地开始的位置，视角或城市变化时更新；透明层的 `points` 为 `null`。可用来判断点击是否落在天空。 |

## 区域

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

- `targets`：烟花绽放的位置；终曲的小花会散布在这些圆内。
- `allow`：特效只出现在这些形状内，留空即全部允许。
- `exclude`：始终保持干净，优先于 `allow`。
- 遮罩作用于最终画面：火花、拖尾、辉光、雪与倒影。羽化只向允许的一侧淡出，禁绘区内的像素严格为零。
- 多边形支持 3 到 64 个顶点，也可以简写为 `[x, y, w, h]` 或 `[[x, y], …]`。

修改 `regions` 时，传入的列表会整体替换，未传的保持不变。

## 演示页

| | |
| --- | --- |
| 点击 | 在按下处放一朵 |
| 拖动 | 沿途连续放 |
| `空格` | 暂停或播放 |
| `1` 到 `5` | 切换场景 |
| `Q` `W` `E` | 一朵、两朵、终曲 |
| `R` | 从头播放 |
| `H` | 收起或展开界面 |
| `F` | 全屏 |
| `M` | 开关音乐，第一次点击时开始播放 |
| `EN` / `中` | 切换语言，在底栏最右侧。首次打开跟随浏览器，之后记住你的选择；在网址后加 `?lang=zh` 或 `?lang=en` 可指定链接的语言。 |

## 说明

- 完整画面需要 WebGL2。没有它，或显卡驱动拒绝着色器时，引擎会改用 Canvas 2D：城市、烟花与遮罩不变，没有辉光，水面较简单。
- 宿主尺寸变化后会重绘城市，约需一秒，分成小片进行，期间保留旧画面。
- 时间凝停时（`still`，或时间倍率为 0）触发的烟花，会在时间恢复后绽放。
- 已在 Chromium 159 与 WebKitGTK 2.52（均为软件渲染）中验证，Firefox 与实体显卡尚未测试。
- 同一设备与浏览器上，相同种子逐帧一致；不同 GPU 可能有极小的舍入差异。

## 许可证

[MIT](LICENSE)。由 claire-carrotsfere 与 Claude（Anthropic）协作完成。
