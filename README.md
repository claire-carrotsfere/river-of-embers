# River of Embers

**English** · [简体中文](README.zh-CN.md)

A quiet winter night for the web: a full scene, or just its light on a transparent layer.

**[Watch it live](https://claire-carrotsfere.github.io/river-of-embers/?lang=en)**: pick a colour, then click the sky or drag across it. `E` plays the full show.

![Golden fireworks over a snowy river town](screenshot.jpg)

| File | |
| --- | --- |
| `atmosphere.js` | The engine. One plain script, no dependencies. |
| `preview.html` | The demo page. Keep it next to `atmosphere.js` and double-click it. |
| `index.html` | The same page with the engine inside. |
| `music.mp3` | The music of the demo page, composed and synthesised in code for it. The engine does not use it; without the file the page is silent. |
| `example-config.json` | Sample options, ready to pass to the engine. |

## Use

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

## Methods

All times are milliseconds. After `destroy()` every method is a safe no-op.

| | |
| --- | --- |
| `play()` / `pause()` | Pause stops the loop; play continues from the same moment. |
| `setPreset(name, transitionMs = 1200)` | Change mood smoothly. |
| `setOptions(patch)` | Change any option below. Passing `seed` restarts from the first second. |
| `burst(kind, overrides)` | Launch `'single'`, `'double'` or `'finale'`. Returns its length in ms. |
| `setTimeScale(value, transitionMs = 0)` | 0 holds the world still, 1 is normal, up to 4. |
| `resize()` | Only needed if the host changes size in a way `ResizeObserver` cannot see. |
| `destroy()` | Removes the canvas, frame loop, listeners and observers. Safe to repeat. |

## Presets

| | |
| --- | --- |
| `quiet` | Snow, distant windows, a star that glints now and then. No fireworks of its own; choosing it also ends a finale that is still running. |
| `window` | The same view through a window. Small, soft fireworks with 10–20 s between them. In `overlay` the bars only mask. |
| `panorama` | Wider sky, rounds of willow, rose and silver with 4–8 s of quiet after each round. |
| `still` | Time eases to a stop: snow and trails hang, a few glints go on. Any other preset resumes in place. |
| `finale` | A stage that waits. It plays nothing until `burst()` is called, then returns to the previous preset by itself. |

## Options

| Field | Default | |
| --- | --- | --- |
| `mode` | `'background'` | `'background'` full scene, `'overlay'` effects only. |
| `preset` | `'quiet'` | See above. |
| `seed` | `42` | Number or string. Same seed: same town, same fireworks. |
| `autoplay` | `true` | `false` draws one frame and waits for `play()`. |
| `density` | `1` | 0–2. Snow, stars, sparks, how often rounds come. |
| `brightness` | `1` | 0–2. Effects only. |
| `speed` | `1` | 0–3 |
| `wind` | `0.15` | −1 (leftwards) to 1 (rightwards). |
| `palette` | `'champagne'` | `'champagne'`, `'honey'`, `'rose'`, `'silver'`, or `{ main, accents: [] }` with tint names or `#rrggbb`. |
| `variation` | `1` | 0–1. How far each firework strays from its colour in hue, saturation and brightness. 0 keeps the colour exact. |
| `effects` | all `true` | `{ snow, stars, stardust, fireworks }`, or a list such as `['snow']`. |
| `window` | see right | `{ enabled: 'auto', columns: 0, rows: 2, frame: 0.042, bar: 0.016, transom: 0.3, sill: 0.055 }`. `enabled` may be `true` or `false` for any preset; `columns: 0` follows the aspect ratio; sizes are shares of the short side; `transom` is the height share of the top row. |
| `regions` | empty | See below. |
| `reducedMotion` | `'auto'` | Follows the system, or `true` / `false`. Snow and water hold still; fireworks fade in and out without moving. |
| `maxDpr` | `2` | Never above 2. |
| `maxFps` | `60` | A target; faster screens skip frames to stay near it. |
| `maxParticles` | `96000` | New shells get fewer sparks once this is reached. |
| `quality` | `'auto'` | `'auto'` lowers resolution only if the machine keeps falling behind and it helps. Or `'high'`, `'low'`. |
| `onEvent` | `null` | `(type, detail) => {}`, see Events. Not part of the JSON. |

## Burst overrides

| | |
| --- | --- |
| `point: [x, y]` / `points: [[x, y], …]` | Where it opens. Without it, `regions.targets` are used in turn, then a natural spot the regions allow. |
| `radius` / `radii: []` | Share of the stage's short side. Left out in the full scene, it follows the height above the skyline. |
| `color` / `colors: []` | `champagne`, `honey`, `rose`, `silver`, `frost`, `coral`, `lilac`, `lagoon`, `wine` or `#rrggbb`. |
| `second` | A second colour: the heart of a `heart`, the ball inside a `saturn`, or the colour a `chrysanthemum` turns to. |
| `variety` / `varieties: []` | In the sky: `willow`, `brocade`, `chrysanthemum`, `palm`, `whisper`, `kamuro`, `heart`, `saturn`, `crossette`, `thousand`, `horsetail`. On the river, or along the lower edge of an overlay: `fountain`, `jet`, `fan`, `falls`. |
| `durationMs` | `finale` only: 12000–60000, 37000 by default. Longer shows get more movements. |
| `delayMs` | `single`, `finale`: wait before launch. `double`: gap between the two (use `startMs` to delay the pair). |
| `riseMs` | Length of the climb, 950 by default. 0 opens at once. |
| `brightness`, `seed` | The same `seed` gives the same shape. |

## Sky and land

In the full scene fireworks open behind the hills, so their centres stay in the sky. A centre asked for on land or water is lifted above the skyline, high enough that most of the flower clears the ridge. If no radius is given, one that opens low is small, thin and dim, because it is far away. An overlay has no land and uses every point as given.

## The finale

About 37 seconds: a call and its answer, three movements, a dark breath, a gathering run, then the golden falls open along the river under gilded crowns. The three movements are dealt from eight, so two shows in a row share none of them; positions, colours and order change as well. Give `seed` to repeat a show exactly.

`setPreset('finale')` first tilts the view up and dims the town; afterwards the engine returns to the preset it came from. Calling `burst('finale')` alone plays the show in the current view.

## Events

| `type` | `detail` |
| --- | --- |
| `'bloom'` | `{ x, y, radius, variety }` when something opens. |
| `'movement'` | `{ name, index, total, atMs }` as each part of a finale begins: `call`, `tide`, `crossing`, `garden`, `planets`, `arch`, `palms`, `curtain`, `solo`, `breath`, `gather`, `crown`. |
| `'end'` | A triggered show is over. |
| `'preset'` | `{ name }` when the finale hands back. |
| `'skyline'` | `{ points: [[x, y], …] }`, where land begins, whenever the view or the town changes; `points` is `null` for an overlay. Useful for deciding which clicks are in the sky. |

## Regions

Coordinates run 0–1 across the stage, origin top left. `r` and `feather` are shares of its short side. Pass them as `regions` to `createAtmosphere` or `setOptions`.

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

- `targets`: where fireworks open. A finale scatters its smaller flowers inside these circles.
- `allow`: effects appear only inside these shapes. Empty means everywhere.
- `exclude`: kept completely clean, whatever `allow` says.
- The mask cuts the finished picture: sparks, trails, glow, snow and reflections. Feather always fades on the permitted side, so excluded pixels stay at exactly zero.
- Shapes take 3 to 64 corners. `[x, y, w, h]` and `[[x, y], …]` also work as shorthand.

Changing `regions` replaces each list you pass and keeps the others.

## Demo page

| | |
| --- | --- |
| Click | One firework where you press |
| Drag | A trail of them |
| `Space` | Pause or play |
| `1` to `5` | Scenes |
| `Q` `W` `E` | One, two, full show |
| `R` | Play from the start |
| `H` | Hide or show the controls |
| `F` | Full screen |
| `M` | Music on or off; it starts with your first press |
| `EN` / `中` | Language, at the right end of the bar. The page follows the browser at first and remembers your choice; `?lang=en` or `?lang=zh` in the address decides it for a link. |

## Notes

- Needs WebGL2 for the full picture. Without it, or if a driver rejects a shader, the engine continues in Canvas 2D: same town, shells and masks, no glow and plainer water.
- The town is repainted when the host changes size: about a second of work, split into short slices while the old picture stays up.
- While time is held (`still`, or a time scale of 0) a new burst waits and opens when time resumes.
- Checked in Chromium 159 and WebKitGTK 2.52, both on a software renderer. Firefox and physical GPUs are still to be tried.
- The same seed gives identical frames on one machine and browser. Another GPU can differ by tiny rounding.

## License

[MIT](LICENSE). Made by claire-carrotsfere together with Claude (Anthropic).
