/*!
 * atmosphere.js — a quiet winter night, and the light that visits it.
 *
 *   const fx = window.createAtmosphere(host, { mode: 'overlay', preset: 'quiet', seed: 42 });
 *
 * One file, no dependencies, no network, no audio, no global CSS. Everything on screen is generated.
 *
 * How it works
 *   Scenery    A river town is laid out in metres, projected through a camera and painted once (per size)
 *              into canvases, far to near. The GPU then only composites it: light, water, mist, snow.
 *   Fireworks  Every spark follows a closed-form path (drag + gravity + wind), so a frame is a pure
 *              function of (seed, time). Nothing is accumulated between frames: trails cannot smear or
 *              wash out, freezing time freezes the sky exactly, and resuming continues from there.
 *   Clocks     `world` moves things and can be slowed to zero; `shimmer` only drives small glints and
 *              keeps a slow pulse while the world is held.
 */
(function (global) {
  'use strict';

  /* ==================================================================== *
   *  Small maths, seeded randomness, noise
   * ==================================================================== */

  const TAU = Math.PI * 2;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const smooth = (a, b, v) => {
    const t = clamp01((v - a) / (b - a));
    return t * t * (3 - 2 * t);
  };
  const easeInOut = (t) => t * t * t * (t * (t * 6 - 15) + 10);
  const mix3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
  const mul3 = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
  const css = (c, a) =>
    a === undefined
      ? 'rgb(' + ((c[0] + 0.5) | 0) + ',' + ((c[1] + 0.5) | 0) + ',' + ((c[2] + 0.5) | 0) + ')'
      : 'rgba(' + ((c[0] + 0.5) | 0) + ',' + ((c[1] + 0.5) | 0) + ',' + ((c[2] + 0.5) | 0) + ',' + a.toFixed(3) + ')';

  /** FNV-1a over any mix of numbers and strings → uint32. */
  function hashSeed() {
    let h = 2166136261;
    const s = Array.prototype.join.call(arguments, '|');
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    h ^= h >>> 15;
    h = Math.imul(h, 2246822507);
    h ^= h >>> 13;
    return h >>> 0;
  }

  /** mulberry32 with a few conveniences. */
  function Rng(seed) {
    let a = seed >>> 0;
    const f = () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    f.range = (lo, hi) => lo + (hi - lo) * f();
    f.pick = (arr) => arr[(f() * arr.length) | 0];
    f.gauss = () => (f() + f() + f() + f() - 2) * 0.866; // ≈ unit-ish bell, bounded
    return f;
  }

  /** Seeded gradient noise in 2-D. */
  function Noise(seed) {
    const r = Rng(seed),
      p = new Uint8Array(512);
    for (let i = 0; i < 256; i++) p[i] = i;
    for (let i = 255; i > 0; i--) {
      const j = (r() * (i + 1)) | 0,
        t = p[i];
      p[i] = p[j];
      p[j] = t;
    }
    for (let i = 0; i < 256; i++) p[i + 256] = p[i];
    const g = (h, x, y) => {
      switch (h & 7) {
        case 0:
          return x + y;
        case 1:
          return x - y;
        case 2:
          return y - x;
        case 3:
          return -x - y;
        case 4:
          return 1.414 * x;
        case 5:
          return -1.414 * x;
        case 6:
          return 1.414 * y;
        default:
          return -1.414 * y;
      }
    };
    const n2 = (x, y) => {
      const xi = Math.floor(x),
        yi = Math.floor(y),
        X = xi & 255,
        Y = yi & 255;
      x -= xi;
      y -= yi;
      const u = x * x * x * (x * (x * 6 - 15) + 10),
        v = y * y * y * (y * (y * 6 - 15) + 10);
      const A = p[X] + Y,
        B = p[X + 1] + Y;
      return lerp(lerp(g(p[A], x, y), g(p[B], x - 1, y), u), lerp(g(p[A + 1], x, y - 1), g(p[B + 1], x - 1, y - 1), u), v);
    };
    const fbm = (x, y, o) => {
      let s = 0,
        a = 0.5;
      while (o--) {
        s += a * n2(x, y);
        x = x * 2.03 + 7.1;
        y = y * 2.03 - 3.7;
        a *= 0.5;
      }
      return s;
    };
    const ridge = (x, y, o, gain) => {
      // sharp crests, calm valleys; ≈ 0…1
      let s = 0,
        a = 0.62,
        w = 1;
      while (o--) {
        let v = 1 - Math.abs(n2(x, y));
        v *= v;
        s += v * a * w;
        w = clamp01(v * 1.5);
        x = x * 2.07 + 3.3;
        y = y * 2.07 + 9.2;
        a *= gain;
      }
      return s;
    };
    return { n2, fbm, ridge };
  }

  /** Smooth curve through sorted [t, v] knots (Catmull-Rom with non-uniform tangents). */
  function curve(knots) {
    const n = knots.length,
      m = knots.map((k, i) => {
        const a = knots[Math.max(0, i - 1)],
          b = knots[Math.min(n - 1, i + 1)];
        return (b[1] - a[1]) / (b[0] - a[0]);
      });
    return (t) => {
      if (t <= knots[0][0]) return knots[0][1] + m[0] * (t - knots[0][0]);
      if (t >= knots[n - 1][0]) return knots[n - 1][1] + m[n - 1] * (t - knots[n - 1][0]);
      let i = 0;
      while (t > knots[i + 1][0]) i++;
      const a = knots[i],
        b = knots[i + 1],
        d = b[0] - a[0],
        u = (t - a[0]) / d,
        u2 = u * u,
        u3 = u2 * u;
      return (2 * u3 - 3 * u2 + 1) * a[1] + (u3 - 2 * u2 + u) * d * m[i] + (3 * u2 - 2 * u3) * b[1] + (u3 - u2) * d * m[i + 1];
    };
  }

  /* ==================================================================== *
   *  Scenery — laid out in metres, painted once per size
   *
   *  Screen units: S = stage scale in px; (0,0) = horizon centre, +y down.
   *  World: x right, y up, z away from the eye, river surface at y = 0.
   * ==================================================================== */

  const CAM = 34; // eye height above the river (m)
  const FOCAL = 1.15; // focal length in stage units
  const QUAY = 2.6; // height of the embankment wall (m)
  const PAD = 0.03; // extra painted margin for drift (stage units)
  const SKYLINE = 0.27; // how far above the horizon the back plate reaches

  /** Stage geometry for a host of w × h css pixels. */
  function frameOf(w, h) {
    const S = Math.min(h, w / 0.94),
      tall = clamp01((1 - w / h) / 0.5);
    const hz = lerp(0.6, 0.675, tall);
    return { w, h, S, hz, tall, halfW: w / 2 / S, below: (h * (1 - hz)) / S };
  }

  /* ---- palette of the place (sRGB, 0–255) ---- */

  const HAZE = [62, 61, 98],
    HAZE_WARM = [104, 84, 100];
  const SNOW = [134, 150, 200],
    EARTH = [52, 55, 86];
  const WALLS = [
    [84, 74, 96],
    [70, 78, 108],
    [98, 84, 92],
    [62, 64, 94],
    [92, 70, 82],
    [78, 84, 100]
  ];
  const ROOFS = [
    [60, 56, 80],
    [52, 58, 86],
    [70, 54, 66],
    [48, 50, 74]
  ];
  const LAMPLIGHT = [
    [255, 150, 66], // candle
    [255, 178, 92], // old tungsten
    [255, 204, 138], // warm white
    [255, 230, 196], // neutral
    [178, 205, 255] // one cool room in thirty
  ];
  const pickLamp = (r) => (r < 0.27 ? 0 : r < 0.7 ? 1 : r < 0.91 ? 2 : r < 0.97 ? 3 : 4);

  const MOON = [-0.5, 0.7, -0.51];
  const lum = (x, y, z) =>
    0.3 + 0.2 * Math.max(0, y) + 0.08 * Math.max(0, -z) + 0.48 * Math.max(0, x * MOON[0] + y * MOON[1] + z * MOON[2]);

  /** Aerial perspective: colour drifts to grey-violet, a little warmer right at the horizon. */
  function air(rgb, z, Y) {
    const f = 0.94 * (1 - Math.exp(-Math.max(0, z - 80) / 620));
    return mix3(rgb, mix3(HAZE, HAZE_WARM, 0.75 * Math.exp(-Math.abs(Y) * 16)), f);
  }
  const depthByte = (z) => clamp((1 - Math.exp(-Math.max(0, z - 80) / 620)) * 255, 0, 255) | 0;

  /* ---- the lie of the land ---- */

  function World(seed) {
    const n = Noise(hashSeed(seed, 'land'));
    //           z     left   right      (metres; the river enters far right, bends, and leaves towards us)
    const bank = [
      [34, -7, 18],
      [60, -10, 21],
      [92, -17, 26],
      [130, -29, 31],
      [172, -52, 37],
      [218, -80, 52],
      [266, -94, 88],
      [320, -84, 142],
      [380, -40, 200],
      [440, 32, 250],
      [520, 124, 316],
      [680, 226, 426],
      [980, 312, 566],
      [1600, 372, 700],
      [2800, 410, 900]
    ];
    const cl = curve(bank.map((b) => [Math.log(b[0]), b[1]])),
      cr = curve(bank.map((b) => [Math.log(b[0]), b[2]]));
    const wob = (z, s) => n.n2(Math.log(z) * 4.3 + s, s) * z * 0.018;
    const left = (z) => cl(Math.log(z)) + wob(z, 1.3);
    const right = (z) => cr(Math.log(z)) + wob(z, 7.9);
    /** Ground height and distance from the water's edge. */
    const ground = (x, z) => {
      const l = left(z),
        r = right(z);
      const d = x < l ? l - x : x > r ? x - r : -1;
      if (d < 0) return 0;
      const west = x < l,
        far = smooth(420, 1200, z);
      const cap = west ? lerp(48, 30, far) : lerp(26, 24, far),
        slope = west ? lerp(0.4, 0.07, far) : lerp(0.17, 0.05, far);
      const up = Math.max(0, d - 15);
      return (
        QUAY +
        0.02 * Math.min(d, 15) +
        cap * (1 - Math.exp((-slope * up) / cap)) +
        n.fbm(x * 0.013 + 3, z * 0.009, 3) * 9 * Math.min(1, up / 60)
      );
    };
    const shore = (x, z) => {
      const l = left(z),
        r = right(z);
      return x < l ? l - x : x > r ? x - r : -1;
    };
    return { n, left, right, ground, shore };
  }

  const REACH = [34, 2800, 256]; // the stretch of river the current is worked out for: nearest z, farthest z, samples
  /**
   * The current, for the water shader: one column per step of log z.
   * Row 0: left bank, right bank, and how each of them slants (dx/dz). Row 1: speed in m/s, seconds of drift down to the viewer.
   */
  function courseOf(seed) {
    const W = World(seed),
      [z0, z1, n] = REACH,
      out = new Float32Array(n * 8);
    let drift = 0,
      before = null;
    for (let i = 0; i < n; i++) {
      const z = z0 * Math.pow(z1 / z0, i / (n - 1)),
        e = z * 0.02,
        l = W.left(z),
        r = W.right(z),
        dl = (W.left(z + e) - W.left(z - e)) / (2 * e),
        dr = (W.right(z + e) - W.right(z - e)) / (2 * e),
        speed = 7.8 * clamp(Math.sqrt(150 / (r - l)), 0.8, 1.6), // narrow water runs faster
        slow = Math.hypot(1, (dl + dr) / 2) / speed;
      if (before) drift += ((slow + before[1]) / 2) * (z - before[0]);
      before = [z, slow];
      out.set([l, r, dl, dr], i * 4);
      out.set([speed, drift, 0, 0], (n + i) * 4);
    }
    return out;
  }

  /* ---- canvases ---- */

  /** Aligned canvases sharing one stage-unit transform: ambient colour, warm light, and (optionally) data. */
  class Plate {
    constructor(hx, top, bottom, k, opts) {
      this.hx = hx;
      this.top = top;
      this.bottom = bottom;
      this.k = k;
      this.flip = !!opts.flip;
      this.shade = opts.shade || 1;
      this.w = Math.max(2, Math.ceil(2 * hx * k));
      this.h = Math.max(2, Math.ceil((bottom - top) * k));
      this.color = this._layer(false);
      this.light = this._layer(true);
      this.data = opts.data ? this._layer(true) : null;
      this.ridge = opts.ridge ? new Float32Array(240) : null; // how far solid things reach above the horizon, column by column
      this.smoke = [];
      this.eye = this.flip ? -CAM : CAM;
    }
    _layer(opaque) {
      const c = document.createElement('canvas');
      c.width = this.w;
      c.height = this.h;
      const g = c.getContext('2d');
      if (opaque) {
        g.fillStyle = '#000';
        g.fillRect(0, 0, this.w, this.h);
      }
      g.setTransform(this.k, 0, 0, this.k, this.hx * this.k, -this.top * this.k);
      g.lineJoin = 'round';
      g.lineCap = 'round';
      return g;
    }
    Y(y, z) {
      return (FOCAL * (this.flip ? CAM + y : CAM - y)) / z;
    }
    path(p) {
      const q = new Path2D();
      q.moveTo(p[0][0], p[0][1]);
      for (let i = 1; i < p.length; i++) q.lineTo(p[i][0], p[i][1]);
      q.closePath();
      return q;
    }
    /** A solid surface: paints colour, blocks light behind it, records how much sky-light it catches. */
    face(p, style, catches, z, seal) {
      const q = p instanceof Path2D ? p : this.path(p),
        c = this.color,
        l = this.light,
        d = this.data;
      if (this.ridge && q !== p) this.mark(p);
      c.fillStyle = style;
      c.fill(q);
      l.fillStyle = '#000';
      l.fill(q);
      if (seal !== false) {
        // hairline in the same paint closes anti-aliasing seams between faces
        c.strokeStyle = style;
        c.lineWidth = 0.7 / this.k;
        c.stroke(q);
        l.strokeStyle = '#000';
        l.lineWidth = 0.7 / this.k;
        l.stroke(q);
      }
      if (d) {
        d.fillStyle = 'rgb(0,' + ((clamp01(catches) * 255) | 0) + ',' + depthByte(z) + ')';
        d.fill(q);
      }
      return q;
    }
    mark(p) {
      const r = this.ridge,
        n = r.length;
      for (let i = 0; i < p.length; i++) {
        const a = p[i],
          b = p[(i + 1) % p.length];
        if (a[1] >= 0 && b[1] >= 0) continue;
        const u = ((a[0] / this.hx + 1) / 2) * n,
          v = ((b[0] / this.hx + 1) / 2) * n,
          lo = Math.floor(Math.min(u, v)),
          hi = Math.floor(Math.max(u, v));
        for (let c = Math.max(0, lo); c <= Math.min(n - 1, hi); c++) {
          const t = Math.abs(v - u) < 1e-6 ? 0 : clamp01((c + 0.5 - u) / (v - u));
          r[c] = Math.min(r[c], lerp(a[1], b[1], t));
        }
      }
    }
    /** Additive soft light. */
    glow(x, y, rx, ry, rgb, a) {
      const l = this.light;
      l.globalCompositeOperation = 'lighter';
      l.globalAlpha = clamp01(a);
      l.drawImage(softDot(rgb), x - rx, y - ry, rx * 2, ry * 2);
      l.globalAlpha = 1;
      l.globalCompositeOperation = 'source-over';
    }
    release() {
      [this.color, this.light, this.data].forEach((g) => {
        if (g) {
          g.canvas.width = g.canvas.height = 0;
        }
      });
    }
  }

  const dots = new Map();
  function softDot(rgb) {
    const key = rgb.join();
    let c = dots.get(key);
    if (!c) {
      c = document.createElement('canvas');
      c.width = c.height = 64;
      const g = c.getContext('2d'),
        r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
      for (let i = 0; i <= 10; i++) {
        const t = i / 10;
        r.addColorStop(t, css(rgb, Math.pow(1 - t, 2.2) * (1 - t * 0.2)));
      }
      g.fillStyle = r;
      g.fillRect(0, 0, 64, 64);
      dots.set(key, c);
    }
    return c;
  }

  /* ---- houses ---- */

  function drawHouse(pl, h) {
    const u = FOCAL / h.z,
      m = pl.k * u; // stage units and pixels per metre
    const cs = Math.cos(h.yaw),
      sn = Math.sin(h.yaw);
    const T = (a, b, y) => {
      // a: along the ridge, b: across, y: up
      const wx = h.x + a * cs - b * sn,
        wz = Math.max(4, h.z + a * sn + b * cs);
      return [(FOCAL * wx) / wz, pl.Y(h.y + y, wz)];
    };
    const L = h.l / 2,
      B = h.w / 2,
      H = h.hw,
      tp = Math.tan(h.pitch),
      rise = B * tp;
    const ov = 0.5,
      og = 0.4,
      R = Rng(h.seed);
    const Yc = pl.Y(h.y + H, h.z);
    const tone = (c, k) => css(mul3(air(mul3(c, k), h.z, Yc), pl.shade));
    const sees = (nx, nz, px, pz) => -(px * nx + pz * nz) > 0;

    /* walls */
    const wallSides = [
      { nx: -sn, nz: cs, b: B, eave: true },
      { nx: sn, nz: -cs, b: -B, eave: true },
      { nx: cs, nz: sn, a: L },
      { nx: -cs, nz: -sn, a: -L }
    ];
    for (let i = 0; i < 4; i++) {
      const s = wallSides[i];
      const px = h.x + (s.eave ? -s.b * sn : s.a * cs),
        pz = h.z + (s.eave ? s.b * cs : s.a * sn);
      if (!sees(s.nx, s.nz, px, pz)) continue;
      const k = lum(s.nx, 0, s.nz) * 0.86;
      const p = s.eave
        ? [T(-L, s.b, -h.found), T(L, s.b, -h.found), T(L, s.b, H), T(-L, s.b, H)]
        : [T(s.a, -B, -h.found), T(s.a, B, -h.found), T(s.a, B, H), T(s.a, 0, H + rise), T(s.a, -B, H)];
      let paint = tone(h.wall, k);
      if (m > 2.2) {
        const g = pl.color.createLinearGradient(0, pl.Y(h.y + H + (s.eave ? 0 : rise * 0.6), pz), 0, pl.Y(h.y, pz));
        g.addColorStop(0, tone(h.wall, k * 0.66));
        g.addColorStop(0.35, tone(h.wall, k * 0.98));
        g.addColorStop(1, tone(h.wall, k * 1.16));
        paint = g;
      }
      pl.face(p, paint, 0.05, pz);
      const at = s.eave ? (d, y) => T(d - L, s.b, y) : (d, y) => T(s.a, d - B, y);
      if (m > 13) wallTexture(pl, h, at, s.eave ? h.l : h.w, H, k, tone, Rng(hashSeed(h.seed, 'tx', i)), u);
      drawWindows(pl, h, at, s.eave ? h.l : h.w, H, s.eave ? 0 : rise, Rng(hashSeed(h.seed, 'w', i)), m, u, pz, k, tone);
    }

    /* roof */
    const slope = (sb) => {
      const e = sb * (B + ov),
        ey = H - ov * tp,
        nl = 1 / Math.hypot(1, tp);
      const n = [-sn * sb * tp * nl, nl, cs * sb * tp * nl];
      return {
        sb,
        n,
        r0: T(-L - og, 0, H + rise),
        r1: T(L + og, 0, H + rise),
        e0: T(-L - og, e, ey),
        e1: T(L + og, e, ey),
        facing: (0 - h.x) * n[0] + (pl.eye - h.y - H - rise) * n[1] + (0 - h.z) * n[2]
      };
    };
    const both = [slope(1), slope(-1)],
      slopes = both.filter((s) => s.facing > 0).sort((p, q) => p.facing - q.facing);
    /* a board and a line of snow along each gable edge; edges behind a visible slope are painted before it */
    const verge = (s, a) => {
      const p = a > 0 ? s.r1 : s.r0,
        e = a > 0 ? s.e1 : s.e0,
        g = pl.color,
        w = clamp(0.18 * u, 0.6 / pl.k, 1);
      g.lineWidth = w * 1.8;
      g.strokeStyle = tone(h.roof, 0.42);
      g.beginPath();
      g.moveTo(e[0], e[1]);
      g.lineTo(p[0], p[1]);
      g.stroke();
      pl.light.lineWidth = w * 1.8;
      pl.light.strokeStyle = '#000';
      pl.light.beginPath();
      pl.light.moveTo(e[0], e[1]);
      pl.light.lineTo(p[0], p[1]);
      pl.light.stroke();
      if (h.snow > 0.24) {
        g.lineWidth = w;
        g.strokeStyle = tone(SNOW, 0.4 + 0.32 * h.snow);
        g.beginPath();
        g.moveTo(e[0], e[1] - w * 0.8);
        g.lineTo(p[0], p[1] - w * 0.9);
        g.stroke();
      }
    };
    const ends =
      m > 1.5
        ? [L + og, -L - og].filter(
            (a) =>
              sees(a > 0 ? cs : -cs, a > 0 ? sn : -sn, h.x + a * cs, h.z + a * sn) &&
              Math.abs(T(a, B, H)[0] - T(a, -B, H)[0]) > B * 0.5 * u
          )
        : [];
    for (const a of ends) for (const s of both) if (s.facing <= 0) verge(s, a);
    slopes.forEach((s, i) => {
      drawRoof(pl, h, s, m, u, R, tone);
      for (const a of ends) verge(s, a);
      if (h.dormers && m > 3.2 && i === slopes.length - 1)
        for (let d = 0; d < h.dormers; d++)
          drawDormer(
            pl,
            h,
            T,
            s.sb,
            ((d + 0.5) / h.dormers - 0.5) * h.l * 0.8,
            B,
            H,
            rise,
            u,
            m,
            tone,
            Rng(hashSeed(h.seed, 'd', d))
          );
    });
    drawChimney(pl, h, T, m, u, B, H, rise, tone, sees, cs, sn);
  }

  /** One roof plane: tiles, then a broken blanket of snow with a little thickness. */
  function drawRoof(pl, h, s, m, u, R, tone) {
    const at = (a, b) => [
      lerp(lerp(s.r0[0], s.r1[0], a), lerp(s.e0[0], s.e1[0], a), b),
      lerp(lerp(s.r0[1], s.r1[1], a), lerp(s.e0[1], s.e1[1], a), b)
    ];
    const k = lum(s.n[0], s.n[1], s.n[2]);
    const c = pl.color,
      snowK = k * 0.86;
    if (m < 2.6) {
      const col = mix3(mul3(h.roof, k * 0.8), mul3(SNOW, snowK), h.snow * 0.8);
      pl.face([s.r0, s.r1, s.e1, s.e0], css(mul3(air(col, h.z, s.r0[1]), pl.shade)), 0.75 * h.snow * s.n[1], h.z);
      if (m > 1.2) {
        c.strokeStyle = tone(SNOW, snowK * 1.12);
        c.lineWidth = 0.8 / pl.k;
        c.beginPath();
        c.moveTo(s.r0[0], s.r0[1]);
        c.lineTo(s.r1[0], s.r1[1]);
        c.stroke();
      }
      return;
    }
    const mid = (p, q) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2],
      rm = mid(s.r0, s.r1),
      em = mid(s.e0, s.e1);
    const g = c.createLinearGradient(rm[0], rm[1], em[0], em[1]);
    g.addColorStop(0, tone(h.roof, k * 0.92));
    g.addColorStop(1, tone(h.roof, k * 0.66));
    pl.face([s.r0, s.r1, s.e1, s.e0], g, 0.1, h.z);

    const nR = Noise(hashSeed(h.seed, 'snow', s.sb)),
      len = h.l,
      run = Math.hypot(h.w / 2 + 0.5, (h.w / 2) * Math.tan(h.pitch));
    if (m > 9) {
      // courses of tile
      const rows = Math.round(run / 0.34);
      c.lineWidth = Math.max(0.5 / pl.k, 0.035 * u);
      c.strokeStyle = tone(h.roof, k * 0.42);
      c.globalAlpha = 0.55;
      c.beginPath();
      for (let i = 1; i < rows; i++) {
        const b = i / rows,
          p = at(0, b),
          q = at(1, b);
        c.moveTo(p[0], p[1]);
        c.lineTo(q[0], q[1]);
        const cols = Math.round(len / 0.42);
        for (let j = 0; j < cols; j++) {
          const a = (j + (i & 1) * 0.5 + R() * 0.12) / cols,
            v = at(a, b),
            w = at(a, Math.min(1, b + 0.9 / rows));
          if (a < 1) {
            c.moveTo(v[0], v[1]);
            c.lineTo(w[0], w[1]);
          }
        }
      }
      c.stroke();
      c.globalAlpha = 1;
    }

    /* snow: lies from the ridge down to a wandering melt line, with a little thickness */
    const N = m > 9 ? 72 : m > 4 ? 28 : 12,
      lift = 0.2 * u,
      melt = 0.5 + 0.35 * nR.n2(3.3, 8.8);
    const edge = (a) =>
      clamp(h.snow * 1.08 + nR.fbm(a * len * 0.13, 1.7, 3) * 0.62 * melt + nR.n2(a * len * 0.7, 9.1) * 0.05, 0.03, 1.012);
    const top = [],
      bot = [];
    for (let i = 0; i <= N; i++) {
      const a = i / N,
        t = at(a, 0),
        round = Math.min(1, Math.min(a, 1 - a) * len * 1.4);
      top.push([t[0], t[1] - lift * (0.35 + 0.65 * round) * (0.85 + 0.4 * nR.n2(a * len * 0.35, 4))]);
      bot.push(at(a, edge(a)));
    }
    const sg = c.createLinearGradient(rm[0], rm[1], em[0], em[1]);
    sg.addColorStop(0, tone(SNOW, snowK * 1.08));
    sg.addColorStop(0.45, tone(SNOW, snowK * 0.88));
    sg.addColorStop(1, tone(SNOW, snowK * 0.66));
    const back = bot.slice().reverse(),
      blanket = top.concat(back);
    if (m > 3.5) {
      // contact shadow under the lip of the snow
      c.fillStyle = tone(h.roof, k * 0.36);
      c.globalAlpha = 0.75;
      c.fill(pl.path(top.concat(back.map((p) => [p[0], p[1] + lift * 0.5]))));
      c.globalAlpha = 1;
    }
    const q = pl.face(blanket, sg, 0.95 * s.n[1], h.z, false);
    if (m > 5) {
      const tile = drift(),
        ax = (s.r1[0] - s.r0[0]) / len,
        ay = (s.r1[1] - s.r0[1]) / len,
        bx = (s.e0[0] - s.r0[0]) / run,
        by = (s.e0[1] - s.r0[1]) / run,
        f = 11 / 256;
      const pat = c.createPattern(tile, 'repeat'),
        sh = R() * 9;
      pat.setTransform(new DOMMatrix([ax * f * 1.7, ay * f * 1.7, bx * f, by * f, s.r0[0] + ax * sh, s.r0[1] + ay * sh]));
      c.fillStyle = pat;
      c.globalAlpha = 0.85;
      c.fill(q);
      c.globalAlpha = 1;
      c.strokeStyle = tone(SNOW, Math.min(0.98, snowK * 1.26));
      c.lineWidth = Math.max(0.55 / pl.k, 0.05 * u);
      c.globalAlpha = 0.7;
      c.beginPath();
      top.forEach((p, i) => (i ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1])));
      c.stroke();
      c.globalAlpha = 1;
    }
  }

  /** Soft, tileable wind-drift shading for snow (shared, built once). */
  let driftTile = null;
  function drift() {
    if (driftTile) return driftTile;
    const n = 256,
      r = Rng(977),
      g = [];
    for (let o = 0; o < 4; o++) {
      const c = 4 << o,
        a = new Float32Array(c * c);
      for (let i = 0; i < a.length; i++) a[i] = r() * 2 - 1;
      g.push([c, a]);
    }
    const c = document.createElement('canvas');
    c.width = c.height = n;
    const x = c.getContext('2d'),
      im = x.createImageData(n, n);
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) {
        let v = 0,
          amp = 0.62;
        for (const [k, a] of g) {
          const u = (i / n) * k,
            w = (j / n) * k,
            iu = u | 0,
            iw = w | 0,
            fu = smooth(0, 1, u - iu),
            fw = smooth(0, 1, w - iw),
            u1 = (iu + 1) % k,
            w1 = (iw + 1) % k;
          v += amp * lerp(lerp(a[iw * k + iu], a[iw * k + u1], fu), lerp(a[w1 * k + iu], a[w1 * k + u1], fu), fw);
          amp *= 0.5;
        }
        const o = (j * n + i) * 4,
          up = v > 0;
        im.data[o] = up ? 176 : 22;
        im.data[o + 1] = up ? 192 : 28;
        im.data[o + 2] = up ? 240 : 66;
        im.data[o + 3] = Math.min(1, Math.abs(v)) * (up ? 74 : 150);
      }
    x.putImageData(im, 0, 0);
    return (driftTile = c);
  }

  /** A small gabled window sitting in the roof slope that faces us. */
  function drawDormer(pl, h, T, sb, a, B, H, rise, u, m, tone, R) {
    const w = 0.85,
      bf = sb * B * 0.74,
      yr = H + rise * 0.26,
      top = yr + 1.35,
      apex = top + 0.8,
      back = (y) => sb * B * clamp(1 - (y - H) / rise, 0, 1),
      o = sb * 0.25;
    const k = lum(-Math.sin(h.yaw) * sb, 0, Math.cos(h.yaw) * sb);
    for (const d of [-1, 1])
      pl.face(
        [
          T(a + d * (w + 0.22), bf + o, top - 0.2),
          T(a, bf + o, apex),
          T(a, back(apex), apex),
          T(a + d * (w + 0.22), back(top - 0.2), top - 0.2)
        ],
        tone(SNOW, d < 0 ? 0.6 : 0.44),
        0.7,
        h.z
      );
    pl.face(
      [T(a - w, bf, yr - 0.25), T(a + w, bf, yr - 0.25), T(a + w, bf, top), T(a, bf, apex - 0.06), T(a - w, bf, top)],
      tone(h.wall, k * 0.8),
      0.05,
      h.z
    );
    drawWindows(
      pl,
      Object.assign({}, h, { lit: Math.max(h.lit, 0.62), tall: false }),
      (d, y) => T(a - w + d, bf, yr + y),
      w * 2,
      1.35,
      0,
      R,
      m,
      u,
      h.z,
      k,
      tone,
      0.8
    );
  }

  function drawChimney(pl, h, T, m, u, B, H, rise, tone, sees, cs, sn) {
    if (!h.chimney || m < 0.9) return;
    const { a, b, s, t } = h.chimney,
      y0 = H + rise * (1 - Math.abs(b) / B) - 0.5,
      y1 = H + rise + t,
      q = s / 2;
    if (m < 3) {
      const p = T(a, b, y0),
        v = T(a, b, y1),
        w = Math.max(0.9 / pl.k, s * u);
      pl.face(
        [
          [p[0] - w / 2, p[1]],
          [p[0] + w / 2, p[1]],
          [v[0] + w / 2, v[1]],
          [v[0] - w / 2, v[1]]
        ],
        tone([88, 70, 80], 0.6),
        0.1,
        h.z,
        false
      );
    } else {
      const sides = [
        [-sn, cs, 0, q],
        [sn, -cs, 0, -q],
        [cs, sn, q, 0],
        [-cs, -sn, -q, 0]
      ];
      for (const [nx, nz, da, db] of sides) {
        if (!sees(nx, nz, h.x + (a + da) * cs - (b + db) * sn, h.z + (a + da) * sn + (b + db) * cs)) continue;
        const e = da
            ? [
                [a + da, b - q],
                [a + da, b + q]
              ]
            : [
                [a - q, b + db],
                [a + q, b + db]
              ],
          k = lum(nx, 0, nz);
        pl.face(
          [T(e[0][0], e[0][1], y0), T(e[1][0], e[1][1], y0), T(e[1][0], e[1][1], y1), T(e[0][0], e[0][1], y1)],
          tone([96, 76, 84], k * 0.9),
          0.05,
          h.z
        );
        if (m > 12) {
          const c = pl.color;
          c.strokeStyle = tone([96, 76, 84], k * 0.55);
          c.lineWidth = 0.03 * u;
          c.globalAlpha = 0.7;
          c.beginPath();
          for (let y = y0; y < y1; y += 0.22) {
            const p = T(e[0][0], e[0][1], y),
              v = T(e[1][0], e[1][1], y);
            c.moveTo(p[0], p[1]);
            c.lineTo(v[0], v[1]);
          }
          c.stroke();
          c.globalAlpha = 1;
        }
      }
      const o = q * 1.25,
        cap = [T(a - o, b - o, y1), T(a + o, b - o, y1), T(a + o, b + o, y1), T(a - o, b + o, y1)];
      const xs = cap.map((p) => p[0]),
        ys = cap.map((p) => p[1]),
        x0 = Math.min.apply(0, xs),
        x1 = Math.max.apply(0, xs),
        yt = Math.min.apply(0, ys),
        yb = Math.max.apply(0, ys);
      const th = 0.24 * u,
        p = new Path2D();
      p.moveTo(x0, yb);
      p.lineTo(x0, yt);
      p.quadraticCurveTo(x0, yt - th, x0 + th, yt - th * 1.15);
      p.lineTo(x1 - th, yt - th * 1.1);
      p.quadraticCurveTo(x1, yt - th, x1, yt);
      p.lineTo(x1, yb);
      p.closePath();
      pl.face(p, tone(SNOW, 0.72), 0.8, h.z, false);
    }
    if (h.smokes) {
      const p = T(a, b, y1 + 0.2);
      pl.smoke.push([p[0], p[1], u, hashSeed(h.seed, 'sm') / 4294967296]);
    }
  }

  function wallTexture(pl, h, at, W, H, k, tone, R, u) {
    const c = pl.color;
    c.save();
    c.clip(pl.path([at(0, -h.found), at(W, -h.found), at(W, H + 0.1), at(0, H + 0.1)]));
    c.lineWidth = 0.05 * u;
    c.globalAlpha = 0.35;
    c.strokeStyle = tone(h.wall, k * 0.55);
    c.beginPath();
    for (let y = -h.found; y < H; y += 0.42) {
      const p = at(0, y),
        q = at(W, y);
      c.moveTo(p[0], p[1]);
      c.lineTo(q[0], q[1]);
    }
    c.stroke();
    c.globalAlpha = 0.5;
    c.lineWidth = 0.2 * u;
    c.strokeStyle = tone(h.wall, k * 0.62);
    c.beginPath();
    for (const x of [0.12, W - 0.12]) {
      const p = at(x, -h.found),
        q = at(x, H);
      c.moveTo(p[0], p[1]);
      c.lineTo(q[0], q[1]);
    }
    c.stroke();
    c.restore();
    c.globalAlpha = 1;
  }

  function drawWindows(pl, h, at, W, H, gable, R, m, u, z, k, tone, size) {
    const hallway = h.tall && W > 20,
      floors = hallway ? 1 : Math.max(1, Math.round(H / 3)),
      fh = H / floors,
      bays = Math.max(1, Math.floor((W - 0.6) / (hallway ? 3.3 : 2.7))),
      bw = W / bays;
    const one = (cx, cy, ww, wh) => {
      let on = R() < h.lit;
      const lamp = LAMPLIGHT[pickLamp(clamp01(h.mood + (R() - 0.5) * 0.7))],
        gain = 0.42 + 0.58 * R() * R() + 0.12 * R(),
        id = 1 + ((R() * 254) | 0),
        style = R(),
        lx = R(),
        skip = R();
      if (skip < 0.13 && !hallway) return;
      const px = ww * m,
        dim = lerp(1, 0.66, depthByte(z) / 255);
      if (!on) {
        if (px > 1.6) {
          pl.color.fillStyle = tone([40, 46, 76], 0.46 + 0.2 * style);
          pl.color.fill(
            pl.path([
              at(cx - ww / 2, cy - wh / 2),
              at(cx + ww / 2, cy - wh / 2),
              at(cx + ww / 2, cy + wh / 2),
              at(cx - ww / 2, cy + wh / 2)
            ])
          );
        }
        if (px > 7) frame();
        return;
      }
      const l = pl.light;
      if (px < 1.5) {
        const p = at(cx, cy),
          s = Math.max(1.15 / pl.k, ww * u),
          a = clamp01(gain * dim * Math.min(1, 0.5 + px * 0.5));
        l.fillStyle = css(mul3(lamp, a));
        l.fillRect(p[0] - s / 2, p[1] - s * 0.62, s, s * 1.24);
        mark(p[0], p[1], s * 0.8, s);
        return;
      }
      const q = [
        at(cx - ww / 2, cy - wh / 2),
        at(cx + ww / 2, cy - wh / 2),
        at(cx + ww / 2, cy + wh / 2),
        at(cx - ww / 2, cy + wh / 2)
      ];
      const path = pl.path(q),
        y0 = Math.min(q[2][1], q[3][1]),
        y1 = Math.max(q[0][1], q[1][1]);
      if (px > 4) {
        const g = l.createLinearGradient(0, y0, 0, y1),
          t = gain * dim;
        g.addColorStop(0, css(mul3(lamp, t * (style < 0.5 ? 0.72 : 0.96))));
        g.addColorStop(0.45, css(mul3(lamp, t)));
        g.addColorStop(1, css(mul3([lamp[0], lamp[1] * 0.86, lamp[2] * 0.7], t * 0.62)));
        l.fillStyle = g;
      } else l.fillStyle = css(mul3(lamp, gain * dim));
      l.fill(path);
      if (px > 7) {
        l.save();
        l.clip(path);
        const c = at(cx + (lx - 0.5) * ww * 0.6, cy + wh * 0.12);
        pl.glow(c[0], c[1], ww * u * 0.75, wh * u * 0.6, mix3(lamp, [255, 244, 224], 0.5), 0.55 * gain);
        if (style > 0.45) {
          // curtains
          l.fillStyle = 'rgba(30,10,4,0.5)';
          const cw = ww * (0.16 + 0.14 * lx);
          l.fill(
            pl.path([
              at(cx - ww / 2, cy - wh / 2),
              at(cx - ww / 2 + cw, cy - wh / 2),
              at(cx - ww / 2 + cw * 0.6, cy + wh / 2),
              at(cx - ww / 2, cy + wh / 2)
            ])
          );
          l.fill(
            pl.path([
              at(cx + ww / 2, cy - wh / 2),
              at(cx + ww / 2 - cw, cy - wh / 2),
              at(cx + ww / 2 - cw * 0.6, cy + wh / 2),
              at(cx + ww / 2, cy + wh / 2)
            ])
          );
        }
        l.strokeStyle = '#000';
        l.lineWidth = 0.07 * u;
        l.beginPath();
        const a = at(cx, cy - wh / 2),
          b = at(cx, cy + wh / 2),
          c0 = at(cx - ww / 2, cy + wh * 0.14),
          c1 = at(cx + ww / 2, cy + wh * 0.14);
        l.moveTo(a[0], a[1]);
        l.lineTo(b[0], b[1]);
        l.moveTo(c0[0], c0[1]);
        l.lineTo(c1[0], c1[1]);
        l.stroke();
        l.restore();
        /* light resting on the wall around the opening */
        const o = at(cx, cy - wh * 0.1);
        pl.glow(o[0], o[1], ww * u * 1.9, wh * u * 1.5, lamp, 0.1 * gain);
        frame();
      }
      mark((q[0][0] + q[1][0]) / 2, (y0 + y1) / 2, Math.abs(q[1][0] - q[0][0]) / 2 + 1.6 / pl.k, (y1 - y0) / 2 + 1.6 / pl.k);

      function mark(x, y, rx, ry) {
        const d = pl.data;
        if (!d) return;
        d.fillStyle = 'rgb(' + id + ',0,' + depthByte(z) + ')';
        d.fillRect(x - rx, y - ry, rx * 2, ry * 2);
      }
      function frame() {
        const c = pl.color;
        c.strokeStyle = tone([128, 116, 128], k * 0.95);
        c.lineWidth = 0.11 * u;
        c.stroke(
          pl.path([
            at(cx - ww / 2, cy - wh / 2),
            at(cx + ww / 2, cy - wh / 2),
            at(cx + ww / 2, cy + wh / 2),
            at(cx - ww / 2, cy + wh / 2)
          ])
        );
        const s0 = at(cx - ww / 2 - 0.12, cy - wh / 2 - 0.05),
          s1 = at(cx + ww / 2 + 0.12, cy - wh / 2 - 0.05);
        c.strokeStyle = tone(SNOW, 0.62);
        c.lineWidth = 0.13 * u;
        c.beginPath();
        c.moveTo(s0[0], s0[1]);
        c.lineTo(s1[0], s1[1]);
        c.stroke();
      }
    };
    for (let f = 0; f < floors; f++)
      for (let b = 0; b < bays; b++)
        one(
          (b + 0.5) * bw + (R() - 0.5) * 0.1,
          f * fh + fh * (size ? 0.5 : 0.54),
          hallway ? 1.25 : size || Math.min(0.98, bw * 0.44),
          hallway ? H * 0.6 : size ? 0.95 : Math.min(1.46, fh * 0.5)
        );
    if (gable > 2.4) one(W / 2, H + gable * 0.3, 0.85, 1.05);
  }

  /* ---- tower, trees, lamps, ground ---- */

  function drawTower(pl, t) {
    const u = FOCAL / t.z,
      m = pl.k * u,
      cs = Math.cos(t.yaw),
      sn = Math.sin(t.yaw),
      Yc = pl.Y(t.y + 20, t.z);
    const T = (a, b, y) => {
      const wx = t.x + a * cs - b * sn,
        wz = t.z + a * sn + b * cs;
      return [(FOCAL * wx) / wz, pl.Y(t.y + y, wz)];
    };
    const tone = (c, k) => css(mul3(air(mul3(c, k), t.z, Yc), pl.shade)),
      stone = [86, 82, 112];
    const sides = [
      [0, 1],
      [0, -1],
      [1, 0],
      [-1, 0]
    ]
      .map(([a, b]) => ({ a, b, nx: a * cs - b * sn, nz: a * sn + b * cs }))
      .filter((s) => -(t.x * s.nx + t.z * s.nz) > 0);
    const quad = (s, q, y0, y1, q1) => {
      const e = q1 === undefined ? q : q1,
        w = (r, d) => (s.a ? [s.a * r, d * r] : [d * r, s.b * r]);
      const A = w(q, -1),
        B = w(q, 1),
        C = w(e, 1),
        D = w(e, -1);
      return [T(A[0], A[1], y0), T(B[0], B[1], y0), T(C[0], C[1], y1), T(D[0], D[1], y1)];
    };
    const q = t.q,
      H = t.h,
      front = sides.slice().sort((A, B) => A.nx * t.x + A.nz * t.z - (B.nx * t.x + B.nz * t.z))[0];
    const spot = (s, y, w, h2, lamp, a) => {
      const at = (d, v) => (s.a ? T(s.a * q, d, v) : T(d, s.b * q, v));
      const p = [at(-w, y - h2), at(w, y - h2), at(w, y + h2 * 0.5), at(0, y + h2), at(-w, y + h2 * 0.5)];
      pl.light.fillStyle = css(mul3(lamp, a));
      pl.light.fill(pl.path(p));
    };
    for (const s of sides) {
      const k = lum(s.nx, 0, s.nz);
      pl.face(quad(s, q, -4, H), tone(stone, k), 0.05, t.z);
      pl.face(quad(s, q * 1.12, H - 0.5, H + 0.35), tone(SNOW, k * 0.8), 0.4, t.z);
      pl.face(quad(s, q * 0.92, H + 0.35, H + 6.2), tone(stone, k * 0.92), 0.05, t.z);
      spot(s, H + 3.4, q * 0.24, 1.9, LAMPLIGHT[1], 0.8 * k + 0.2);
      if (m > 1.6 && s === front) {
        // one softly lit clock, on the face that looks at us
        const c = s.a ? T(s.a * q, 0, H - 4) : T(0, s.b * q, H - 4),
          r = 1.25 * u;
        pl.light.fillStyle = css(mul3(LAMPLIGHT[2], 0.5));
        pl.light.beginPath();
        pl.light.ellipse(c[0], c[1], r * 0.8, r, 0, 0, TAU);
        pl.light.fill();
      }
      for (const y of [6, 12.5]) spot(s, y, 0.42, 1.0, LAMPLIGHT[1], 0.42);
    }
    const y0 = H + 6.2,
      y1 = y0 + t.spire,
      tip = T(0, 0, y1);
    for (const s of sides) {
      const k = lum(s.nx * 0.95, 0.3, s.nz * 0.95),
        b = quad(s, q * 1.18, y0, y1, 0.001);
      pl.face([b[0], b[1], tip], tone(ROOFS[1], k * 1.05), 0.2, t.z);
      const g = (p, r, f) => [lerp(p[0], r[0], f), lerp(p[1], r[1], f)]; // snow clings to the sheltered half
      pl.face(
        [tip, g(b[0], tip, 0.02), g(g(b[0], b[1], 0.42), tip, 0.1), g(g(b[0], b[1], 0.2), tip, 0.45)],
        tone(SNOW, k * 0.8),
        0.6,
        t.z,
        false
      );
    }
    pl.color.strokeStyle = tone(stone, 0.9);
    pl.color.lineWidth = Math.max(0.7 / pl.k, 0.16 * u);
    pl.color.beginPath();
    pl.color.moveTo(tip[0], tip[1]);
    const fin = T(0, 0, y1 + 2.6);
    pl.color.lineTo(fin[0], fin[1]);
    pl.color.stroke();
    const g0 = T(0, 0, H + 3);
    pl.glow(g0[0], g0[1], 9 * u, 9 * u, LAMPLIGHT[1], 0.24);
  }

  function drawConifer(pl, t) {
    const u = FOCAL / t.z,
      m = pl.k * u,
      x = (FOCAL * t.x) / t.z,
      y0 = pl.Y(t.y - 0.4, t.z),
      dir = pl.flip ? -1 : 1,
      H = t.h * u,
      W = t.h * 0.24 * u,
      R = Rng(t.seed);
    const Yc = pl.Y(t.y + t.h * 0.5, t.z),
      tone = (c, k) => css(mul3(air(mul3(c, k), t.z, Yc), pl.shade)),
      dark = [36, 46, 70];
    const Y = (f) => y0 - dir * H * f;
    if (m * t.h < 16) {
      pl.face(
        [
          [x - W * 0.8, Y(0.04)],
          [x - W * 0.3, Y(0.55)],
          [x, Y(1)],
          [x + W * 0.3, Y(0.55)],
          [x + W * 0.8, Y(0.04)]
        ],
        tone(mix3(dark, SNOW, 0.16), 0.62),
        0.18,
        t.z,
        false
      );
      return;
    }
    const n = m * t.h > 110 ? 11 : 7;
    pl.face(
      [
        [x - 0.16 * u, Y(-0.02)],
        [x + 0.16 * u, Y(-0.02)],
        [x + 0.1 * u, Y(0.3)],
        [x - 0.1 * u, Y(0.3)]
      ],
      tone([54, 44, 58], 0.6),
      0,
      t.z,
      false
    );
    for (let i = 0; i < n; i++) {
      const f0 = 0.08 + 0.9 * Math.pow(i / n, 0.92),
        f1 = Math.min(1, f0 + 1.75 / n),
        w = W * Math.pow(1 - i / n, 0.86) * (0.88 + 0.24 * R()),
        droop = 0.36 / n;
      const p = [[x, Y(f1)]],
        K = m * t.h > 110 ? 5 : 3,
        lean = (R() - 0.5) * 0.1 * w;
      const foot = [];
      for (let j = -K; j <= K; j++) {
        const a = j / K;
        foot.push([x + lean + a * w, Y(f0 - droop * Math.abs(a) * 1.4 + (j & 1 ? droop * 0.7 : 0) * (0.6 + 0.8 * R()))]);
      }
      pl.face(p.concat(foot.slice().reverse()), tone(dark, 0.5 + 0.16 * (i / n)), 0.06, t.z, false);
      if (t.snow > R() * 0.9) {
        const s = foot.slice(0, K + 2 + ((R() * 2) | 0)).map((q) => [lerp(x, q[0], 0.95), lerp(Y(f1), q[1], 0.5 + 0.3 * R())]);
        pl.face([[x, Y(f1)]].concat(s.reverse()), tone(SNOW, 0.44 + 0.16 * R()), 0.5, t.z, false);
      }
    }
  }

  function drawBareTree(pl, t) {
    const u = FOCAL / t.z,
      x = (FOCAL * t.x) / t.z,
      y = pl.Y(t.y, t.z),
      R = Rng(t.seed),
      dir = pl.flip ? -1 : 1,
      c = pl.color,
      min = 0.45 / pl.k;
    const Yc = pl.Y(t.y + t.h * 0.5, t.z),
      wood = css(mul3(air(mul3([50, 44, 66], 0.6), t.z, Yc), pl.shade)),
      frost = css(mul3(air(mul3(SNOW, 0.62), t.z, Yc), pl.shade));
    const segs = [];
    const grow = (px, py, ang, len, w, d) => {
      const bend = (R() - 0.5) * 0.3,
        qx = px + Math.cos(ang) * len,
        qy = py - dir * Math.sin(ang) * len,
        mx = (px + qx) / 2 - Math.sin(ang) * len * bend * 0.4,
        my = (py + qy) / 2 - dir * Math.cos(ang) * len * bend * 0.4;
      segs.push([px, py, mx, my, qx, qy, w]);
      if (d <= 0 || len * pl.k < 1.6) return;
      const kids = d > 3 ? 2 + (R() < 0.45 ? 1 : 0) : 2 + (R() < 0.35 ? 1 : 0);
      for (let i = 0; i < kids; i++) {
        const spread = (i - (kids - 1) / 2) * (0.62 + 0.3 * R()) + (R() - 0.5) * 0.34,
          a = ang + spread;
        grow(qx, qy, lerp(a, Math.PI / 2, 0.12), len * (0.68 + 0.16 * R()), w * 0.62, d - 1);
      }
    };
    grow(x, y, Math.PI / 2 + (R() - 0.5) * 0.12, t.h * 0.27 * u, t.h * 0.034 * u, t.depth || 6);
    for (const g of pl.flip ? [c] : [c, pl.light]) {
      g.strokeStyle = g === c ? wood : '#000';
      for (const s of segs) {
        g.lineWidth = Math.max(min, s[6]);
        g.beginPath();
        g.moveTo(s[0], s[1]);
        g.quadraticCurveTo(s[2], s[3], s[4], s[5]);
        g.stroke();
      }
    }
    if (!pl.flip) {
      c.strokeStyle = frost;
      for (const s of segs) {
        if (Math.abs(s[4] - s[0]) < Math.abs(s[5] - s[1]) * 0.55 || R() < 0.3) continue;
        c.lineWidth = Math.max(min, s[6] * 0.42);
        c.beginPath();
        c.moveTo(s[0], s[1] - s[6] * 0.4);
        c.quadraticCurveTo(s[2], s[3] - s[6] * 0.4, s[4], s[5] - s[6] * 0.3);
        c.stroke();
      }
    }
  }

  function drawLamp(pl, o) {
    const u = FOCAL / o.z,
      m = pl.k * u,
      x = (FOCAL * o.x) / o.z,
      b = pl.Y(o.y, o.z),
      t = pl.Y(o.y + 4.4, o.z);
    const rgb = LAMPLIGHT[o.tone],
      a = o.gain * lerp(1, 0.72, depthByte(o.z) / 255);
    if (m > 1.8) {
      pl.color.strokeStyle = css(air([30, 30, 52], o.z, b));
      pl.color.lineWidth = Math.max(0.6 / pl.k, 0.12 * u);
      pl.color.beginPath();
      pl.color.moveTo(x, b);
      pl.color.lineTo(x, t);
      pl.color.stroke();
    }
    pl.glow(x, t, 3.4 * u, 3.4 * u, rgb, 0.36 * a);
    const r = Math.max(0.36 * u, 0.62 / pl.k),
      l = pl.light;
    l.fillStyle = css(mul3(mix3(rgb, [255, 246, 226], 0.45), clamp01(a * Math.min(1, 0.55 + m * 0.2))));
    l.beginPath();
    l.ellipse(x, t, r, r * 1.15, 0, 0, TAU);
    l.fill();
  }

  /** The pool of light under a lamp; painted a little later than the post so nearer ground does not cut it. */
  function drawPool(pl, o) {
    if (pl.flip) return;
    const u = FOCAL / o.lamp.z,
      r = 6.6 * u;
    pl.glow(
      (FOCAL * o.lamp.x) / o.lamp.z,
      pl.Y(o.lamp.y, o.lamp.z),
      r,
      r * clamp((CAM / o.lamp.z) * 1.15, 0.05, 0.6),
      LAMPLIGHT[o.lamp.tone],
      0.46 * o.lamp.gain * lerp(1, 0.72, depthByte(o.lamp.z) / 255)
    );
  }

  /** One band of ground between depths z0 (near) and z1 (far), with the embankment wall where it faces us. */
  function drawStrip(pl, W, z0, z1) {
    const c = pl.color,
      over = 1.4 / pl.k,
      zm = (z0 + z1) / 2;
    for (const side of [-1, 1]) {
      const edge = side < 0 ? W.left : W.right,
        o0 = side * ((pl.hx * z0) / FOCAL + 2),
        o1 = side * ((pl.hx * z1) / FOCAL + 2);
      const inside = (b, o) => (side < 0 ? b > o : b < o),
        w0 = edge(z0),
        w1 = edge(z1),
        in0 = inside(w0, o0),
        in1 = inside(w1, o1);
      if (!in0 && !in1) continue;
      const b0 = in0 ? w0 : o0,
        b1 = in1 ? w1 : o1,
        far = [],
        near = [],
        N = 24;
      for (let i = 0; i <= N; i++) {
        const q = Math.pow(i / N, 1.5),
          xf = lerp(b1 + side * 0.02, o1, q),
          xn = lerp(b0 + side * 0.02, o0, q);
        far.push([(FOCAL * xf) / z1, pl.Y(W.ground(xf, z1), z1)]);
        near.push([(FOCAL * xn) / z0, pl.Y(W.ground(xn, z0), z0) + over]);
      }
      const g = c.createLinearGradient((FOCAL * b0) / z0, 0, (FOCAL * o0) / z0 + side * 1e-4, 0);
      for (let i = 0; i <= 8; i++) {
        const x = lerp(b0, o0, i / 8),
          v = W.n.fbm(x * 0.022, zm * 0.012, 2),
          y = W.ground(x, zm);
        const col = mix3(mul3(EARTH, 0.62), mul3(SNOW, (side < 0 ? 0.5 : 0.55) + 0.12 * v), 0.42 + 0.58 * smooth(-0.3, 0.2, v));
        g.addColorStop(i / 8, css(mul3(air(col, zm, pl.Y(y, zm)), pl.shade)));
      }
      const wall = in0 && in1;
      if (wall) {
        const A0 = [(FOCAL * w0) / z0, pl.Y(0, z0)],
          A1 = [(FOCAL * w1) / z1, pl.Y(0, z1)];
        if (side < 0 ? A1[0] > A0[0] - 1e-4 : A1[0] < A0[0] + 1e-4) {
          const B0 = [A0[0], pl.Y(QUAY, z0)],
            B1 = [A1[0], pl.Y(QUAY, z1)];
          pl.face([A0, A1, B1, B0], css(mul3(air([40, 39, 64], zm, A0[1]), pl.shade)), 0.05, zm);
        }
      }
      pl.face(far.concat(near.reverse()), g, 0.55, zm);
      if (wall && !(pl.flip && zm < 230)) {
        const u = FOCAL / zm;
        c.strokeStyle = css(mul3(air(mul3(SNOW, 0.7), zm, 0), pl.shade));
        c.lineWidth = Math.max(0.6 / pl.k, 0.32 * u);
        c.beginPath();
        c.moveTo((FOCAL * w0) / z0, pl.Y(QUAY + 0.1, z0));
        c.lineTo((FOCAL * w1) / z1, pl.Y(QUAY + 0.1, z1));
        c.stroke();
      }
    }
  }

  /** A low stone bridge far up the river: five arches, a snowy parapet, a few lamps. */
  function drawBridge(pl, br) {
    const { x0, x1, z, n } = br,
      u = FOCAL / z,
      X = (x) => (FOCAL * x) / z,
      deck = (t) => QUAY + 1.4 + 5.6 * (1 - Math.pow(2 * t - 1, 2)),
      S = 40;
    const p = new Path2D();
    p.moveTo(X(x0), pl.Y(-0.3, z));
    for (let i = 0; i <= S; i++) p.lineTo(X(lerp(x0, x1, i / S)), pl.Y(deck(i / S) + 1.1, z));
    p.lineTo(X(x1), pl.Y(-0.3, z));
    p.closePath();
    const w = (x1 - x0) / n;
    for (let i = 0; i < n; i++) {
      const a = x0 + w * (i + 0.14),
        b = x0 + w * (i + 0.86),
        t = (i + 0.5) / n,
        h = deck(t) - 1.0;
      p.moveTo(X(a), pl.Y(-0.4, z));
      p.lineTo(X(a), pl.Y(h * 0.25, z));
      for (let j = 0; j <= 14; j++) {
        const f = Math.PI * (1 - j / 14);
        p.lineTo(X((a + b) / 2 + (Math.cos(f) * (b - a)) / 2), pl.Y(h * (0.25 + 0.75 * Math.sin(f)), z));
      }
      p.lineTo(X(b), pl.Y(-0.4, z));
      p.closePath();
    }
    const c = pl.color;
    c.fillStyle = css(air([58, 55, 84], z, pl.Y(5, z)));
    c.fill(p, 'evenodd');
    pl.light.fillStyle = '#000';
    pl.light.fill(p, 'evenodd');
    c.strokeStyle = css(air(mul3(SNOW, 0.74), z, pl.Y(8, z)));
    c.lineWidth = Math.max(0.8 / pl.k, 0.5 * u);
    c.beginPath();
    for (let i = 0; i <= S; i++) {
      const q = [X(lerp(x0, x1, i / S)), pl.Y(deck(i / S) + 1.25, z)];
      if (i) c.lineTo(q[0], q[1]);
      else c.moveTo(q[0], q[1]);
    }
    c.stroke();
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      drawLamp(pl, { x: lerp(x0, x1, t), z: z - 1, y: deck(t) + 1, tone: 2, gain: 0.95 });
    }
  }

  /* ---- mountains: a small height field in true perspective, marched column by column ---- */

  function* paintMountains(pl, seed) {
    const n = Noise(hashSeed(seed, 'mountains')),
      r = Rng(hashSeed(seed, 'peaks')),
      j = (a) => (r() - 0.5) * a;
    const w = Math.min(2000, Math.round(pl.w * 0.72)),
      q = w / (2 * pl.hx),
      top = pl.top,
      H = Math.round((0.02 - top) * q),
      zero = Math.round(-top * q);
    // massifs: screen position, distance (km), height (km), half-widths (km)
    const peaks = [
      [-0.52, 11, 1.5, 1.9, 2.4],
      [-0.27, 12.5, 0.86, 1.7, 2.0],
      [-0.9, 9.5, 0.92, 1.7, 2.1],
      [0.84, 11, 1.06, 1.7, 2.2],
      [1.2, 10, 1.2, 1.8, 2.2],
      [0.08, 14.5, 0.52, 2.6, 1.8],
      [-1.36, 10, 1.25, 1.9, 2.2],
      [1.66, 9.5, 1.0, 1.9, 2.2],
      [-1.84, 9.5, 1.1, 1.9, 2.2]
    ].map((p) => {
      const z = p[1] + j(1);
      return [((p[0] + j(0.06)) * z) / FOCAL, z, p[2] * (1 + j(0.2)), p[3], p[4]];
    });
    const height = (x, z) => {
      let m = 0;
      for (const p of peaks) {
        const dx = (x - p[0]) / p[3],
          dz = (z - p[1]) / p[4],
          d = dx * dx + dz * dz;
        if (d < 5) m += p[2] * Math.exp(-d);
      }
      const foot = 0.04 + 0.12 * (n.fbm(x * 0.5 + 9, z * 0.45, 3) + 0.3) * smooth(2.2, 5, z);
      const wx = x + 0.35 * n.n2(x * 0.5, z * 0.5 + 40),
        wz = z + 0.35 * n.n2(x * 0.5 + 70, z * 0.5);
      return foot + m * (0.22 + 0.98 * n.ridge(wx * 0.3 + 3, wz * 0.3, 5, 0.36));
    };
    const Z = [];
    for (let z = 2.3; z < 15.5; z *= 1.0115) Z.push(z);
    const prev = new Float32Array(Z.length),
      img = new ImageData(w, H),
      D = img.data,
      L = [-0.72, 0.56, -0.4];
    const sky = [90, 77, 104];
    for (let i = -1; i < w; i++) {
      const X = (i + 0.5) / q - pl.hx;
      let sil = -0.02,
        hPrev = 0,
        last = null,
        hid = 0; // sil: silhouette so far, stage units above the horizon
      for (let k = 0; k < Z.length; k++) {
        const z = Z[k],
          x = (X * z) / FOCAL,
          h = height(x, z),
          up = ((h - CAM / 1000) / z) * FOCAL; // stage units above horizon
        const dx = z / FOCAL / q,
          gx = (h - prev[k]) / dx,
          gz = k ? (h - hPrev) / (z - Z[k - 1]) : 0;
        prev[k] = h;
        hPrev = h;
        if (i < 0) continue;
        if (up <= sil) {
          if (++hid > 5) last = null;
          continue;
        }
        hid = 0; // a few hidden steps are still the same slope
        const nl = 1 / Math.hypot(gx, 1, gz),
          lit = clamp01((-gx * L[0] + L[1] - gz * L[2]) * nl),
          steep = 1 - nl;
        const grain = n.n2(x * 9, z * 9),
          alt = h + 0.13 * grain;
        const wood = 1 - smooth(0.12, 0.3, alt),
          far = clamp01(1 - Math.exp(-(z - 1.2) / 14)) * 0.8;
        const c = [alt, steep + 0.06 * grain, lit, wood, far];
        const from = sil * q,
          to = up * q,
          b = last || [alt, steep, lerp(lit, 0.45, 0.3), wood, far]; // rows, counted up from the horizon
        for (let v = Math.floor(from); v <= to; v++) {
          const row = zero - 1 - v;
          if (row < 0 || row >= H) continue;
          const o = (row * w + i) * 4,
            cov = clamp01(Math.min(v + 1, to) - Math.max(v, from));
          if (cov <= 0) continue;
          const A = D[o + 3] / 255,
            B = Math.min(1, A + cov),
            t = cov / Math.max(1e-4, B),
            f = clamp01((v + 0.5 - from) / (to - from));
          const e = (v + 0.5) / q,
            g = n.fbm(X * 34 + e * 12, e * 30, 3),
            band = n.fbm(X * 24 - e * 30, e * 50 + 9, 3),
            light = lerp(b[2], c[2], f);
          const snow =
              smooth(0.2, 0.52, lerp(b[0], c[0], f) + 0.12 * g) *
              (1 - 0.78 * smooth(0.1, 0.36, lerp(b[1], c[1], f) + 0.3 * band)),
            trees = lerp(b[3], c[3], f),
            low = Math.exp(-Math.max(0, e) * 24);
          let p = mix3([38, 41, 76], [90, 99, 148], snow);
          p = mul3(mix3(p, [29, 33, 62], trees), 0.47 + 0.8 * light + 0.13 * g);
          p = mix3(p, mix3([46, 47, 86], sky, low), clamp01(lerp(b[4], c[4], f) + 0.5 * low));
          for (let m = 0; m < 3; m++) D[o + m] = lerp(D[o + m], p[m], t);
          D[o + 3] = B * 255;
        }
        last = c;
        sil = up;
      }
      if (i >= 0 && pl.ridge) {
        const n = pl.ridge.length,
          q0 = ((i * n) / w) | 0;
        pl.ridge[q0] = Math.min(pl.ridge[q0], -sil);
      }
      if ((i & 15) === 15) yield;
    }
    const t = document.createElement('canvas');
    t.width = w;
    t.height = H;
    t.getContext('2d').putImageData(img, 0, 0);
    pl.color.imageSmoothingQuality = 'high';
    pl.color.drawImage(t, -pl.hx, top, 2 * pl.hx, H / q);
    t.width = t.height = 0;
    if (pl.data) {
      const d = pl.data;
      d.fillStyle = 'rgb(0,30,250)';
      d.fillRect(-pl.hx, top, 2 * pl.hx, 0.02 - top);
    } // full depth in the data map
  }

  /* ---- composition ---- */

  /** Decide what stands where. Deterministic per seed, stable when the frame gets wider. */
  function planTown(seed, frame) {
    const W = World(seed),
      items = [],
      hx = frame.halfW + PAD,
      seen = (x, z, m) => Math.abs(x) < (hx * z) / FOCAL + (m || 14);
    const id = (R) => (R() * 4294967296) >>> 0;
    const tree = (R, x, z, o) =>
      items.push(
        Object.assign(
          {
            kind: R() < 0.7 ? 'fir' : 'bare',
            x,
            z,
            y: W.ground(x, z),
            h: R.range(6, 14),
            key: z,
            seed: id(R),
            snow: 0.62,
            depth: 5
          },
          o
        )
      );
    const house = (R, x, z, yaw, o) => {
      const f = R(),
        floors = (o && o.floors) || (f < 0.34 ? 1 : f < 0.8 ? 2 : 3),
        snow = R();
      const h = Object.assign(
        {
          kind: 'house',
          x,
          z,
          y: W.ground(x, z) + 0.1,
          yaw,
          l: R.range(9, 14.5),
          w: R.range(7, 9.4),
          hw: floors * 3 + R() * 0.5,
          pitch: R.range(0.74, 1.02),
          seed: id(R),
          wall: R.pick(WALLS),
          roof: R.pick(ROOFS),
          snow: 0.08 + 0.84 * snow * snow * (1.5 - 0.5 * snow),
          lit: 0.36,
          mood: R(),
          found: 7,
          chimney: null,
          smokes: false,
          dormers: 0
        },
        o
      );
      if (R() < 0.5) {
        const s = R.range(0.7, 1.1);
        h.chimney = { a: (R() - 0.5) * h.l * 0.74, b: (R() - 0.5) * h.w * 0.36, s, t: R.range(0.5, 1.2) };
        h.smokes = R() < 0.42 && z < 480;
      }
      if (R() < 0.34) h.dormers = 1 + ((R() * 2.4) | 0);
      h.key = z - 0.8 * ((Math.abs(Math.sin(yaw)) * h.l) / 2 + (Math.abs(Math.cos(yaw)) * h.w) / 2);
      items.push(h);
      return h;
    };

    /* waterfront: terraces that gather and thin out along the bend */
    for (const side of [-1, 1]) {
      const edge = side < 0 ? W.left : W.right,
        R = Rng(hashSeed(seed, 'front', side));
      let z = 1250,
        run = 3 + ((R() * 4) | 0);
      while (z > 96) {
        const slope = (edge(z + 1) - edge(z - 1)) / 2,
          len = Math.hypot(slope, 1),
          tx = slope / len,
          tz = 1 / len,
          nx = side * tz,
          nz = -side * tx;
        const l = R.range(9, 15),
          brk = --run <= 0,
          gap = brk ? R.range(16, 44) : R.range(0.3, 2.4);
        if (brk) run = 2 + ((R() * 5) | 0);
        const zc = z - (l / 2) * tz,
          off = 15.5 + R.range(0, 3.5),
          x = edge(zc) + nx * off,
          zz = zc + nz * off;
        if (seen(x, zz) && zz > 96) {
          const turned = R() < 0.4;
          house(R, x, zz, Math.atan2(tz, tx) + (turned ? Math.PI / 2 : 0) + R.gauss() * 0.05, {
            l: turned ? 9.5 : l,
            w: turned ? Math.min(l, 9.5) : R.range(7.5, 9.5),
            floors: R() < 0.62 ? 2 : 3,
            lit: 0.5
          });
          if (brk)
            for (let i = 0, k = 1 + ((R() * 3) | 0); i < k; i++) {
              const zt = zz - (l / 2 + R.range(3, gap - 3)) * tz,
                xt = edge(zt) + nx * R.range(14, 30);
              if (seen(xt, zt) && zt > 90) tree(R, xt, zt);
            }
        }
        z -= (l + gap) * tz;
      }
      /* promenade lamps, unevenly spaced; the west bank burns a little warmer */
      z = 1500;
      while (z > 60) {
        const slope = (edge(z + 1) - edge(z - 1)) / 2,
          len = Math.hypot(slope, 1),
          x = edge(z) + (side * 3.4) / len,
          zz = z - ((side * slope) / len) * 3.4;
        if (R() < 0.9 && seen(x, zz, 2))
          items.push({
            kind: 'lamp',
            x,
            z: zz,
            y: W.ground(x, zz),
            key: zz - 1,
            tone: side < 0 ? 1 : R() < 0.7 ? 2 : 1,
            gain: R.range(0.74, 1)
          });
        z -= (R.range(19, 30) / len) * lerp(1, 1.7, smooth(400, 1200, z));
      }
    }

    /* the streets behind come from a density field: quarters, gardens, and slopes left empty on purpose */
    let z = 1650,
      row = 0;
    while (z > 108) {
      const far = smooth(380, 1100, z),
        cell = lerp(17, 23, far),
        lim = (hx * z) / FOCAL + 14;
      for (let i = Math.floor(-lim / cell); i <= Math.ceil(lim / cell); i++) {
        const R = Rng(hashSeed(seed, 'street', row, i)),
          x = (i + (row & 1) * 0.5 + R.range(-0.2, 0.2)) * cell,
          zz = z * (1 + R.range(-0.014, 0.014)),
          d = W.shore(x, zz);
        if (d < 28) continue;
        const v = W.n.fbm(x * 0.0072 + 11, zz * 0.0062 + 5, 2) * 1.35,
          p = smooth(-0.1, 0.17, v + 0.2 * Math.exp(-(d - 28) / 34) - 0.1 * smooth(90, 240, d) - 0.03 * far);
        if (R() < p * 0.94) {
          const bank = x < W.left(zz) ? W.left : W.right,
            s = (bank(zz + 2) - bank(zz - 2)) / 4;
          house(R, x, zz, Math.atan2(1, s) + (R() < 0.42 ? Math.PI / 2 : 0) + R.gauss() * 0.24 + v * 0.8, {
            lit: clamp(0.3 + v * 0.5, 0.14, 0.56)
          });
        } else if (R() < (p < 0.05 ? 0.2 : 0.42)) {
          for (let t = 0, k = 1 + ((R() * 3) | 0); t < k; t++) {
            const xt = x + R.range(-7, 7),
              zt = zz + R.range(-7, 7);
            if (W.shore(xt, zt) > 20) tree(R, xt, zt);
          }
        }
        if (p > 0.1 && R() < 0.1) {
          const xl = x + cell / 2;
          if (W.shore(xl, zz) > 16)
            items.push({
              kind: 'lamp',
              x: xl,
              z: zz,
              y: W.ground(xl, zz),
              key: zz,
              tone: R() < 0.7 ? 1 : 2,
              gain: R.range(0.45, 0.85)
            });
        }
      }
      z *= lerp(0.932, 0.958, far);
      row++;
    }

    /* wide frames open up near ground on both sides: a few houses and trees, never inside the 16:9 heart */
    for (let zz = 104, k = 0; zz > 58; zz *= 0.86, k++)
      for (const side of [-1, 1])
        for (let i = 0; i < 9; i++) {
          const R = Rng(hashSeed(seed, 'wide', k, side, i)),
            X = side * (0.98 + (((i + R() * 0.7) * 17 * FOCAL) / zz) * 0.9),
            x = (X * zz) / FOCAL;
          if (Math.abs(X) > hx + 0.12) break;
          if (W.shore(x, zz) < 24) continue;
          if (R() < 0.42)
            house(R, x, zz, (R() < 0.5 ? 0 : Math.PI / 2) + R.gauss() * 0.4, { floors: 1 + ((R() * 2) | 0), lit: 0.45 });
          else if (R() < 0.7)
            for (let t = 0, m = 1 + ((R() * 3) | 0); t < m; t++)
              tree(R, x + R.range(-6, 6), zz + R.range(-4, 4), { h: R.range(7, 13) });
        }

    /* landmark one: bell tower and hall on the outside of the bend, a little left of centre */
    const zb = 352,
      sl = (W.left(zb + 2) - W.left(zb - 2)) / 4,
      ln = Math.hypot(sl, 1),
      tx = sl / ln,
      tz = 1 / ln;
    const tower = { x: W.left(zb) - tz * 25, z: zb + tx * 25 },
      hall = { x: tower.x + tx * 27, z: tower.z + tz * 27 };
    const clear = (p, r) => {
      for (let i = items.length - 1; i >= 0; i--) {
        const o = items[i];
        if (o.kind !== 'lamp' && Math.hypot(o.x - p.x, o.z - p.z) < r) items.splice(i, 1);
      }
    };
    clear(tower, 17);
    clear(hall, 25);
    items.push({
      kind: 'tower',
      x: tower.x,
      z: tower.z,
      y: W.ground(tower.x, tower.z),
      yaw: Math.atan2(tz, tx),
      q: 3.3,
      h: 25,
      spire: 19,
      key: tower.z - 4
    });
    house(Rng(hashSeed(seed, 'hall')), hall.x, hall.z, Math.atan2(tz, tx), {
      l: 31,
      w: 13,
      hw: 8.2,
      pitch: 0.92,
      lit: 1,
      mood: 0.4,
      tall: true,
      snow: 0.66,
      chimney: null,
      dormers: 0,
      smokes: false
    });

    /* landmark two: the bridge upstream */
    const zq = 610;
    items.push({ kind: 'bridge', z: zq, key: zq, n: 5, x0: W.left(zq) - 3, x1: W.right(zq) + 3 });

    for (const o of items.slice()) if (o.kind === 'lamp') items.push({ kind: 'pool', lamp: o, z: o.z, key: o.z - 7.5 });
    items.sort((a, b) => b.key - a.key);
    return { W, items };
  }

  const DRAW = {
    house: drawHouse,
    fir: drawConifer,
    bare: drawBareTree,
    lamp: drawLamp,
    pool: drawPool,
    tower: drawTower,
    bridge: drawBridge
  };

  /** Lights too far away to have houses: villages, and two roads climbing the foothills. */
  function drawFarLights(pl, seed) {
    const R = Rng(hashSeed(seed, 'far')),
      l = pl.light,
      px = 1 / pl.k,
      dir = pl.flip ? -1 : 1;
    const dot = (x, y, a, t) => {
      const s = px * R.range(0.9, 1.6);
      l.fillStyle = css(mul3(LAMPLIGHT[t], a));
      l.fillRect(x - s / 2, y - s / 2, s, s);
    };
    for (let g = 0, m = Math.round(8 * pl.hx + 3); g < m; g++) {
      const cx = (R() * 2 - 1) * pl.hx,
        w = R.range(0.02, 0.12),
        y = R.range(0.003, 0.016);
      for (let i = 0, k = 5 + ((R() * 24) | 0); i < k; i++)
        dot(cx + R.gauss() * w, y + Math.abs(R.gauss()) * 0.007, R.range(0.14, 0.55), pickLamp(R()));
      pl.glow(cx, y, w * 1.7, 0.013, LAMPLIGHT[1], 0.14);
    }
    for (const [x0, y0, x1, y1] of [
      [-0.6, 0.002, -0.93, -0.036],
      [0.6, 0.002, 0.82, -0.027]
    ])
      for (let i = 0; i < 14; i++) {
        const t = i / 13,
          s = 1 - Math.pow(1 - t, 1.5);
        dot(lerp(x0, x1, s) + Math.sin(t * 9) * 0.02 * (1 - t), dir * lerp(y0, y1, t), 0.4 * (1 - t * 0.6), 1);
      }
  }

  function* paintBack(back, mirror, plan, seed) {
    yield* paintMountains(back, seed);
    const c = back.color,
      g = c.createLinearGradient(0, -0.045, 0, 0.03); // haze pooling at the foot of the hills
    g.addColorStop(0, css(HAZE_WARM, 0));
    g.addColorStop(0.6, css(HAZE_WARM, 0.6));
    g.addColorStop(1, css(HAZE_WARM, 0.8));
    c.fillStyle = g;
    c.fillRect(-back.hx, -0.045, back.hx * 2, 0.0585);
    drawFarLights(back, seed);
    drawFarLights(mirror, seed);
    const items = plan.items,
      stop = 34;
    let z1 = 2800,
      i = 0,
      count = 0;
    while (z1 > stop) {
      const z0 = Math.max(stop, z1 * lerp(0.978, 0.95, smooth(120, 420, z1)));
      drawStrip(back, plan.W, z0, z1);
      if (z1 > 90) drawStrip(mirror, plan.W, z0, z1);
      for (; i < items.length && items[i].key >= z0; i++) {
        const o = items[i];
        DRAW[o.kind](back, o);
        if (o.z > 104) DRAW[o.kind](mirror, o);
        if (++count % 8 === 0) yield;
      }
      z1 = z0;
      yield;
    }
  }

  /** Foreground roofs, placed from the frame's corners so every aspect ratio gets a proper frame. */
  function planNear(seed, frame) {
    const items = [],
      b = frame.below,
      e = frame.halfW,
      t = frame.tall;
    const add = (X, Y, z, hw, s, o) => {
      // (X, Y): where the middle of the ridge should sit on screen
      const R = Rng(hashSeed(seed, 'near', s)),
        apex = CAM - (Y * z) / FOCAL;
      const h = Object.assign(
        {
          kind: 'house',
          x: (X * z) / FOCAL,
          z,
          key: z,
          yaw: 0,
          l: 13,
          w: 9,
          hw,
          pitch: 0.88,
          seed: hashSeed(seed, 'n', s),
          wall: R.pick(WALLS),
          roof: R.pick(ROOFS),
          snow: 0.6,
          lit: 0.5,
          mood: R() * 0.55,
          found: 18,
          chimney: null,
          smokes: false,
          dormers: 0
        },
        o
      );
      h.y = apex - hw - (h.w / 2) * Math.tan(h.pitch);
      items.push(h);
    };
    add(-e + 0.035 + 0.02 * t, b - 0.185, 74, 8, 1, {
      yaw: 1.2,
      l: 13,
      w: 9.2,
      snow: 0.5,
      lit: 0.6,
      chimney: { a: -2.4, b: 1.2, s: 1, t: 1.1 },
      smokes: true
    });
    add(-e + 0.2, b - 0.092, 64, 7, 2, {
      yaw: 0.34,
      l: 12.5,
      w: 8.6,
      snow: 0.62,
      lit: 0.9,
      dormers: 2,
      chimney: { a: 4.3, b: -0.6, s: 0.95, t: 0.9 },
      smokes: true
    });
    add(-e + 0.03, b - 0.03, 52, 6, 3, { yaw: -0.2, l: 12, w: 8.4, snow: 0.82, chimney: { a: 3.1, b: 0.4, s: 0.9, t: 0.8 } });
    add(e - 0.05 - 0.02 * t, b - 0.15, 70, 8, 4, {
      yaw: 1.96,
      l: 13,
      w: 9.2,
      snow: 0.54,
      lit: 0.62,
      chimney: { a: 1.6, b: -1, s: 1, t: 1 },
      smokes: true
    });
    if (t < 0.6)
      add(e - 0.245, b - 0.045, 58, 6, 5, {
        yaw: -0.36,
        l: 13,
        w: 8.8,
        snow: 0.66,
        lit: 0.9,
        dormers: 2,
        chimney: { a: -4.2, b: 0.6, s: 0.95, t: 1 },
        smokes: true
      });
    return items.sort((p, q) => q.key - p.key);
  }

  function* paintNear(near, seed, frame) {
    let l = -9,
      r = 9; // the open middle, for the renderer
    for (const o of planNear(seed, frame)) {
      DRAW[o.kind](near, o);
      const x = (o.x * FOCAL) / o.z,
        w = ((Math.hypot(o.l, o.w) / 2 + 2.5) * FOCAL) / (o.z - 6);
      if (x < 0) l = Math.max(l, x + w + 0.03);
      else r = Math.min(r, x - w - 0.03);
      yield;
    }
    near.gap = [l, r];
  }

  /* ==================================================================== *
   *  Shaders
   *
   *  uT is the shimmer clock in seconds, wrapped at one hour. Every frequency below is a whole number of
   *  cycles per hour (see W), so the wrap is seamless and precision never degrades on a page left open.
   * ==================================================================== */

  const HOUR = 3600;
  const GLSL_HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D;
#define TAU 6.28318530718
#define W(n) (TAU*float(n)/3600.)
`;

  const GLSL_MASK = `
uniform sampler2D uMask; uniform vec3 uMaskOn;
/* Region mask (r) and window-pane mask (g). Sampled by every effect at its final pixel, so trails, glow and
   reflections are cut exactly like the sparks that cause them. */
float mask(){ vec2 m=texture(uMask,gl_FragCoord.xy*uMaskOn.yz).rg; return mix(1.,m.r,step(.5,uMaskOn.x))*m.g; }
`;

  const GLSL_DITHER = `
float dither(){ return (fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))))-.5)/255.; }
`;

  /* Light that fireworks throw on the world: three slots of (stage position, colour). */
  const GLSL_FLASH = `
uniform vec4 uFlashP[3]; uniform vec3 uFlashC[3]; uniform float uFlashOn;
vec3 flash(vec2 p,float reach){ vec3 s=vec3(0.); if(uFlashOn<.5) return s; for(int i=0;i<3;i++){ vec2 d=p-uFlashP[i].xy; s+=uFlashC[i]/(1.+dot(d,d)*reach); } return s; }
`;

  const GLSL_SKY = `
/* up: height above the horizon in stage units */
vec3 skyTone(float x,float up){
  float u=max(up,0.);
  vec3 c=vec3(7.,10.,28.);
  c=mix(c,vec3(25.,29.,66.),exp(-u*2.35));
  c=mix(c,vec3(58.,54.,92.),.86*exp(-u*6.4));
  c=mix(c,vec3(104.,82.,102.),.80*exp(-u*19.));
  float a=(x+.16)/.52, b=(x-.66)/.30, town=exp(-a*a-u*15.)+.7*exp(-b*b-u*20.);
  return (c+vec3(56.,31.,13.)*town)/255.;
}
`;

  const VS_QUAD =
    GLSL_HEAD +
    `
uniform vec4 uRect;  /* x0 y0 x1 y1 in stage units, y down from the horizon */
uniform vec4 uView;  /* dx, horizon y, zoom, — */
uniform vec2 uStage; /* half width, height, stage units */
uniform vec4 uPart;  /* the share of the rectangle to draw: u0 v0 u1 v1 */
out vec2 vP; out vec2 vUv;
void main(){
  vec2 q=mix(uPart.xy,uPart.zw,vec2(gl_VertexID&1,(gl_VertexID>>1)&1));
  vP=mix(uRect.xy,uRect.zw,q); vUv=q;
  vec2 s=vP*uView.z+vec2(uView.x,uView.y);
  gl_Position=vec4(s.x/uStage.x,1.-2.*s.y/uStage.y,0.,1.);
}`;

  const VS_FULL =
    GLSL_HEAD +
    `
out vec2 vUv;
void main(){ vec2 q=vec2((gl_VertexID<<1)&2,gl_VertexID&2); vUv=q; gl_Position=vec4(q*2.-1.,0.,1.); }`;

  /* Sky and water share a coarse grid: the gradients are smooth, so they are evaluated per vertex. */
  const GRID_X = 20,
    GRID_Y = 44;
  const VS_GRID =
    GLSL_HEAD +
    GLSL_SKY +
    GLSL_FLASH +
    `
uniform vec4 uRect,uView; uniform vec2 uStage; uniform float uWater; out vec2 vP; out vec3 vTone,vSlope,vFlash;
void main(){
  int c=gl_VertexID/6, k=gl_VertexID%6; ivec2 g=ivec2(c%${GRID_X},c/${GRID_X})+ivec2(k==1||k==2||k==4?1:0,k==2||k==4||k==5?1:0);
  vec2 q=vec2(g)/vec2(${GRID_X}.,${GRID_Y}.); if(uWater>.5) q.y=q.y*q.y; else q.y=1.-(1.-q.y)*(1.-q.y); /* finer near the horizon */
  vP=mix(uRect.xy,uRect.zw,q); float up=uWater>.5?vP.y*.92:abs(vP.y), dim=uWater<.5&&vP.y>.0?mix(.82,.42,smoothstep(.0,.40,vP.y)):1.; /* below the horizon the sky quad stands in for water until the town is painted */
  vTone=skyTone(vP.x,up)*dim; vSlope=(skyTone(vP.x,up+.012)-vTone)/.012; vFlash=flash(uWater>.5?vec2(vP.x,-.30):vP,uWater>.5?16.:9.);
  vec2 s=vP*uView.z+uView.xy; gl_Position=vec4(s.x/uStage.x,1.-2.*s.y/uStage.y,0.,1.);
}`;

  const FS_SKY =
    GLSL_HEAD +
    GLSL_DITHER +
    GLSL_MASK +
    `
in vec2 vP; in vec3 vTone,vSlope,vFlash; out vec4 o; uniform sampler2D uNoise; uniform float uT,uMist;
void main(){
  float up=abs(vP.y); vec3 c=vTone;
  /* thin winter stratus: long, flat, barely there */
  vec2 q=vec2(vP.x*.30,up*1.15);
  float a=texture(uNoise,q+vec2(uT*5./3600.,0.)).r, b=texture(uNoise,q*vec2(2.3,3.1)+vec2(uT*17./3600.,.37)).g;
  float veil=smoothstep(.42,.78,a*.68+b*.32), d=(up-.20)*5.;
  c=mix(c,vec3(66.,62.,98.)/255.,veil*(.10+.26*exp(-d*d))*uMist);
  c+=vFlash*(.05+.13*veil)*mask();
  o=vec4(c+dither(),1.);
}`;

  const FS_RIVER =
    GLSL_HEAD +
    GLSL_DITHER +
    GLSL_MASK +
    `
in vec2 vP; in vec3 vTone,vSlope,vFlash; out vec4 o;
uniform sampler2D uNoise,uMirror,uStreak,uFx,uBloom,uFx2,uBloom2; uniform highp sampler2D uCourse; uniform vec4 uMirrorRect,uView; uniform vec2 uStage; uniform float uT,uCity,uFxOn,uFx2On,uFlow,uReveal;
vec2 toUv(vec2 p){ return (p-uMirrorRect.xy)/(uMirrorRect.zw-uMirrorRect.xy); }
vec3 rich(vec3 c){ return max(mix(vec3(dot(c,vec3(.33))),c,1.45),0.); } /* two exposures in a row wash colour out; give it back */
/* ripples ride the current: two copies drift with it and take turns, each jumping back while it cannot be seen */
vec2 w,wx,wy,vel,ja,jb; float fa,fb,wa,wb;
vec4 ripple(vec2 k,float pace){
  vec4 a=textureGrad(uNoise,(w-vel*pace*(fa-.5))*k+ja,wx*k,wy*k), b=textureGrad(uNoise,(w-vel*pace*(fb-.5))*k+jb,wx*k,wy*k);
  return .5+((a-.5)*wa+(b-.5)*wb)/sqrt(wa*wa+wb*wb); /* as lively halfway between the two as on either */
}
void main(){
  float y=max(vP.y,.004), z=${(1.15 * 34).toFixed(2)}/y; w=vec2(vP.x*z/1.15,z); /* metres on the water */
  float t=uFlow;
  /* where this is between the banks, and which way the water runs here */
  float u=clamp(log(z/${REACH[0]}.)*${((REACH[2] - 1) / Math.log(REACH[1] / REACH[0])).toFixed(5)},0.,${REACH[2] - 1}.); int i=int(min(u,${REACH[2] - 2}.)); u-=float(i);
  vec4 bank=mix(texelFetch(uCourse,ivec2(i,0),0),texelFetch(uCourse,ivec2(i+1,0),0),u), run=mix(texelFetch(uCourse,ivec2(i,1),0),texelFetch(uCourse,ivec2(i+1,1),0),u);
  float side=clamp((w.x-bank.x)/(bank.y-bank.x),0.,1.);
  const float T=5.; /* seconds a copy drifts for; an hour holds a whole number of them */
  vel=-normalize(vec2(mix(bank.z,bank.w,side),1.))*run.x*mix(.55,1.,smoothstep(0.,.16,side*(1.-side)))*T; /* slower along the banks */
  wx=dFdx(w); wy=dFdy(w);
  float beat=t/T+texture(uNoise,w*vec2(.0021,.0017)).r; fa=fract(beat); fb=fract(beat+.5); wa=1.-abs(2.*fa-1.); wb=1.-wa;
  ja=mod(floor(beat),3600./T)*vec2(.37,.61); jb=mod(floor(beat+.5),3600./T)*vec2(.37,.61)+vec2(.5,.27);
  /* long, low ripples, much wider than they are deep; mip levels flatten them with distance */
  vec4 n1=ripple(vec2(.0060,.019),.8), n2=ripple(vec2(.0115,.083),1.05);
  /* shorter, choppier water on top: it breaks the long ripples into glints */
  vec4 n3=ripple(vec2(.034,.067),1.3); float chop=smoothstep(.34,.66,n3.r*.62+n3.g*.38);
  vec2 r=vec2((n1.r-.5)*1.5+(n2.b-.5)*.35,(n1.g-.5)*1.15+(n2.g-.5)*.85);
  /* threads of smoother water drawn out along the current, in patches; they follow the bend */
  vec2 lane=vec2(side*150.+r.x*1.2,run.y+t);
  float thread=smoothstep(.50,.92,texture(uNoise,lane*vec2(1./96.,18./3600.)).b)*smoothstep(.36,.64,texture(uNoise,lane*vec2(1./420.,12./3600.)+.31).r);
  float near=clamp(y*3.2,.0,1.25);
  vec2 off=vec2(r.x*.0115,r.y*.085)*near;
  vec2 p=vP+off;
  vec3 c=max(vTone+vSlope*clamp(off.y*.92,-.05,.05),vec3(.02,.03,.08))*vec3(.70,.74,.86);
  vec4 m=texture(uMirror,toUv(p)); c=mix(c,m.rgb*.78/max(m.a,.001),m.a*.94);
  c*=mix(.98,.80,smoothstep(.02,.42,y));
  /* window light drawn out into broken columns */
  vec3 s=texture(uStreak,toUv(vP+off*vec2(1.2,.5))).rgb;
  float facet=smoothstep(.36,.68,n2.r*.72+n1.b*.28); /* the face of a ripple that leans our way */
  c+=s*(.13+1.45*facet*facet*(.62+.56*chop)+.5*thread)*uCity;
  /* a cool sheen where the ripples tilt towards the sky */
  c+=vec3(.100,.108,.180)*smoothstep(.46,.84,n2.g*.62+n1.r*.38)*mix(.55,.40,smoothstep(.0,.35,y))*(.45+.95*chop);
  c+=vec3(.066,.072,.112)*thread;
  if(uFxOn>.5){
    float k=mask();
    vec2 f=vec2((p.x+off.x*2.)*uView.z+uView.x,uView.y-p.y*uView.z*1.06); /* the sky above, mirrored at the horizon */
    vec2 fu=vec2(.5+.5*f.x/uStage.x,1.-f.y/uStage.y);
    vec3 g=vec3(0.);
    if(fu.y<1.){ g=textureLod(uBloom,fu,0.).rgb*1.5; vec3 q=vec3(0.); for(int i=-2;i<=2;i++) q+=textureLod(uFx,fu+vec2(r.x*.010,float(i)*.007*(.4+near)),0.).rgb; g+=q*.16; }
    float spark=smoothstep(.50,.78,n2.r*.6+n2.b*.15+n1.g*.25)*(.30+1.05*chop)+.22*thread; /* brief broken glints */
    g=1.-exp(-g*(.16+1.25*spark)); g*=mix(vec3(1.),vec3(1.,.90,.78),.6);
    vec3 fl=vFlash*(.02+.30*spark)*mix(.35,1.,near);
    c+=min(rich(1.-exp(-(g*.62+fl)*1.05)),1.)*k*max(1.-c,0.);
  }
  if(uFx2On>.5){ /* falls and barges stand on the water: their image was drawn upside down from their own waterline, the ripples only break it up */
    vec2 f=vec2((vP.x+off.x*1.6)*uView.z+uView.x,(vP.y+off.y*.62)*uView.z+uView.y), fu=vec2(.5+.5*f.x/uStage.x,1.-f.y/uStage.y);
    vec3 g=textureLod(uBloom2,fu,0.).rgb*.42, q=vec3(0.); for(int i=-3;i<=3;i++) q+=textureLod(uFx2,fu+vec2(r.x*.004+float(i&1)*.0006,float(i)*.0062*(.35+near)),0.).rgb;
    float spark=smoothstep(.34,.72,n2.r*.6+n2.b*.15+n1.g*.25)*(.34+1.0*chop); g=(g+q*.16)*(.24+1.15*spark); c+=min(rich(1.-exp(-g)),1.)*.78*mask()*max(1.-c,0.);
  }
  o=vec4(c+dither(),1.)*uReveal;
}`;

  const FS_PLATE =
    GLSL_HEAD +
    GLSL_FLASH +
    GLSL_DITHER +
    GLSL_MASK +
    `
in vec2 vP,vUv; out vec4 o;
uniform sampler2D uColor,uLight,uData,uGlow,uNoise; uniform float uT,uCity,uMist,uReveal,uLand; uniform vec4 uGrade; /* glow, flash, foot shade, near? */
float lamp(float id){ /* each window keeps its own slow time; a few rooms go dark for a while */
  float a=fract(id*.61803399),b=fract(id*.41421356),c=fract(id*.73205081);
  float s=1.+.07*sin(uT*W(97)*(1.+floor(a*4.))+b*TAU)+.05*sin(uT*W(311)+c*TAU);
  float n=9.+floor(b*13.),q=fract(uT*n/3600.+c),on=smoothstep(.0,.014,q)*(1.-smoothstep(.78,.794,q));
  return s*(a<.26?on:1.);
}
void main(){
  vec4 c=texture(uColor,vUv); if(c.a<.004&&vP.y<-.06) discard;
  vec3 l=texture(uLight,vUv).rgb, g=texture(uGlow,vUv).rgb; if(c.a<.004&&max(l.r,g.r)<.0025) discard;
  vec3 d=texture(uData,vUv).rgb; float id=floor(d.r*255.+.5); vec4 n=texture(uNoise,vP*vec2(.55,1.4)+vec2(uT*7./3600.,0.));
  vec3 ca=c.rgb*(.965+.07*n.b)*uLand;
  float light=id<.5?1.:lamp(id);
  /* mist settles in the distance and drifts */
  float far=smoothstep(.30,.95,d.b), my=(vP.y-.012)/.06, m=far*uMist*smoothstep(.36,.80,n.r*.7+n.g*.3)*exp(-my*my)*.55;
  ca=mix(ca,vec3(80.,71.,104.)/255.*c.a,m);
  vec3 e=l*light*(1.-m*.6)*uCity;
  vec3 fl=1.-exp(-flash(vP,3.2)*(.03+d.g)*(.45+1.5*dot(ca,vec3(.3,.5,.2)))*uGrade.y*mask()*1.15); ca+=fl*max(c.a-ca,0.); /* lit snow keeps its modelling and never clips */
  ca*=1.-uGrade.z*smoothstep(.16,.46,vP.y);
  vec3 h=g*uGrade.x*uCity; h=1.-exp(-h);
  float a=c.a; vec3 r=ca+e+h*(1.-min(e,1.)*.5);
  o=vec4(r+dither()*a,a)*uReveal;
}`;

  /* ---- snow, stars, diamond dust: points whose positions are functions of time ---- */

  const VS_SNOW =
    GLSL_HEAD +
    `
layout(location=0) in vec4 aP; layout(location=1) in vec4 aR; /* home x,y, depth 0 far…1 near, size · four randoms */
uniform vec2 uRes; uniform float uT,uFall,uWind,uPx,uScale,uAmount,uGust,uLit; uniform vec2 uLayer; uniform vec4 uGlowRect,uView; uniform vec2 uStage;
uniform sampler2D uNoise,uGlow;
out vec4 vC; out vec3 vM;
void main(){
  float d=aP.z; vec2 span=uRes/uScale+.24;
  /* whole numbers of laps per hour keep the wrap seamless */
  float fall=floor((.020+.092*d*d+.026*aR.x)*3600./span.y*(.8+.4*aR.y)+.5)/3600.;
  float slide=floor(mix(5.,16.,d)+.5)/16.;
  float y=fract(aP.y+uFall*fall);
  float sway=(.010+.020*d)*(sin(uFall*W(210)*(1.+floor(aR.z*3.))+aR.w*TAU)+.5*sin(uFall*W(531)+aR.y*TAU));
  float x=fract(aP.x+uWind*slide+(sway+uGust*.03*(aR.x-.5))/span.x);
  vec2 s=vec2(x,y)*span-.12; vec2 px=s*uScale;
  gl_Position=vec4(px.x/uRes.x*2.-1.,1.-px.y/uRes.y*2.,0.,1.);
  /* flurries: broad, slow patches where it snows a little more */
  float patchy=textureLod(uNoise,vec2(px.x/uScale*.42+uFall*7./3600.,px.y/uScale*.36-uFall*11./3600.),0.).r;
  float pick=step(aR.z,uAmount)*smoothstep(uLayer.x-.001,uLayer.x,d)*step(d,uLayer.y);
  float size=mix(.85,3.3,d*d)*(.65+.8*aR.w*aR.w)+step(.985,d)*6.*aR.x;
  float big=step(.985,d);
  float a=mix(.16,.70,smoothstep(.0,.75,d))*mix(.30,1.15,smoothstep(.34,.66,patchy))*mix(1.,.16,big);
  a*=1.+.8*pow(max(0.,sin(uT*W(263)*(1.+floor(aR.x*4.))+aR.y*TAU)),18.)*(1.-big);
  vec3 tint=mix(vec3(.72,.79,1.),vec3(.95,.97,1.),d);
  if(uLit>.5){ /* over the town: small flakes only show where there is light to catch, and borrow its warmth */
    a*=mix(mix(.28,1.,smoothstep(.10,.72,px.y/uRes.y)),1.,smoothstep(.55,.95,d));
    vec2 p=vec2((px.x/uScale-uStage.x-uView.x)/uView.z,(px.y/uScale-uView.y)/uView.z), q=(p-uGlowRect.xy)/(uGlowRect.zw-uGlowRect.xy);
    if(q.x>0.&&q.x<1.&&q.y>0.&&q.y<1.){ vec3 g=textureLod(uGlow,q,0.).rgb; tint=mix(tint*.86,tint*.7+g*2.6,.7); }
  }
  gl_PointSize=clamp(size*uPx*2.4,1.6,64.); vM=vec3(big,min(1.,size*uPx*2.4/1.6),aR.w*TAU);
  vC=vec4(tint,a*pick); if(pick<.5) gl_Position=vec4(2.,2.,0.,1.);
}`;
  const FS_SNOW =
    GLSL_HEAD +
    GLSL_MASK +
    `
in vec4 vC; in vec3 vM; out vec4 o; uniform float uBright;
void main(){
  vec2 q=gl_PointCoord*2.-1.; float c=cos(vM.z),s=sin(vM.z); q=mat2(c,-s,s,c)*q; q.x*=1.16; float r=dot(q,q); if(r>1.) discard;
  float soft=exp(-r*3.6)-.027;
  float a=mix(soft,exp(-r*2.1)-.122,vM.x)*vC.a*vM.y*mask()*uBright; a=min(a,.92); o=vec4(min(vC.rgb,1.)*a,a);
}`;

  const VS_STARS =
    GLSL_HEAD +
    `
layout(location=0) in vec4 aP; layout(location=1) in vec4 aR; /* x, height, magnitude, warmth · randoms */
uniform vec2 uRes; uniform vec4 uField; /* x0, y0, width, height in px */ uniform float uT,uPx,uAmount,uTwinkle,uGround; out vec4 vC;
void main(){
  vec2 px=uField.xy+aP.xy*uField.zw;
  gl_Position=vec4(px.x/uRes.x*2.-1.,1.-px.y/uRes.y*2.,0.,1.);
  float m=aP.z, up=1.-aP.y;
  float breath=1.+.16*sin(uT*W(180)*(1.+floor(aR.x*3.))+aR.y*TAU);
  float n=26.+floor(aR.z*40.), wink=pow(max(0.,sin(uT*W(1)*n+aR.w*TAU)),90.)*step(.62,aR.x); /* now and then, one of them glints */
  float extinct=mix(1.,smoothstep(.0,.42,up),uGround);
  float a=(.07+.86*m*m*m*m)*breath*extinct*uAmount+wink*(.35+.6*m)*uTwinkle*extinct*uAmount;
  vC=vec4(mix(vec3(.76,.84,1.),vec3(1.,.90,.76),aP.w),a);
  gl_PointSize=(1.15+2.3*m*m*m+wink*2.2)*uPx+.8;
}`;
  const FS_STARS =
    GLSL_HEAD +
    GLSL_MASK +
    `
in vec4 vC; out vec4 o;
void main(){ vec2 q=gl_PointCoord*2.-1.; float r=dot(q,q); float a=(exp(-r*5.5)-.004)*vC.a*mask(); a=clamp(a,0.,1.); if(r>1.) a=0.; o=vec4(vC.rgb*a,a); }`;

  /* Ice crystals hanging in cold air: unseen until one turns and catches a light. */
  const VS_DUST =
    GLSL_HEAD +
    `
layout(location=0) in vec4 aP; layout(location=1) in vec4 aR;
uniform vec2 uRes; uniform float uT,uFall,uWind,uPx,uScale,uAmount; uniform vec3 uTint; out vec4 vC;
void main(){
  vec2 span=uRes/uScale+.1;
  float y=fract(aP.y+uFall*(12.+floor(aR.x*18.))/3600.), x=fract(aP.x+uWind*4./16.+.02*sin(uFall*W(150)*(1.+floor(aR.y*3.))+aR.z*TAU)/span.x);
  vec2 px=(vec2(x,y)*span-.05)*uScale;
  gl_Position=vec4(px.x/uRes.x*2.-1.,1.-px.y/uRes.y*2.,0.,1.);
  float n=300.+floor(aR.w*620.), g=pow(max(0.,sin(uT*W(1)*n+aR.y*TAU)),26.), a=(.025+.95*g*(.35+.65*aR.x))*step(aR.z,uAmount);
  vC=vec4(mix(uTint,vec3(.92,.95,1.),aR.x*.7),a*min(1.,uAmount*2.));
  gl_PointSize=(1.4+2.*aR.x+2.4*g)*uPx+.6; if(a<.004) gl_Position=vec4(2.,2.,0.,1.);
}`;

  /* ---- chimney smoke ---- */

  const VS_SMOKE =
    GLSL_HEAD +
    `
layout(location=0) in vec4 aP; /* x, y, stage units per metre, seed */
uniform vec4 uView; uniform vec2 uStage; uniform float uLean; out vec2 vQ; out float vS;
void main(){
  int i=gl_VertexID; float v=float(i>>1)/12., h=float(i&1)*2.-1.;
  float tall=(11.+7.*fract(aP.w*7.3))*aP.z, w=(.55+3.4*v)*aP.z, bend=(uLean*10.*v*v+sin(v*3.+aP.w*TAU)*.9*v)*aP.z;
  vec2 p=(aP.xy+vec2(h*w+bend,-v*tall))*uView.z+uView.xy;
  gl_Position=vec4(p.x/uStage.x,1.-2.*p.y/uStage.y,0.,1.); vQ=vec2(h,v); vS=aP.w;
}`;
  const FS_SMOKE =
    GLSL_HEAD +
    `
in vec2 vQ; in float vS; out vec4 o; uniform sampler2D uNoise; uniform float uT,uAmount;
void main(){
  float v=vQ.y; vec2 q=vec2(vQ.x*.10+vS*3.7,v*.42-uT*118./3600.+vS*9.1);
  float n=texture(uNoise,q).r*.62+texture(uNoise,q*vec2(2.3,2.)+vec2(0.,-uT*61./3600.)).g*.38;
  float edge=1.-smoothstep(.15,1.,abs(vQ.x+(n-.5)*1.1));
  float a=edge*smoothstep(.0,.05,v)*pow(max(0.,1.-v),1.5)*smoothstep(.26,.70,n)*.52*uAmount;
  o=vec4(mix(vec3(122.,106.,118.),vec3(84.,82.,118.),smoothstep(0.,.3,v))/255.*a,a);
}`;

  /* ---- fireworks ---------------------------------------------------- *
   *  One instanced buffer of stars per shell. The same buffer draws twice: as ribbons (the continuous
   *  part of a trail) and as sparks (its broken, glittering part). Positions come from where()/shed():
   *      drag k, terminal fall, side wind  →  closed form, exact at any age.
   *  Units are shell radii; depth is a real sphere projected with a little perspective.
   *
   *  Forms (uForm.x)   0 one break   1 crossette: each star divides in four   2 thousand blooms: small
   *                    flowers open together a beat after the shell   3 falls: a line of lances, pouring
   *                    4 jet: stars leave one after another
   *  Variants          RISE   the comet that climbs before the break
   *                    RIVER  effects that stand on the water: sparks go out where they meet it, nearer
   *                           roofs hide them one by one, and the same sparks upside down are the reflection
   * -------------------------------------------------------------------- */

  const GLSL_SHELL = `
layout(location=0) in vec4 aDir;  /* unit direction, speed */
layout(location=1) in vec4 aRnd;
uniform vec4 uShell;  /* centre px, radius px, age s */
uniform vec4 uBody;   /* drag, fall, trail s, life s */
uniform vec4 uAir;    /* wind xy in radii/s, twinkle, grain */
uniform vec4 uRise;   /* launch px, flight s, sway */
uniform vec4 uTone;   /* gain, thickness, how fast a trail cools, seed */
uniform vec4 uForm;   /* form, split time or spread of starts s, reach or half width, drag after the split */
uniform vec4 uShift;  /* second colour; w > 0: taken on at that share of life, w < 0: worn by stars slower than -w */
uniform vec3 uHot,uWarm,uEmber; uniform vec2 uRes,uPx; /* line unit in css px, css px per device px */ uniform float uShim,uSeg;
uint hu(uint x){ x=x*747796405u+2891336453u; x=((x>>((x>>28u)+4u))^x)*277803737u; return (x>>22u)^x; }
float next(inout uint s){ s=hu(s); return float(s>>8)*(1./16777216.); }
float E(float t,float k){ return (1.-exp(-k*t))/k; }
#ifdef RISE
/* the climb: quick off the ground, slowing towards the top, never quite straight */
vec3 where(float s){ float u=clamp(s/uRise.z,0.,1.), e=1.-pow(1.-u,1.75);
  vec2 p=mix(uRise.xy,uShell.xy,e); p.x+=(sin(u*5.1+uTone.w*TAU)*uRise.w*(1.-u)*u*1.6+sin(u*31.+aRnd.x*TAU)*.9*uPx.x*u); return vec3(p,0.); }
vec3 shed(float s,float t){ float a=max(t-s,0.); vec3 p=where(s); p.y+=uShell.z*.05*a*a/(1.+.5*a); p.x+=uAir.x*uShell.z*a*.35; return p; }
vec2 stage(vec3 p){ return p.xy; }
float front(vec3 p){ return 1.; }
#else
bool splits(){ return uForm.x>.5&&uForm.x<2.5; }
bool blooms(){ return uForm.x>1.5&&uForm.x<2.5; }
bool falls(){ return uForm.x>2.5&&uForm.x<3.5; }
float K(){ return uBody.x*(.86+.28*aRnd.x); }
/* when this ball divides · how long after the others this lance or star takes its turn */
float cut(){ return uForm.y*(blooms()?.80+.42*aRnd.x:.93+.14*aRnd.x); }
float turn(){ return uForm.x<2.5?0.:uForm.y*aRnd.x; }
vec3 flight(float s){ float k=K(), e=E(s,k); vec3 p=aDir.xyz*(aDir.w*k*e); p.y+=uBody.y/k*(s-e); p.xy+=uAir.xy*(s-e); return p; }
vec3 pace(float s){ float k=K(); vec3 v=aDir.xyz*(aDir.w*k*exp(-k*s)); v.y+=uBody.y/k*(1.-exp(-k*s)); return v; }
/* the way a fragment leaves: four square to the flight, or any way at all */
vec3 kin(){
  if(blooms()){ float z=fract(aRnd.y*17.31+aRnd.z*5.17)*2.-1., a=fract(aRnd.w*11.73+aRnd.y*3.39)*TAU, q=sqrt(max(0.,1.-z*z)); return vec3(q*cos(a),z,q*sin(a)); }
  vec3 d=aDir.xyz, u=normalize(cross(d,abs(d.y)<.9?vec3(0.,1.,0.):vec3(1.,0.,0.))), v=cross(d,u); float a=aRnd.x*TAU+float(gl_InstanceID%4)*TAU*.25; return u*cos(a)+v*sin(a);
}
vec3 where(float s){
  if(falls()) return vec3(aDir.xy,0.); /* a lance burns where it hangs; aDir.z is the water under it, aDir.w its metre */
  float b=splits()?cut():1e6; if(s<b) return flight(s);
  float a=s-b, k=uForm.w, e=E(a,k); vec3 p=flight(b)+pace(b)*e*.6; p+=kin()*(uForm.z*(.72+.5*aRnd.w)*k*e); p.y+=uBody.y/k*(a-e); p.xy+=uAir.xy*(a-e); return p;
}
/* a grain shed at time s, seen at time t: it keeps a little of the star's speed, then only sinks and drifts */
vec3 shed(float s,float t){ float a=max(t-s,0.); vec3 p=where(s);
  if(falls()){ p.y+=aDir.w*uBody.y*(a-E(a,uBody.x)); p.x+=aDir.w*((aRnd.z-.5)*1.1+uAir.x*7.*a)*a; return p; }
  if(!splits()||s<cut()) p+=pace(s)*.20*E(a,4.5);
  p.y+=uBody.y*.62*a*a/(1.+1.3*a); p.xy+=uAir.xy*(a-E(a,2.2)); return p; }
vec2 stage(vec3 p){ return uShell.xy+p.xy*uShell.z/(1.-p.z*.17); }
float front(vec3 p){ return .40+.66*smoothstep(-.95,.95,p.z); }
/* a star's own colour at time s of its life */
vec3 tint(float s,float life){ return uShift.w<0.?mix(uWarm,uShift.rgb,step(aDir.w,-uShift.w)):uShift.w>0.?mix(uWarm,uShift.rgb,smoothstep(uShift.w-.09,uShift.w+.09,s/life)):uWarm; }
#endif
#ifdef RIVER
uniform sampler2D uColor,uData; uniform vec4 uMap; /* css px → the far plate */ uniform vec2 uSeat; /* 1: upside down · depth of the barge */
vec2 seat(vec2 px,inout float I){
  float water=falls()?uShell.y+aDir.z*uShell.z:uShell.y; I*=1.-smoothstep(water-2.,water+.5,px.y);
  if(uSeat.x>.5) return vec2(px.x,2.*water-px.y);
  vec2 q=px*uMap.xy+uMap.zw; if(I>0.&&q.x>0.&&q.x<1.&&q.y>0.&&q.y<1.){ float deep=falls()?1.-exp(-(1.15/aDir.w-80.)/620.):uSeat.y; I*=1.-textureLod(uColor,q,0.).a*(1.-smoothstep(deep-.036,deep-.020,textureLod(uData,q,0.).b)); }
  return px;
}
#else
vec2 seat(vec2 px,inout float I){ return px; }
#endif
/* cooling: warm white → its colour → ember, dimming all the way */
vec3 cool(float q,vec3 warm){ vec3 c=mix(uHot,warm,smoothstep(.0,.13,q)); c=mix(c,uEmber,smoothstep(.22,.84,q)*.94); return c*(.09+.95*exp(-q*uTone.z))*(1.-smoothstep(.76,1.,q)); }
vec4 clip(vec2 px){ return vec4(px.x/uRes.x*2.-1.,1.-px.y/uRes.y*2.,0.,1.); }
`;

  const SEG = 30;

  const vsRibbon = (kind) =>
    GLSL_HEAD +
    (kind ? '#define ' + kind + '\n' : '') +
    GLSL_SHELL +
    `
out vec2 vQ; out vec3 vC;
void main(){
  float t=uShell.w, u=float(gl_VertexID>>1)/uSeg, side=float(gl_VertexID&1)*2.-1., b=0.;
#ifdef RISE
  float life=uRise.z, span=uBody.z*(.7+.5*aRnd.y);
#else
  t-=turn(); b=splits()?cut():0.;
  float life=falls()?uBody.w:b+uBody.w*(.70+.34*aRnd.y), span=uBody.z*(.72+.5*aRnd.z);
  if(!blooms()) b=0.;
#endif
  float head=min(t,life), tail=max(b,t-span);
  if(head<=tail){ gl_Position=vec4(2.,2.,0.,1.); vQ=vec2(0.); vC=vec3(0.); return; }
  float s=mix(head,tail,pow(u,1.25)), e=max(.012,span*.012);
  vec3 p3=shed(s,t); vec2 p=stage(p3), a=stage(shed(max(s-e,b),t)), c=stage(shed(min(s+e,head),t));
  vec2 d=c-a; float len=length(d); d=len>1e-4?d/len:vec2(0.,1.);
  float q=(t-s)/span, w=uTone.y*uPx.x*mix(1.,.62,u)*(.72+.56*aRnd.w);
#ifndef RISE
  if(falls()) w*=clamp(aDir.w*230.,.4,1.3);
#endif
  float hw=w*.62+1.3*uPx.y, I=1.; vec2 at=seat(p+vec2(-d.y,d.x)*side*hw,I);
  gl_Position=clip(at); vQ=vec2(side*hw/(.36*w+.42*uPx.y),0.);
  float lead=.36+.64*aRnd.w*aRnd.w+.5*step(.93,aRnd.w);
#ifdef RISE
  I*=(.05+1.25*pow(max(0.,1.-u),3.))*smoothstep(0.,.22,s/life)*(1.-smoothstep(life,life+.45,t))*.8; vC=mix(uHot,uWarm,smoothstep(0.,.25,u))*mix(1.,.3,u)*I*uTone.x;
#else
  /* the middle of the shell cools first, so the heart opens instead of clotting */
  float open=falls()?1.:smoothstep(.015,.20,s-b)*mix(1.,.42,smoothstep(.5,2.2,t)*(1.-smoothstep(.15,.8,s-b))*(1.-step(.5,uForm.x)));
  if(uForm.x>.5&&uForm.x<1.5) open*=mix(.30,1.,step(cut(),s)); /* four stars still travel as one */
  uint h=hu(uint(gl_InstanceID)*4099u+uint(floor(s*34.))+uint(uTone.w*65535.)); float grain=float(h>>8)/16777216.;
  float broken=mix(.62+.62*grain,smoothstep(.34,.80,grain)*1.25,smoothstep(.14,.60,q)*uAir.w);
  float tip=1.+1.5*exp(-(t-s)*16.)*(1.-smoothstep(life*.7,life,s));
  vC=cool(q,tint(s,life))*lead*open*broken*tip*(falls()?.8:front(p3))*uTone.x*.74*I;
#endif
}`;
  const FS_RIBBON =
    GLSL_HEAD +
    `
in vec2 vQ; in vec3 vC; out vec4 o; void main(){ o=vec4(vC*exp(-vQ.x*vQ.x),1.); }`;

  const vsSpark = (kind) =>
    GLSL_HEAD +
    (kind ? '#define ' + kind + '\n' : '') +
    GLSL_SHELL +
    `
out vec3 vC;
void main(){
  uint h=uint(gl_InstanceID)*7919u+uint(gl_VertexID)*104729u+uint(uTone.w*16777215.);
  float r0=next(h), r1=next(h), r2=next(h), r3=next(h), r4=next(h), t=uShell.w; vec4 c=vec4(0.); float size=1.;
#ifdef RISE
  float life=uRise.z, s=r0*life, own=.25+.75*r1, a=t-s; vec3 p=shed(s,t); vec2 px=stage(p)+vec2((r2-.5)*(5.+14.*a),r3*5.*a)*uPx.x; float q=a/own;
  float I=.85*(1.-q)*(1.-q)*(.25+1.2*r4*r4)*smoothstep(0.,.25,s/life); c.rgb=mix(uHot,uEmber,smoothstep(.1,.9,q))*I; size=.95+.5*r4;
#else
  t-=turn(); float b=splits()?cut():0., from=blooms()?b:0., life=falls()?uBody.w:b+uBody.w*(.70+.34*aRnd.y);
  if(gl_VertexID==0){ /* the burning star itself: a pinprick at the tip */
    vec3 p=where(min(t,life)); float I=(1.-smoothstep(mix(b,life,.55),life*.98,t))*smoothstep(from,from+.10,t)*(uForm.x>.5&&uForm.x<1.5&&t<b?.4:1.); vec2 px=seat(stage(p),I);
    vC=mix(uHot,tint(t,life),smoothstep(.2,1.,t/life))*I*(.30+.75*aRnd.w)*(falls()?.8:front(p))*uTone.x*1.25; gl_PointSize=(1.7+1.1*aRnd.w)*uTone.y*uPx.x/uPx.y*1.3+.4; gl_Position=I>.004?clip(px):vec4(2.,2.,0.,1.); return;
  }
  /* grains: most hug the trail and give it its texture; a third fly loose, live longer and glitter as they die */
  float loose=step(.66,r1), s=from+pow(r0,mix(.95,.72,loose))*(life-from), own=uBody.z*mix(.16+.62*r1,.42+.85*r4,loose)+.16, a=t-s; if(falls()) own=uBody.z*(.45+.75*r4);
  vec3 p=shed(s,t); p+=(vec3(r2,r3,fract(r4*7.31))-.5)*mix(.018,.085+.05*uAir.z,loose)*E(a,2.4)*(falls()?aDir.w*46.:2.); float q=a/own; vec2 px=stage(p);
  float beat=5.+10.*r2, blink=pow(max(0.,.5+.5*sin(uShim*beat+r3*TAU)),6.), late=smoothstep(.22,.80,q)*loose;
  float I=mix(1.,.08+2.6*blink,late*uAir.z)*(1.-smoothstep(.70,1.,q))*(.16+1.9*r4*r4*r4)*(falls()?1.:smoothstep(.0,.16,s-from)*mix(1.,.5,smoothstep(.6,2.2,t)*(1.-smoothstep(.15,.7,s-from))));
  if(uForm.x>.5&&uForm.x<1.5&&s<b) I*=.35;
  vec3 w=tint(s,life); c.rgb=cool(q*mix(.92,.70,loose),w)*1.55+w*blink*late*uAir.z*.55*(1.-q); c.rgb*=I*(falls()?.8:front(p)); size=mix(.62+.55*r4,.70+.80*r4,loose)*mix(1.,.84,q);
#endif
  float seen=1.; px=seat(px,seen); if(a<0.||q>=1.||seen<.004){ gl_Position=vec4(2.,2.,0.,1.); vC=vec3(0.); gl_PointSize=1.; return; }
  vC=c.rgb*uTone.x*seen; float d=size*mix(1.,uTone.y,.35)*uPx.x/uPx.y*1.9; /* grains stay fine even when the trail is thick */ gl_PointSize=max(d,1.5); vC*=min(1.,(d*d)/2.25); gl_Position=clip(px);
}`;
  const FS_SPARK =
    GLSL_HEAD +
    `
in vec3 vC; out vec4 o; void main(){ vec2 q=gl_PointCoord*2.-1.; float r=dot(q,q); o=vec4(vC*max(0.,exp(-r*3.2)-.041),1.); }`;

  /* the opening: a soft swell of light, never a white-out */
  const VS_CORE =
    GLSL_HEAD +
    `
uniform vec4 uCore; uniform vec2 uRes; out vec2 vQ; /* px centre, radius, — */
void main(){ vec2 q=vec2(gl_VertexID&1,(gl_VertexID>>1)&1)*2.-1.; vQ=q; vec2 p=uCore.xy+q*uCore.z; gl_Position=vec4(p.x/uRes.x*2.-1.,1.-p.y/uRes.y*2.,0.,1.); }`;
  const FS_CORE =
    GLSL_HEAD +
    `
in vec2 vQ; out vec4 o; uniform vec3 uCol; void main(){ float r=dot(vQ,vQ), g=max(0.,1.-r); o=vec4(uCol*g*g*g/(1.+r*13.),1.); }`; /* a point of light with a long, thin fall-off, never a disc */
  /* the smoke it leaves: a torn, faint veil lit from inside, drifting off with the wind */
  const FS_HAZE =
    GLSL_HEAD +
    `
in vec2 vQ; out vec4 o; uniform vec3 uCol; uniform sampler2D uNoise; uniform vec3 uSeed; /* offset xy, age */
void main(){ float r=length(vQ); vec2 q=vQ*.16*(1.-uSeed.z*.03)+uSeed.xy; float n=texture(uNoise,q).r*.6+texture(uNoise,q*2.3+.31).g*.4; n=smoothstep(.36,.80,n+.10*(1.-r)); o=vec4(uCol*n*(1.-smoothstep(.15,1.,r)),1.); }`;

  /* ---- glow pyramid and final composite ---- */

  const FS_DOWN =
    GLSL_HEAD +
    `
in vec2 vUv; out vec4 o; uniform sampler2D uTex; uniform vec2 uTexel; uniform float uK;
void main(){ vec3 c=texture(uTex,vUv).rgb*4.; c+=texture(uTex,vUv+uTexel*vec2(1.,1.)).rgb+texture(uTex,vUv+uTexel*vec2(-1.,1.)).rgb+texture(uTex,vUv+uTexel*vec2(1.,-1.)).rgb+texture(uTex,vUv-uTexel).rgb; o=vec4(c*.125*uK,1.); }`;
  const FS_UP =
    GLSL_HEAD +
    `
in vec2 vUv; out vec4 o; uniform sampler2D uTex; uniform vec2 uTexel; uniform float uK;
void main(){ vec2 h=uTexel; vec3 c=texture(uTex,vUv+vec2(-h.x*2.,0.)).rgb+texture(uTex,vUv+vec2(h.x*2.,0.)).rgb+texture(uTex,vUv+vec2(0.,h.y*2.)).rgb+texture(uTex,vUv-vec2(0.,h.y*2.)).rgb;
 c+=2.*(texture(uTex,vUv+h).rgb+texture(uTex,vUv-h).rgb+texture(uTex,vUv+vec2(h.x,-h.y)).rgb+texture(uTex,vUv+vec2(-h.x,h.y)).rgb); o=vec4(c/12.*uK,1.); }`;

  const FS_LIGHT =
    GLSL_HEAD +
    GLSL_MASK +
    `
in vec2 vUv; out vec4 o; uniform sampler2D uFx,uBloom; uniform vec3 uMix; /* core, glow, brightness */
void main(){
  vec3 h=(texture(uFx,vUv).rgb*uMix.x+texture(uBloom,vUv).rgb*uMix.y)*uMix.z;
  vec3 r=1.-exp(-h*1.12); float k=mask(), a=max(r.r,max(r.g,r.b))*k; r*=k;
  /* light is written premultiplied with its own brightness as coverage; anything fainter than one 8-bit step is exactly zero */
  float cut=smoothstep(.0035,.012,a); o=vec4(r*cut,a*cut);
}`;

  /* ---- one-off passes: reflections pulled into columns, region mask, window frame ---- */

  const FS_STREAK =
    GLSL_HEAD +
    `
in vec2 vUv; out vec4 o; uniform sampler2D uTex; uniform vec2 uTexel; uniform float uLen;
void main(){
  vec3 s=vec3(0.); float w=0.; vec2 uv=vUv; /* v grows downwards here, as in the painted canvases */
  for(int i=-10;i<=34;i++){ float f=float(i)/34., k=exp(-abs(f)*(i<0?9.:3.1)); for(int j=-1;j<=1;j++){ float g=j==0?1.:.55; s+=textureLod(uTex,uv+vec2(float(j)*uTexel.x*1.3,-f*uLen),0.).rgb*k*g; w+=k*g; } }
  vec3 soft=texture(uTex,uv).rgb*.30+texture(uTex,uv+vec2(0.,uTexel.y*2.)).rgb*.2+texture(uTex,uv-vec2(0.,uTexel.y*2.)).rgb*.2;
  o=vec4(s/w*6.2+soft*.55,1.);
}`;

  const FS_MASK =
    GLSL_HEAD +
    `
in vec2 vUv; out vec4 o; uniform vec2 uV[64],uRes; uniform int uN,uKind; uniform float uFeather,uTight;
float sd(vec2 p){ float d=dot(p-uV[0],p-uV[0]),s=1.; for(int i=0;i<uN;i++){ int j=i==0?uN-1:i-1; vec2 e=uV[j]-uV[i],w=p-uV[i],b=w-e*clamp(dot(w,e)/max(dot(e,e),1e-6),0.,1.); d=min(d,dot(b,b));
  bvec3 c=bvec3(p.y>=uV[i].y,p.y<uV[j].y,e.x*w.y>e.y*w.x); if(all(c)||all(not(c))) s=-s; } return s*sqrt(d); }
/* feather always eats into the permitted side: excluded pixels and pixels outside an allowed shape stay at zero */
void main(){ vec2 p=vec2(vUv.x,1.-vUv.y)*uRes; float d=sd(p)*(uKind==0?-1.:1.); float m=smoothstep(0.,max(uFeather,1.),d-uTight); o=vec4(m); }`;

  const GLSL_PANES = `
uniform vec4 uPane;   /* frame, bar, sill, corner radius — px */
uniform vec4 uGrid;   /* columns, rows, height share of the top row, — */
uniform vec2 uRes;
/* signed distance to the glass (negative inside a pane), pane-local position 0…1 and index */
float panes(vec2 p,out vec2 q,out vec2 id,out vec2 size){
  vec2 a=vec2(uPane.x), b=uRes-vec2(uPane.x,uPane.x+uPane.z), s=b-a; float bar=uPane.y*.5;
  float cw=s.x/uGrid.x, cx=clamp(floor((p.x-a.x)/cw),0.,uGrid.x-1.);
  float x0=a.x+cx*cw+(cx>0.?bar:0.), x1=a.x+(cx+1.)*cw-(cx<uGrid.x-1.?bar:0.), y0,y1,ry;
  if(uGrid.y<1.5){ y0=a.y; y1=b.y; ry=0.; }
  else { float h0=s.y*uGrid.z, hr=(s.y-h0)/(uGrid.y-1.); if(p.y<a.y+h0){ ry=0.; y0=a.y; y1=a.y+h0-bar; } else { ry=1.+clamp(floor((p.y-a.y-h0)/hr),0.,uGrid.y-2.); y0=a.y+h0+(ry-1.)*hr+bar; y1=a.y+h0+ry*hr-(ry<uGrid.y-1.?bar:0.); } }
  vec2 c=vec2(x0+x1,y0+y1)*.5, h=vec2(x1-x0,y1-y0)*.5, d=abs(p-c)-h+uPane.w; q=(p-vec2(x0,y0))/(h*2.); id=vec2(cx,ry); size=h*2.;
  return length(max(d,0.))+min(max(d.x,d.y),0.)-uPane.w;
}`;

  const FS_PANEMASK =
    GLSL_HEAD +
    GLSL_PANES +
    `
in vec2 vUv; out vec4 o; void main(){ vec2 q,i,s; float d=panes(vec2(vUv.x,1.-vUv.y)*uRes,q,i,s); o=vec4(1.,smoothstep(0.,1.5,-d-.5),0.,1.); }`;

  const FS_PANE =
    GLSL_HEAD +
    GLSL_PANES +
    `
in vec2 vUv; out vec4 o; uniform sampler2D uNoise; uniform float uS;
float h2(vec2 p){ return fract(sin(dot(p,vec2(12.98,78.23)))*43758.5); }
void main(){
  vec2 p=vec2(vUv.x,1.-vUv.y)*uRes,q,id,size; float d=panes(p,q,id,size), inside=(1.-smoothstep(-1.3,1.3,d));
  vec2 n=p/uS; float soft=texture(uNoise,n*1.7).g, fine=texture(uNoise,n*7.).b;
  /* timber: near-black; a little lamplight from the room rises off the sill, a thin cold edge comes from outside */
  bool upright=p.y>uPane.x&&p.y<uRes.y-uPane.x-uPane.z&&(q.x<0.||q.x>1.); float grain=upright?texture(uNoise,vec2(n.x*9.,n.y*.7)).r:texture(uNoise,vec2(n.x*.7,n.y*9.)).r;
  float rise=(uRes.y-p.y)/uS, lx=(p.x-.30*uRes.x)/uS, warm=exp(-lx*lx*3.4)*exp(-rise*7.)*.74;
  vec3 wood=vec3(12.,11.,20.)/255.*(.70+.60*grain)+vec3(78.,50.,27.)/255.*warm*(.40+.85*grain);
  float lip=(1.-smoothstep(uS*.0005,uS*.0085,d))*(1.-inside), below=smoothstep(.985,1.,q.y), left=(1.-smoothstep(.0,.015,q.x));
  wood+=lip*(vec3(34.,38.,66.)/255.*(below*.95+left*.42+.12)+vec3(70.,40.,18.)/255.*warm*.7);
  float ledge=uRes.y-uPane.x*.32-uPane.z*.66, on=smoothstep(ledge,ledge+uS*.003,p.y);
  wood=mix(wood,wood*1.22+vec3(4.,4.,7.)/255.+vec3(56.,37.,20.)/255.*warm*.55*(1.-smoothstep(.35,1.,(p.y-ledge)/(uRes.y-ledge))),on); float rim=(p.y-ledge)/(uS*.0022); wood+=vec3(48.,40.,46.)/255.*exp(-rim*rim)*(.25+warm);
  /* glass: breath in the corners, a small uneven drift caught outside, one lamp and a faint sheen — all local */
  float e=-d/uS, k=h2(id+3.1), k2=h2(id+9.7), top=id.y<.5&&uGrid.y>1.5?1.:0.; vec2 m=q*size/uS, sz=size/uS;
  float corner=exp(-min(m.x,sz.x-m.x)*13.)*exp(-(sz.y-m.y)*7.)+.55*exp(-(sz.y-m.y)*20.)+.16*exp(-e*34.);
  float breath=corner*smoothstep(.24,.80,soft*.62+fine*.38)*.34*smoothstep(.0,.012,e);
  vec4 g=vec4(vec3(112.,120.,162.)/255.*breath,breath);
  float cx=k<.5?m.x:sz.x-m.x, ripple=texture(uNoise,vec2(n.x*1.3+k*5.,.3+k2)).r;
  float mound=(.0025+.0085*ripple+(.012+.030*k2)*exp(-cx*mix(9.,16.,k2)))*mix(1.,.42,top), h=sz.y-m.y;
  float sn=1.-smoothstep(mound-.0028,mound,h); vec3 sc=mix(vec3(48.,54.,92.),vec3(98.,111.,160.),smoothstep(0.,mound,h))/255.*(.88+.24*fine);
  g=mix(g,vec4(sc,1.),sn*.95);
  vec2 slip=(vec2(k,k2)-.5)*vec2(.05,.03); /* panes are never perfectly coplanar, so reflections break at the bars */
  vec2 l=(p-vec2(.800*uRes.x,.520*uRes.y))/uS+slip; float shade=smoothstep(.0,.020,.040-abs(l.x)-max(0.,-l.y-.004)*-.34-max(0.,.020-l.y)*.42)*(1.-smoothstep(.012,.034,abs(l.y))), halo=exp(-dot(l,l)*34.), stem=(1.-smoothstep(.0,.006,abs(l.x)))*smoothstep(.0,.02,l.y-.02)*(1.-smoothstep(.05,.12,l.y));
  vec3 refl=vec3(255.,184.,112.)/255.*(shade*.120+halo*.070+stem*.018);
  float f=fract((p.x+p.y*.5)/uS*.46+slip.x*2.+.10), band=smoothstep(.34,.44,f)*(1.-smoothstep(.47,.62,f))*step(.55,k2+top*.2); refl+=vec3(126.,138.,186.)/255.*band*.026*(1.-smoothstep(.1,.95,q.y));
  g.rgb+=refl*(1.-sn);
  o=mix(vec4(wood,1.),g,inside);
}`;

  const FS_COPY =
    GLSL_HEAD +
    `
in vec2 vUv; out vec4 o; uniform sampler2D uTex; uniform float uK; void main(){ o=texture(uTex,vUv)*uK; }`;

  /* ==================================================================== *
   *  A thin layer over WebGL2 that owns every resource it creates
   * ==================================================================== */

  class Gpu {
    constructor(canvas) {
      const gl = canvas.getContext('webgl2', {
        alpha: true,
        premultipliedAlpha: true,
        antialias: false,
        depth: false,
        stencil: false,
        preserveDrawingBuffer: false
      });
      if (!gl) throw new Error('webgl2');
      this.gl = gl;
      this.owned = new Set();
      this.programs = new Map();
      this.current = null;
      this.parallel = gl.getExtension('KHR_parallel_shader_compile');
      this.hdr = !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'));
      this.blank = this.texture(1, 1, { data: new Uint8Array([255, 255, 255, 255]) });
      this.none = this.texture(1, 1, { data: new Uint8Array([0, 0, 0, 0]) });
      this.vao = this.own('VertexArray', gl.createVertexArray());
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.CULL_FACE);
      gl.enable(gl.BLEND);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    }
    own(type, o) {
      this.owned.add({ type, o });
      return o;
    }
    free(o) {
      if (!o) return;
      if (o.tex) {
        this.free(o.tex);
        this.free(o.fbo);
        return;
      }
      for (const r of this.owned)
        if (r.o === o) {
          this.gl['delete' + r.type](o);
          this.owned.delete(r);
          return;
        }
    }

    /** Start compiling; with the parallel extension nothing blocks until the program is really ready. */
    program(name, vs, fs) {
      const gl = this.gl,
        make = (t, src) => {
          const s = gl.createShader(t);
          gl.shaderSource(s, src);
          gl.compileShader(s);
          return s;
        };
      const v = make(gl.VERTEX_SHADER, vs),
        f = make(gl.FRAGMENT_SHADER, fs),
        p = this.own('Program', gl.createProgram());
      gl.attachShader(p, v);
      gl.attachShader(p, f);
      gl.linkProgram(p);
      this.programs.set(name, { p, v, f, ready: false, u: new Map() });
    }
    ready(name) {
      const gl = this.gl,
        e = this.programs.get(name);
      if (!e) return false;
      if (e.ready) return true;
      if (e.bad) return false;
      if (this.parallel && !gl.getProgramParameter(e.p, this.parallel.COMPLETION_STATUS_KHR)) return false;
      if (!gl.getProgramParameter(e.p, gl.LINK_STATUS)) {
        e.bad = true;
        if (!gl.isContextLost()) this.failed = true;
        if (!gl.isContextLost())
          console.warn(
            '[atmosphere] shader "' + name + '" failed:',
            gl.getShaderInfoLog(e.v) || gl.getShaderInfoLog(e.f) || gl.getProgramInfoLog(e.p)
          );
        return false;
      }
      gl.deleteShader(e.v);
      gl.deleteShader(e.f);
      e.ready = true;
      return true;
    }
    /** Select a program and set its uniforms: numbers, arrays (vec2–4 by length) or textures. */
    use(name, uniforms) {
      const gl = this.gl,
        e = this.programs.get(name);
      if (this.current !== e) {
        gl.useProgram(e.p);
        this.current = e;
      }
      this.unit = 0;
      if (uniforms) this.set(uniforms);
    }
    set(uniforms) {
      const gl = this.gl,
        e = this.current;
      for (const k in uniforms) {
        let l = e.u.get(k);
        if (l === undefined) {
          l = gl.getUniformLocation(e.p, k);
          e.u.set(k, l);
        }
        const v = uniforms[k];
        if (l === null) continue;
        if (typeof v === 'number') {
          if (k === 'uN' || k === 'uKind') gl.uniform1i(l, v);
          else gl.uniform1f(l, v);
        } else if (v instanceof WebGLTexture) {
          gl.activeTexture(gl.TEXTURE0 + this.unit);
          gl.bindTexture(gl.TEXTURE_2D, v);
          gl.uniform1i(l, this.unit++);
        } else if (k === 'uV') gl.uniform2fv(l, v);
        else if (k === 'uFlashP') gl.uniform4fv(l, v);
        else if (k === 'uFlashC') gl.uniform3fv(l, v);
        else if (v.length === 2) gl.uniform2f(l, v[0], v[1]);
        else if (v.length === 3) gl.uniform3f(l, v[0], v[1], v[2]);
        else gl.uniform4f(l, v[0], v[1], v[2], v[3]);
      }
    }

    texture(w, h, o) {
      const gl = this.gl,
        t = this.own('Texture', gl.createTexture());
      o = o || {};
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, t);
      const filter = o.nearest ? gl.NEAREST : gl.LINEAR,
        wrap = o.repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE;
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, o.mips ? gl.LINEAR_MIPMAP_LINEAR : filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
      if (o.canvas) {
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
        gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, o.canvas);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      } else if (o.float) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, w, h, 0, gl.RGBA, gl.FLOAT, o.data);
      else if (o.half) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
      else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, o.data || null);
      if (o.mips) gl.generateMipmap(gl.TEXTURE_2D);
      return t;
    }
    target(w, h, half) {
      const gl = this.gl;
      w = Math.max(1, w | 0);
      h = Math.max(1, h | 0);
      const tex = this.texture(w, h, { half: half && this.hdr }),
        fbo = this.own('Framebuffer', gl.createFramebuffer());
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      return { tex, fbo, w, h };
    }
    into(t, clear) {
      const gl = this.gl;
      gl.bindFramebuffer(gl.FRAMEBUFFER, t ? t.fbo : null);
      gl.viewport(0, 0, t ? t.w : gl.drawingBufferWidth, t ? t.h : gl.drawingBufferHeight);
      if (clear) {
        gl.clearColor(clear[0], clear[1], clear[2], clear[3]);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
    }
    blend(mode) {
      const gl = this.gl;
      if (mode === 'none') {
        gl.disable(gl.BLEND);
        return;
      }
      gl.enable(gl.BLEND);
      gl.blendEquation(gl.FUNC_ADD);
      if (mode === 'add') gl.blendFunc(gl.ONE, gl.ONE);
      else gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    }
    full() {
      this.gl.bindVertexArray(this.vao);
      this.gl.drawArrays(this.gl.TRIANGLES, 0, 3);
    }
    quad() {
      this.gl.bindVertexArray(this.vao);
      this.gl.drawArrays(this.gl.TRIANGLE_STRIP, 0, 4);
    }

    /** Blur `src` into a pyramid and fold it back up: tight light near the source, a faint wide halo. */
    pyramid(src, chain, spread, w, h) {
      this.blend('none');
      let from = { tex: src, w, h };
      for (const t of chain) {
        this.into(t);
        this.use('down', { uTex: from.tex, uTexel: [1 / from.w, 1 / from.h], uK: 1 });
        this.full();
        from = t;
      }
      this.blend('add');
      for (let i = chain.length - 2; i >= 0; i--) {
        const s = chain[i + 1];
        this.into(chain[i]);
        this.use('up', { uTex: s.tex, uTexel: [0.5 / s.w, 0.5 / s.h], uK: spread });
        this.full();
      }
    }
    chain(w, h, levels, half) {
      const c = [];
      for (let i = 0; i < levels && w > 3 && h > 3; i++) {
        w = Math.max(2, Math.ceil(w / 2));
        h = Math.max(2, Math.ceil(h / 2));
        c.push(this.target(w, h, half));
      }
      return c;
    }

    destroy() {
      const gl = this.gl;
      for (const r of this.owned) gl['delete' + r.type](r.o);
      this.owned.clear();
      this.programs.clear();
      this.current = null;
      const x = gl.getExtension('WEBGL_lose_context');
      if (x) x.loseContext(); // hand the context slot back at once
    }
  }

  /** 256² tileable noise: r/g two fBm fields, b fine value noise, a white. */
  function noisePixels(seed) {
    const n = 256,
      out = new Uint8Array(n * n * 4),
      R = Rng(hashSeed(seed, 'tile'));
    const field = (base, oct) => {
      const v = new Float32Array(n * n);
      let amp = 0.5;
      for (let o = 0; o < oct; o++) {
        const c = base << o,
          g = new Float32Array(c * c);
        for (let i = 0; i < g.length; i++) g[i] = R();
        for (let j = 0; j < n; j++)
          for (let i = 0; i < n; i++) {
            const u = (i / n) * c,
              w = (j / n) * c,
              a = u | 0,
              b = w | 0,
              f = u - a,
              h = w - b,
              fu = f * f * (3 - 2 * f),
              fh = h * h * (3 - 2 * h),
              a1 = (a + 1) % c,
              b1 = (b + 1) % c;
            v[j * n + i] += amp * lerp(lerp(g[b * c + a], g[b * c + a1], fu), lerp(g[b1 * c + a], g[b1 * c + a1], fu), fh);
          }
        amp *= 0.5;
      }
      let lo = 9,
        hi = -9;
      for (const x of v) {
        if (x < lo) lo = x;
        if (x > hi) hi = x;
      }
      return v.map((x) => (x - lo) / (hi - lo));
    };
    const a = field(4, 5),
      b = field(5, 5),
      c = field(32, 2);
    for (let i = 0; i < n * n; i++) {
      out[i * 4] = a[i] * 255;
      out[i * 4 + 1] = b[i] * 255;
      out[i * 4 + 2] = c[i] * 255;
      out[i * 4 + 3] = R() * 255;
    }
    return out;
  }

  /* ==================================================================== *
   *  Fireworks: varieties, colours, choreography
   * ==================================================================== */

  const SPLIT = 1,
    BLOOMS = 2,
    FALLS = 3,
    JET = 4; // see "Forms" above the shell shaders

  /* times in seconds, lengths in shell radii */
  const VARIETIES = {
    //         stars  sparks life  drag  fall  trail  shell  inner  clumps clump  thick  gain  twinkle grain
    willow: {
      stars: 200,
      sparks: 44,
      life: 3.5,
      drag: 1.22,
      fall: 0.3,
      trail: 2.5,
      shell: 0.085,
      inner: 0.15,
      clumps: 34,
      clump: 0.6,
      thick: 0.92,
      gain: 1.0,
      twinkle: 0.9,
      grain: 0.85
    },
    brocade: {
      stars: 200,
      sparks: 40,
      life: 2.7,
      drag: 1.7,
      fall: 0.22,
      trail: 1.55,
      shell: 0.075,
      inner: 0.1,
      clumps: 40,
      clump: 0.5,
      thick: 0.9,
      gain: 1.0,
      twinkle: 1.0,
      grain: 1.0
    },
    chrysanthemum: {
      stars: 200,
      sparks: 26,
      life: 2.1,
      drag: 2.0,
      fall: 0.18,
      trail: 1.05,
      shell: 0.06,
      inner: 0.2,
      clumps: 36,
      clump: 0.45,
      thick: 0.94,
      gain: 1.12,
      twinkle: 0.55,
      grain: 0.6
    },
    palm: {
      stars: 84,
      sparks: 56,
      life: 2.6,
      drag: 1.32,
      fall: 0.29,
      trail: 2.1,
      shell: 0.09,
      inner: 0.06,
      clumps: 26,
      clump: 0.66,
      thick: 1.3,
      gain: 1.12,
      twinkle: 0.85,
      grain: 1.0
    },
    whisper: {
      stars: 90,
      sparks: 16,
      life: 1.7,
      drag: 2.0,
      fall: 0.18,
      trail: 0.9,
      shell: 0.08,
      inner: 0.14,
      clumps: 20,
      clump: 0.5,
      thick: 0.74,
      gain: 0.66,
      twinkle: 0.6,
      grain: 0.7
    },
    fountain: {
      stars: 48,
      sparks: 40,
      life: 1.5,
      drag: 1.5,
      fall: 0.62,
      trail: 0.85,
      shell: 0.26,
      inner: 0.3,
      clumps: 9,
      clump: 0.6,
      thick: 0.9,
      gain: 0.85,
      twinkle: 0.8,
      grain: 0.9,
      cone: 0.42
    },
    /* the crown of gilt that closes a show: a full sphere that will not let go of the sky */
    kamuro: {
      stars: 200,
      sparks: 58,
      life: 5.4,
      drag: 1.5,
      fall: 0.25,
      trail: 3.7,
      cool: 1.9,
      shell: 0.07,
      inner: 0.12,
      clumps: 46,
      clump: 0.5,
      thick: 0.84,
      gain: 1.02,
      twinkle: 1.3,
      grain: 0.95
    },
    /* a chrysanthemum with a second, smaller one at its heart */
    heart: {
      stars: 200,
      sparks: 24,
      life: 2.2,
      drag: 2.0,
      fall: 0.17,
      trail: 1.0,
      shell: 0.045,
      inner: 0,
      clumps: 40,
      clump: 0.4,
      thick: 0.96,
      gain: 1.1,
      twinkle: 0.6,
      grain: 0.6,
      heart: 0.3
    },
    /* a ball of one colour inside a tilted hoop of another */
    saturn: {
      stars: 200,
      sparks: 20,
      life: 2.4,
      drag: 2.0,
      fall: 0.15,
      trail: 0.85,
      shell: 0.05,
      inner: 0,
      clumps: 30,
      clump: 0.35,
      thick: 1.0,
      gain: 1.12,
      twinkle: 0.6,
      grain: 0.55,
      ring: 0.46
    },
    crossette: {
      stars: 144,
      sparks: 22,
      life: 1.05,
      drag: 1.7,
      fall: 0.22,
      trail: 0.85,
      shell: 0.05,
      thick: 1.12,
      gain: 1.15,
      twinkle: 0.5,
      grain: 0.5,
      form: SPLIT,
      split: 0.72,
      reach: 0.36,
      drag2: 2.7
    },
    thousand: {
      stars: 192,
      sparks: 16,
      life: 1.15,
      drag: 2.1,
      fall: 0.18,
      trail: 0.55,
      shell: 0.05,
      thick: 0.92,
      gain: 1.3,
      twinkle: 0.9,
      grain: 0.4,
      form: BLOOMS,
      split: 0.8,
      reach: 0.235,
      drag2: 3.4,
      balls: 16
    },
    /* a soft break and heavy stars: it hardly opens, it pours */
    horsetail: {
      stars: 110,
      sparks: 60,
      life: 3.3,
      drag: 1.15,
      fall: 0.86,
      trail: 2.3,
      shell: 0.16,
      inner: 0.2,
      clumps: 16,
      clump: 0.6,
      thick: 0.95,
      gain: 1.0,
      twinkle: 1.2,
      grain: 1.0,
      lift: 0.62,
      girth: 0.62
    },
    /* on the water */
    jet: {
      stars: 130,
      sparks: 26,
      life: 1.25,
      drag: 1.5,
      fall: 0.95,
      trail: 0.62,
      shell: 0.12,
      thick: 0.86,
      gain: 0.95,
      twinkle: 0.9,
      grain: 0.9,
      cone: 0.2,
      form: JET,
      split: 2.6
    },
    fan: {
      stars: 63,
      sparks: 48,
      life: 1.5,
      drag: 1.25,
      fall: 0.62,
      trail: 1.15,
      shell: 0.03,
      thick: 1.15,
      gain: 1.05,
      twinkle: 0.9,
      grain: 0.85,
      form: JET,
      split: 0.8,
      comets: 7,
      open: 0.66
    },
    falls: {
      stars: 200,
      sparks: 46,
      life: 5.2,
      drag: 1.0,
      fall: 15,
      trail: 2.7,
      cool: 1.15,
      thick: 0.95,
      gain: 0.9,
      twinkle: 0.7,
      grain: 0.75,
      form: FALLS,
      split: 1.5
    }
  };

  /* light, not paint: values above 1 are brighter than the screen and roll off in the composite */
  const TINTS = {
    champagne: { hot: [3.2, 2.72, 2.05], warm: [1.8, 1.24, 0.62], ember: [1.15, 0.4, 0.11] },
    honey: { hot: [3.2, 2.5, 1.55], warm: [1.95, 1.08, 0.36], ember: [1.15, 0.33, 0.07] },
    rose: { hot: [3.2, 2.62, 2.45], warm: [2.0, 1.06, 0.95], ember: [1.2, 0.42, 0.33] },
    silver: { hot: [2.7, 2.8, 3.1], warm: [1.12, 1.24, 1.52], ember: [0.86, 0.58, 0.46] },
    frost: { hot: [2.4, 2.75, 3.2], warm: [0.76, 1.08, 1.66], ember: [0.44, 0.48, 0.82] },
    coral: { hot: [3.1, 2.3, 1.75], warm: [1.95, 0.78, 0.42], ember: [1.05, 0.24, 0.08] },
    lilac: { hot: [2.9, 2.6, 3.2], warm: [1.42, 0.92, 1.86], ember: [0.86, 0.32, 0.62] },
    lagoon: { hot: [2.5, 3.0, 3.0], warm: [0.52, 1.36, 1.42], ember: [0.24, 0.6, 0.72] },
    wine: { hot: [3.2, 2.35, 2.2], warm: [2.0, 0.56, 0.62], ember: [1.1, 0.2, 0.17] }
  };
  /* `gala`: one pair of colours for each movement of a finale. Two at a time stay clean; more turn to confetti. */
  const PALETTES = {
    champagne: {
      main: 'champagne',
      second: 'honey',
      accents: ['rose', 'silver'],
      gala: [
        ['rose', 'silver'],
        ['lilac', 'champagne'],
        ['lagoon', 'silver'],
        ['coral', 'champagne']
      ]
    },
    honey: {
      main: 'honey',
      second: 'champagne',
      accents: ['champagne', 'coral'],
      gala: [
        ['coral', 'champagne'],
        ['honey', 'silver'],
        ['wine', 'honey'],
        ['lagoon', 'champagne']
      ]
    },
    rose: {
      main: 'rose',
      second: 'champagne',
      accents: ['champagne', 'silver'],
      gala: [
        ['rose', 'silver'],
        ['wine', 'champagne'],
        ['lilac', 'rose'],
        ['frost', 'rose']
      ]
    },
    silver: {
      main: 'silver',
      second: 'frost',
      accents: ['frost', 'champagne'],
      gala: [
        ['frost', 'silver'],
        ['lilac', 'silver'],
        ['lagoon', 'silver'],
        ['champagne', 'silver']
      ]
    }
  };

  function parseHex(v) {
    const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(v).trim());
    if (!m) return null;
    const h = m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1];
    return [0, 2, 4].map((i) => parseInt(h.substr(i, 2), 16) / 255);
  }
  /** A tint name, '#rrggbb', or {hot, warm, ember} → tint. Any colour still opens warm-white and dies as an ember. */
  function tintOf(v, fallback) {
    if (v && typeof v === 'object' && v.hot && v.warm && v.ember) return v;
    if (TINTS[v]) return TINTS[v];
    const c = v && parseHex(v);
    if (!c) return TINTS[fallback] || TINTS.champagne;
    const l = c.map((x) => Math.pow(x, 1.9)),
      peak = Math.max(0.05, l[0], l[1], l[2]),
      n = l.map((x) => x / peak);
    return {
      hot: n.map((x) => lerp(x, 1, 0.68) * 3),
      warm: n.map((x) => x * 1.8),
      ember: mix3(
        n.map((x) => x * 0.7),
        [0.9, 0.24, 0.07],
        0.55
      )
    };
  }

  /** The same light with its hue turned (in turns), its saturation and its brightness scaled. */
  function shade(c, turn, sat, gain) {
    const v = Math.max(c[0], c[1], c[2]),
      d = v - Math.min(c[0], c[1], c[2]);
    if (!d) return c.map((x) => x * gain);
    const h = v === c[0] ? (c[1] - c[2]) / d : v === c[1] ? 2 + (c[2] - c[0]) / d : 4 + (c[0] - c[1]) / d,
      q = Math.min(1, (d / v) * sat);
    return [5, 3, 1].map((n) => {
      const k = (((n + h + turn * 6) % 6) + 6) % 6;
      return v * gain * (1 - q * clamp01(Math.min(k, 4 - k)));
    });
  }
  /** A near relative of a tint, so that one chosen colour never looks stamped out. Pale colours may wander further. */
  function kin(tint, R, much) {
    const w = tint.warm,
      peak = Math.max(w[0], w[1], w[2]),
      sat = peak ? (peak - Math.min(w[0], w[1], w[2])) / peak : 0,
      turn = R.range(-1, 1) * lerp(0.08, 0.04, sat) * much,
      deep = 1 + R.range(-0.3, 0.25) * much,
      gain = 1 + R.range(-0.24, 0.2) * much;
    return { hot: shade(tint.hot, turn, deep, 1), warm: shade(w, turn, deep, gain), ember: shade(tint.ember, turn * 0.5, 1, gain) };
  }

  /* ---- the river as a stage ---- */

  /**
   * Where things can stand on the water, in stage units: [x, y at the top, y of the water, stage units per metre].
   * `falls` hangs lances along the outer bank of the bend, `barge` moors a boat along the middle of the river.
   */
  function Moorings(seed) {
    const W = World(seed),
      raw = [],
      falls = [],
      HIGH = 21,
      OUT = 7,
      at = (z) => (FOCAL * (W.left(z) + OUT)) / z;
    let run = 0,
      px = at(212),
      py = (FOCAL * CAM) / 212;
    for (let z = 212; z < 700; z *= 1.004) {
      const u = FOCAL / z,
        x = at(z),
        y = CAM * u;
      run += Math.hypot(x - px, y - py) + 0.0002;
      px = x;
      py = y;
      raw.push([run, x, y - HIGH * u, y, u]);
    }
    for (let i = 0, k = 0; i < 400; i++) {
      const want = ((i + 0.5) / 400) * run;
      while (k < raw.length - 1 && raw[k][0] < want) k++;
      falls.push(raw[k].slice(1));
    }
    return {
      falls,
      barge(p) {
        const z = 214 * Math.pow(430 / 214, p),
          q = lerp(0.24, 0.8, p),
          u = FOCAL / z;
        return { X: lerp(W.left(z), W.right(z), q) * u, Y: CAM * u, u, deep: 1 - Math.exp(-(z - 80) / 620) };
      }
    };
  }

  /* ---- the stars of a shell ---- */

  const MAX_STARS = 200,
    SLOTS = 48,
    FLOATS = 8;

  /** Directions gather in loose clusters and speeds differ, so no two rays line up like spokes. */
  function fillStars(out, v, seed, n, line) {
    const R = Rng(seed),
      unit = () => {
        const z = R() * 2 - 1,
          a = R() * TAU,
          r = Math.sqrt(1 - z * z);
        return [r * Math.cos(a), z, r * Math.sin(a)];
      };
    const put = (i, d, s, a, b, c, e) => {
      const o = i * FLOATS;
      out[o] = d[0];
      out[o + 1] = d[1];
      out[o + 2] = d[2];
      out[o + 3] = s;
      out[o + 4] = a;
      out[o + 5] = b;
      out[o + 6] = c;
      out[o + 7] = e;
    };
    const past = [],
      apart = () => {
        let best = null,
          far = -1;
        for (let k = 0; k < 7; k++) {
          const d = unit();
          let near = 9;
          for (const p of past) near = Math.min(near, Math.hypot(d[0] - p[0], d[1] - p[1], d[2] - p[2]));
          if (near > far) {
            far = near;
            best = d;
          }
        }
        past.push(best);
        return best;
      };

    if (v.form === FALLS) {
      // each lance knows its own place on the line; `line` runs from bank to bank
      const [a, b] = line.part,
        order = line.order;
      for (let i = 0; i < n; i++) {
        const p = lerp(a, b, (i + R()) / n),
          q = line.falls[clamp((p * line.falls.length) | 0, 0, line.falls.length - 1)],
          sag = q[3] * R.range(-0.35, 0.35);
        put(
          i,
          [q[0], q[1] + sag, q[2]],
          q[3],
          clamp01((order ? (order > 0 ? p : 1 - p) : Math.abs(2 * p - 1)) + R.range(-0.03, 0.03)),
          R(),
          R(),
          R()
        );
      }
      return;
    }
    if (v.form === SPLIT) {
      for (let i = 0; i < n; i += 4) {
        const d = apart(),
          s = 0.74 + R.gauss() * 0.13,
          a = R();
        for (let k = 0; k < 4; k++) put(i + k, d, s, a, R(), R(), 0.4 + 0.6 * R());
      }
      return;
    }
    if (v.form === BLOOMS) {
      const per = Math.floor(n / v.balls);
      for (let i = 0; i < v.balls; i++) {
        const d = apart(),
          s = 0.36 + 0.62 * Math.sqrt(R()),
          a = R();
        for (let k = 0; k < per; k++) put(i * per + k, d, s, a, R(), R(), R());
      }
      return;
    }
    if (v.comets) {
      // a hand of comets, opened flat; each is a tight handful of stars
      const per = Math.floor(n / v.comets),
        way = R() < 0.5 ? 1 : -1,
        lean = R.range(-0.05, 0.05);
      for (let i = 0; i < v.comets; i++) {
        const q = (i / (v.comets - 1)) * 2 - 1,
          turn = line === 'together' ? Math.abs(q) * 0.25 : (q * way + 1) / 2,
          len = R.range(0.92, 1.06);
        for (let k = 0; k < per; k++) {
          const a = q * v.open + lean + R.gauss() * 0.014,
            z = R.gauss() * 0.1;
          put(i * per + k, [Math.sin(a), -Math.cos(a), z], len * (1 - 0.07 * R()), clamp01(turn + R() * 0.05), R(), R(), R());
        }
      }
      return;
    }

    const axes = [];
    for (let i = 0; i < v.clumps; i++) axes.push({ d: unit(), s: R.gauss() * 0.07 });
    const lop = unit(),
      lean = R.range(0.02, 0.09),
      roll = R.range(-0.62, 0.62),
      nod = R.range(0.3, 0.52) * (R() < 0.5 ? -1 : 1),
      gap = R() * TAU;
    for (let i = 0; i < n; i++) {
      let d = unit(),
        s = 1,
        short = -2;
      if (v.clumps && R() < v.clump) {
        const a = R.pick(axes),
          k = 0.2 + 0.14 * R();
        d = [a.d[0] + R.gauss() * k, a.d[1] + R.gauss() * k, a.d[2] + R.gauss() * k];
        s += a.s;
      }
      const l = Math.hypot(d[0], d[1], d[2]) || 1;
      d = [d[0] / l, d[1] / l, d[2] / l];
      s += R.gauss() * v.shell + lean * (d[0] * lop[0] + d[1] * lop[1] + d[2] * lop[2]);
      if (v.inner && R() < v.inner) s *= R.range(0.34, 0.82);
      if (v.heart && i < n * v.heart) s = 0.4 + R.gauss() * 0.035; // the small flower inside
      if (v.ring) {
        if (i >= n * v.ring) s = 0.47 + R.gauss() * 0.04;
        else {
          // a hoop seen aslant, thinner in places
          let a = R() * TAU;
          if (Math.cos(a - gap) > 0.55 && R() < 0.5) a = R() * TAU;
          const c = Math.cos(a),
            q = Math.sin(a),
            y = q * Math.sin(nod),
            z = q * Math.cos(nod);
          d = [c * Math.cos(roll) - y * Math.sin(roll), c * Math.sin(roll) + y * Math.cos(roll) + R.gauss() * 0.02, z];
          s = 1.04 + R.gauss() * 0.022;
          short = R.range(-1.0, -0.72); // a short tail keeps the hoop a line
        }
      }
      if (v.lift) {
        d = [d[0] * v.girth, -v.lift + 0.42 * d[1], d[2] * v.girth];
        s = R.range(0.5, 1.05);
      }
      if (v.cone) {
        const a = R() * TAU,
          t = v.cone * Math.sqrt(R());
        d = [Math.sin(t) * Math.cos(a), -Math.cos(t), Math.sin(t) * Math.sin(a)];
        s = v.form === JET ? 1.08 - 0.5 * R() * R() - 0.5 * t : R.range(0.55, 1.7);
      }
      put(i, d, s, R(), R(), short > -2 ? short : R(), short > -2 ? 0.5 + 0.5 * R() : R());
    }
  }

  /**
   * Every live shell. Nothing here is integrated: a shell is a birth time, a few constants and a block of
   * star directions already on the GPU. The pool is fixed, so memory does not grow however long it runs.
   */
  class Fireworks {
    constructor(gpu) {
      this.gpu = gpu;
      this.live = [];
      this.queue = [];
      this.free = [];
      this.scratch = new Float32Array(MAX_STARS * FLOATS);
      for (let i = 0; i < SLOTS; i++) this.free.push(i);
      if (!gpu) return;
      const gl = gpu.gl;
      this.buffer = gpu.own('Buffer', gl.createBuffer());
      this.vaos = [];
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
      gl.bufferData(gl.ARRAY_BUFFER, SLOTS * MAX_STARS * FLOATS * 4, gl.DYNAMIC_DRAW);
      for (let i = 0; i < SLOTS; i++) {
        const a = gpu.own('VertexArray', gl.createVertexArray());
        gl.bindVertexArray(a);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
        for (let k = 0; k < 2; k++) {
          gl.enableVertexAttribArray(k);
          gl.vertexAttribPointer(k, 4, gl.FLOAT, false, FLOATS * 4, i * MAX_STARS * FLOATS * 4 + k * 16);
          gl.vertexAttribDivisor(k, 1);
        }
        this.vaos.push(a);
      }
      gl.bindVertexArray(null);
    }
    clear() {
      for (const s of this.live) this.free.push(s.slot);
      this.live.length = 0;
      this.queue.length = 0;
    }
    /**
     * specs: { at, x, y (0–1), r (share of the short side), variety, tint, second, rise, seed, gain, depth, … } — `at` in world seconds.
     * On the river instead: { barge (0–1 along the moorings), h (metres), … } or { line: { part, order } } for the falls.
     */
    schedule(specs) {
      for (const s of specs) this.queue.push(s);
      this.queue.sort((a, b) => a.at - b.at);
    }
    get count() {
      let n = 0;
      for (const s of this.live) n += s.n * (s.sparks + 1);
      return n;
    }
    get busy() {
      return this.live.length > 0 || this.queue.length > 0;
    }

    ignite(spec, budget) {
      if (!this.free.length) {
        const old = this.live.shift();
        this.free.push(old.slot);
      }
      const v = VARIETIES[spec.variety] || VARIETIES.willow,
        slot = this.free.pop(),
        room = Math.max(0, budget - this.count),
        group = v.form === SPLIT ? 4 : v.form === BLOOMS ? v.balls : v.comets || 1;
      const n = Math.max(group, Math.floor(clamp(v.stars * (spec.fill || 1), 8, MAX_STARS) / group) * group),
        far = spec.depth || 0,
        want = Math.round(v.sparks * (spec.density === undefined ? 1 : clamp(spec.density, 0.25, 1.6)) * lerp(1, 0.6, far));
      const sparks = clamp(Math.min(want, Math.floor((room * 0.5) / n) - 1), 2, 64),
        life = spec.life || v.life,
        pour = spec.pour !== undefined ? spec.pour : v.split || 0;
      fillStars(this.scratch, v, spec.seed >>> 0, n, spec.line);
      if (this.gpu) {
        const gl = this.gpu.gl;
        gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
        gl.bufferSubData(gl.ARRAY_BUFFER, slot * MAX_STARS * FLOATS * 4, this.scratch, 0, n * FLOATS);
      }
      const r = Rng(hashSeed(spec.seed, 'body')),
        hue = Rng(hashSeed(spec.seed, 'hue')),
        vary = v.form === FALLS ? 0 : spec.vary === undefined ? 1 : spec.vary, // the two halves of the falls have to match
        tint = kin(tintOf(spec.tint), hue, vary),
        two = spec.second !== undefined ? kin(tintOf(spec.second), hue, vary).warm : vary ? kin(tint, hue, vary * 0.7).warm : null,
        turn = spec.second === undefined ? 0.42 : v.heart ? -0.56 : v.ring ? -0.76 : v.form === BLOOMS ? -0.72 : spec.turn || 0.42;
      this.live.push({
        slot,
        v,
        spec,
        n,
        sparks,
        life,
        tint,
        born: spec.at,
        rise: spec.rise || 0,
        far,
        wind: spec.wind || 0,
        key: r(),
        sway: r.range(-1, 1),
        stars: this.gpu ? null : this.scratch.slice(0, n * FLOATS),
        form: [v.form || 0, pour, v.reach || 0, v.drag2 || 1],
        shift: two ? [two[0], two[1], two[2], turn] : [0, 0, 0, 0],
        seg: far > 0.5 || spec.r < 0.1 ? 16 : SEG,
        main: life + pour,
        pose: v.form === FALLS ? pour + 2.6 : v.form === JET ? pour * 0.6 + life * 0.4 : (v.form ? pour : 0) + life * 0.38,
        end: pour * 1.25 + life * 1.04 + v.trail * 1.45 + 0.4
      });
    }
    /** Move the queue and the living list along to world time `now`. `settle` has the last word on where a shell goes. */
    step(now, budget, wind, settle) {
      while (this.queue.length && this.queue[0].at <= now) {
        const s = this.queue.shift();
        if (s.wind === undefined) s.wind = wind;
        if (settle(s) !== false) this.ignite(s, budget);
      }
      for (let i = this.live.length - 1; i >= 0; i--) {
        const s = this.live[i];
        if (now - s.born - s.rise > s.end) {
          this.free.push(s.slot);
          this.live.splice(i, 1);
        }
      }
    }
  }

  /** How brightly a shell lights its surroundings, by age: a soft swell, then a long exhale. Jets and falls burn steadily. */
  function shellLight(t, s) {
    if (t <= 0) return 0;
    const f = s.v.form;
    if (f >= FALLS)
      return smooth(0, f === FALLS ? s.form[1] + 0.8 : 0.5, t) * (1 - smooth(s.main * 0.86, s.main + s.v.trail * 0.7, t));
    if (f === BLOOMS) {
      t -= s.form[1] * 0.85;
      if (t <= 0) return 0.06;
    }
    return smooth(0, 0.16, t) * Math.exp(-t * (1.5 / s.life)) * (1 - smooth(s.life * 0.8, s.life * 1.25, t));
  }
  /* ==================================================================== *
   *  Choreography: lists of specs relative to t = 0
   * ==================================================================== */

  const SCORE = {
    /** One round for the open sky. Variety comes from six small scores rather than pure chance. */
    panorama(R, pal, k, n) {
      const bag = Rng((n / 6) | 0),
        order = [0, 1, 2, 3, 4, 5]
          .map((v) => [bag(), v])
          .sort((p, q) => p[0] - q[0])
          .map((v) => v[1]); // every score once before any repeats
      const flip = (n & 1) === (R() < 0.8 ? 0 : 1),
        X = (x) => (flip ? 1 - x : x),
        a = R.pick(pal.accents),
        b = pal.accents[(pal.accents.indexOf(a) + 1) % pal.accents.length],
        j = (v) => v + R.range(-0.025, 0.025);
      const S = (t, x, y, r, variety, tint, o) =>
        Object.assign(
          { at: t, x: j(X(x)), y: j(y), r: r * k, variety, tint, rise: 1.15 + 0.5 * (1 - y), seed: (R() * 4294967296) >>> 0 },
          o
        );
      const far = { depth: 0.85, gain: 0.62 };
      switch (order[n % 6]) {
        case 0:
          return [S(0, 0.62, 0.27, 0.285, 'willow', pal.main)];
        case 1:
          return [
            S(0, 0.36, 0.27, 0.25, 'willow', pal.main),
            S(1.5, 0.8, 0.41, 0.085, 'whisper', a, far),
            S(2.5, 0.72, 0.36, 0.07, 'whisper', b, far)
          ];
        case 2:
          return [S(0, 0.3, 0.34, 0.15, 'chrysanthemum', a), S(1.25, 0.63, 0.24, 0.225, 'willow', pal.main)];
        case 3:
          return [
            S(0, 0.22, 0.42, 0.08, 'whisper', b, far),
            S(0.8, 0.4, 0.33, 0.135, 'chrysanthemum', a, { depth: 0.35 }),
            S(1.8, 0.66, 0.25, 0.225, 'brocade', pal.main)
          ];
        case 4:
          return [S(0, 0.66, 0.28, 0.205, 'palm', b), S(1.6, 0.34, 0.31, 0.2, 'willow', pal.main)];
        default:
          return [
            S(0, 0.5, 0.26, 0.24, 'brocade', pal.main),
            S(1.9, 0.18, 0.4, 0.08, 'whisper', a, far),
            S(2.3, 0.85, 0.38, 0.09, 'whisper', a, far)
          ];
      }
    },
    /** Seen through a window: one small bloom, a long wait. */
    window(R, pal, k) {
      const one = (t, x, y, r) => ({
        at: t,
        x,
        y,
        r: r * k,
        variety: R() < 0.55 ? 'whisper' : 'brocade',
        tint: R() < 0.66 ? pal.main : R.pick(pal.accents),
        rise: 1.5,
        gain: 0.58,
        depth: 0.7,
        density: 0.7,
        seed: (R() * 4294967296) >>> 0
      });
      const x = R.range(0.2, 0.8),
        out = [one(0, x, R.range(0.32, 0.46), R.range(0.07, 0.11))];
      if (R() < 0.35)
        out.push(
          one(
            R.range(1.4, 2.6),
            clamp(x + (x > 0.5 ? -1 : 1) * R.range(0.12, 0.3), 0.12, 0.88),
            R.range(0.38, 0.48),
            R.range(0.05, 0.075)
          )
        );
      return out;
    }
  };

  /**
   * The finale, built the way shows are: contrast rather than quantity. Tight round breaks wind the tension up and
   * willows let it go; one pair of colours at a time; the water, the middle air and the high sky each get their turn;
   * a dark breath comes before the crown. The movements in between are dealt from a shuffled bag, so two finales
   * in a row share none of them.
   *
   *   call → movement × n → breath → gather → crown
   */
  const MOVEMENTS = ['tide', 'crossing', 'garden', 'planets', 'arch', 'palms', 'curtain', 'solo'];
  const FINALE_MS = 37000,
    CROWN = 11.4;

  /** o: { ms: how long it may run, deal: (count) => names of movements, calm: reduced motion } → { specs, marks, seconds } */
  function finaleScore(R, pal, k, o) {
    const specs = [],
      marks = [],
      seed = () => (R() * 4294967296) >>> 0,
      j = (v, a) => v + R.range(-a, a);
    let T = 0,
      flip = R() < 0.5;
    const X = (x) => (flip ? 1 - x : x);
    /* t is the moment of bloom: a shell leaves the ground `rise` earlier */
    const sky = (t, x, y, r, variety, tint, q) => {
      const rise = (q && q.rise) || 0.85 + 0.75 * clamp01(0.75 - y);
      specs.push(
        Object.assign(
          {
            at: T + t - rise,
            x: j(X(x), 0.016),
            y: j(y, 0.014),
            r: r * k * R.range(0.95, 1.06),
            variety,
            tint,
            rise,
            seed: seed(),
            share: r / 0.3
          },
          q
        )
      );
    };
    const river = (t, p, h, variety, tint, q) =>
      specs.push(Object.assign({ at: T + t, barge: p, h: h * R.range(0.94, 1.06), variety, tint, rise: 0, seed: seed() }, q));
    const far = (q) => Object.assign({ depth: 0.7, gain: 0.8 }, q);

    const ACT = {
      /* two voices across a dark sky */
      call(a, b) {
        const way = (R() * 3) | 0;
        if (way === 0) {
          sky(1.2, 0.27, 0.37, 0.1, 'whisper', b, far());
          sky(2.0, 0.73, 0.35, 0.11, 'whisper', b, far());
          sky(3.1, 0.44, 0.26, 0.205, 'heart', a, { second: b });
          return 3.9;
        }
        if (way === 1) {
          sky(1.3, 0.31, 0.31, 0.185, 'chrysanthemum', a);
          sky(2.6, 0.68, 0.26, 0.205, 'chrysanthemum', b);
          return 3.6;
        }
        sky(1.2, 0.5, 0.36, 0.1, 'whisper', b, far());
        sky(2.1, 0.23, 0.33, 0.13, 'whisper', a, far({ gain: 0.95 }));
        sky(2.2, 0.77, 0.33, 0.13, 'whisper', a, far({ gain: 0.95 }));
        sky(3.1, 0.5, 0.25, 0.21, 'heart', a, { second: b });
        return 3.9;
      },
      /* the river lights up, then opens its hands */
      tide(a, b) {
        const way = (R() * 3) | 0,
          n = 7;
        for (let i = 0; i < n; i++) {
          const p = i / (n - 1),
            w = way === 0 ? p : way === 1 ? 1 - p : Math.abs(p - 0.5) * 2;
          river(0.1 + w * 1.2, p, 70 - 16 * Math.abs(p - 0.5), 'jet', pal.main, { pour: 3.4 - w * 0.6 });
        }
        const hands = way === 1 ? [0.86, 0.5, 0.14] : [0.14, 0.5, 0.86];
        hands.forEach((p, i) => river(1.6 + i * 0.55, p, 124, 'fan', i & 1 ? b : a, { pour: 0.75 }));
        [0.3, 0.7].forEach((p) => river(3.7, p, 128, 'fan', a, { pour: 0.3, line: 'together' }));
        sky(2.3, 0.22, 0.31, 0.15, 'whisper', b, far());
        sky(3.0, 0.8, 0.3, 0.15, 'whisper', b, far());
        sky(4.1, 0.52, 0.24, 0.215, 'brocade', pal.main);
        return 4.9;
      },
      /* every star divides in four, and the pieces cross */
      crossing(a, b) {
        [
          [0.9, 0.24, 0.33, 0.185, b],
          [1.3, 0.75, 0.31, 0.19, b],
          [1.95, 0.49, 0.24, 0.235, a],
          [2.7, 0.13, 0.35, 0.145, a],
          [2.8, 0.87, 0.34, 0.145, a],
          [3.35, 0.34, 0.27, 0.19, b],
          [3.5, 0.66, 0.26, 0.19, b]
        ].forEach((q) => sky(q[0], q[1], q[2], q[3], 'crossette', q[4]));
        river(0.7, 0.2, 86, 'fountain', b, { gain: 0.8 });
        river(1.8, 0.75, 86, 'fountain', a, { gain: 0.8 });
        return 4.1;
      },
      /* a dark break, and a beat later a bed of small flowers in two colours */
      garden(a, b) {
        [
          [0.7, 0.29, 0.29, 0.255],
          [1.65, 0.71, 0.27, 0.265],
          [2.65, 0.49, 0.31, 0.215]
        ].forEach((q, i) => {
          const at = [j(q[1], 0.02), j(q[2], 0.015)],
            c = i & 1 ? [b, a] : [a, b];
          c.forEach((tint, n) => sky(q[0] + n * 0.12, at[0], at[1], q[3] * (n ? 0.86 : 1), 'thousand', tint, { rise: 1.15 }));
        });
        return 4.5;
      },
      planets(a, b) {
        sky(1.0, 0.28, 0.31, 0.205, 'saturn', a, { second: b });
        sky(1.8, 0.71, 0.27, 0.23, 'saturn', b, { second: a });
        sky(2.55, 0.49, 0.36, 0.115, 'saturn', a, far({ second: b, fill: 0.7 }));
        sky(3.0, 0.12, 0.27, 0.1, 'whisper', b, far());
        sky(3.2, 0.9, 0.33, 0.11, 'saturn', a, far({ second: b, fill: 0.6 }));
        return 3.9;
      },
      /* an arch of flowers that change colour halfway, laid from one side to the other or from both ends in */
      arch(a, b) {
        const both = R() < 0.5;
        [
          [0.13, 0.35, 0.145],
          [0.31, 0.28, 0.19],
          [0.5, 0.24, 0.235],
          [0.69, 0.28, 0.19],
          [0.87, 0.35, 0.145]
        ].forEach((q, i) =>
          sky(
            1.0 + (both ? Math.min(i, 4 - i) * 0.62 : i * 0.42),
            q[0],
            q[1],
            q[2],
            i === 2 ? 'heart' : 'chrysanthemum',
            i & 1 ? b : a,
            { second: i & 1 ? a : b }
          )
        );
        return 4.0;
      },
      palms(a, b) {
        sky(1.15, 0.26, 0.31, 0.205, 'palm', b, { rise: 1.25 });
        sky(1.65, 0.75, 0.29, 0.215, 'palm', b, { rise: 1.3 });
        sky(2.55, 0.51, 0.24, 0.265, 'palm', pal.main, { rise: 1.35 });
        river(1.9, 0.12, 92, 'fountain', pal.main);
        river(2.1, 0.88, 92, 'fountain', pal.main);
        river(2.5, 0.5, 100, 'fountain', b);
        return 4.4;
      },
      /* a row of soft breaks that only pour */
      curtain(a, b) {
        [0.12, 0.31, 0.5, 0.69, 0.88].forEach((x, i) =>
          sky(1.0 + i * 0.34, x, 0.215 + 0.025 * Math.abs(i - 2) * 0.6, 0.185, 'horsetail', i & 1 ? a : b, { fill: 0.92 })
        );
        return 4.6;
      },
      /* one great flower, ring within ring, with the sky to itself */
      solo(a, b) {
        const x = 0.5 + R.range(-0.08, 0.08),
          y = 0.275,
          rise = 1.5;
        sky(1.5, x, y, 0.34, 'chrysanthemum', pal.main, { rise, turn: 0.5, second: b });
        specs[specs.length - 1].x = X(x);
        specs[specs.length - 1].y = y;
        const q = specs[specs.length - 1];
        specs.push(Object.assign({}, q, { variety: 'heart', tint: a, second: b, r: q.r * 0.66, seed: seed(), quiet: true }));
        [
          [0.13, 0.36, 0.1],
          [0.88, 0.35, 0.1],
          [0.24, 0.24, 0.085],
          [0.79, 0.23, 0.085]
        ].forEach((p, i) => sky(2.6 + i * 0.22, p[0], p[1], p[2], 'whisper', b, far()));
        return 4.2;
      },
      breath(a, b) {
        const way = R();
        if (way < 0.5) sky(0.9, 0.63, 0.36, 0.085, 'whisper', b, far());
        else sky(1.0, 0.4, 0.31, 0.115, 'saturn', b, far({ second: b, fill: 0.6 }));
        return 2.3;
      },
      /* rounds come faster and faster, and stop */
      gather(a, b) {
        const way = (R() * 3) | 0,
          n = 20;
        let t = 0.8,
          gap = 0.44;
        for (let i = 0; i < n; i++) {
          const q = i / (n - 1),
            x =
              way === 0
                ? 0.5 + (i & 1 ? 1 : -1) * lerp(0.38, 0.06, q)
                : way === 1
                  ? 0.12 + 0.76 * (0.5 - 0.5 * Math.cos(q * Math.PI * 3))
                  : 0.12 + 0.76 * ((i * 0.618034 + 0.2) % 1);
          const r = lerp(0.105, 0.165, q) * R.range(0.88, 1.12),
            y = 0.35 - 0.1 * q + R.range(-0.055, 0.045),
            kind = i % 5 === 3 ? 'crossette' : 'chrysanthemum';
          sky(t, x, y, r, kind, i % 3 === 2 ? b : a, { fill: 0.5, density: 0.8, depth: 0.2, rise: 0.8 });
          if (i % 4 === 0)
            river(
              t - 0.15,
              way === 1 ? q : 0.5 + (i & 4 ? 0.44 : -0.44) * (1 - q * 0.6),
              lerp(84, 116, q),
              'fountain',
              pal.main
            );
          t += gap;
          gap = Math.max(0.15, gap * 0.915);
        }
        [0.14, 0.38, 0.62, 0.86].forEach((x, i) =>
          sky(t + 0.12, x, 0.3 - 0.05 * (i % 3 ? 1 : 0), 0.17, 'chrysanthemum', i & 1 ? b : a, { fill: 0.7, rise: 0.8 })
        ); // all at once, then nothing
        return t + 1.15;
      },
      /* the falls open along the river; gilded crowns take the sky and will not let it go */
      crown() {
        const order = [1, -1, 0][(R() * 3) | 0],
          gold = pal.main,
          x = 0.5 + R.range(-0.03, 0.03);
        for (const part of [
          [0, 0.5],
          [0.5, 1]
        ])
          specs.push({
            at: T + 0.1,
            variety: 'falls',
            tint: gold,
            rise: 0,
            seed: seed(),
            line: { part, order },
            pour: 1.6,
            life: 6.4
          });
        [0.05, 0.95].forEach((p) => river(0.6, p, 92, 'jet', gold, { pour: 4.8 }));
        [0.32, 0.66].forEach((p) => river(1.2, p, 76, 'jet', gold, { pour: 3.8 }));
        sky(1.6, x, 0.27, 0.36, 'kamuro', gold, { rise: 1.5 });
        const q = specs[specs.length - 1];
        specs.push(Object.assign({}, q, { r: q.r * 0.93, seed: seed(), tint: pal.second || gold, quiet: true }));
        [0.18, 0.5, 0.82].forEach((p) => river(1.5, p, 126, 'fan', gold, { pour: 0.3, line: 'together' }));
        sky(2.5, 0.2, 0.33, 0.25, 'kamuro', gold, { rise: 1.2 });
        sky(2.8, 0.8, 0.32, 0.26, 'kamuro', gold, { rise: 1.2 });
        sky(4.3, 0.5, 0.235, 0.375, 'willow', gold, { rise: 1.4, gain: 1.08 });
        sky(5.3, 0.3, 0.38, 0.15, 'brocade', gold, { depth: 0.4, rise: 1 });
        sky(5.6, 0.71, 0.37, 0.155, 'brocade', gold, { depth: 0.4, rise: 1 });
        return CROWN;
      }
    };

    const pairs = pal.gala || pal.accents.map((a, i, l) => [a, l[(i + 1) % l.length] === a ? pal.main : l[(i + 1) % l.length]]),
      at0 = (R() * pairs.length) | 0;
    let c = 0;
    const run = (name) => {
      const [a, b] = pairs[(at0 + c++) % pairs.length];
      if (R() < 0.5) flip = !flip;
      marks.push({ at: T, name });
      T += ACT[name](a, b);
    };
    const room = o.ms / 1000 - CROWN,
      middle = clamp(Math.round((room - (o.calm ? 6.2 : 12)) / 4.6), 0, MOVEMENTS.length);
    if (room > 3.5) run('call');
    for (const name of o.deal(middle)) run(name);
    if (room > 6) run('breath');
    if (room > 10 && !o.calm) run('gather');
    run('crown');
    return { specs, marks, seconds: T };
  }
  /* ==================================================================== *
   *  Renderer: takes a snapshot of the moment and draws it
   * ==================================================================== */

  const FLAKES = 3200,
    MOTES = 420,
    STARS = 300;

  /** The painted world for one stage size: plates on the GPU, plus where chimneys smoke. */
  let scenes = 0;
  function* buildScene(gpu, seed, frame, k) {
    const hx = frame.halfW + PAD,
      below = frame.below + PAD;
    const back = new Plate(hx, -SKYLINE, below, k, { data: true, ridge: true }),
      mirror = new Plate(hx, -0.02, below, k * 0.5, { flip: true });
    const plan = planTown(seed, frame);
    yield;
    yield* paintBack(back, mirror, plan, seed);
    const near = new Plate(hx, 0.02, below, k, { data: true, shade: 0.62 });
    yield* paintNear(near, seed, frame);
    const scene = {
      id: ++scenes,
      frame,
      ridge: { hx, y: back.ridge },
      smoke: back.smoke.filter((s) => s[2] * k > 1.7).concat(near.smoke),
      gpuItems: [],
      plates: []
    };
    if (!gpu) {
      scene.back = back;
      scene.mirror = mirror;
      scene.near = near;
      return scene;
    } // canvas fallback keeps the canvases
    const keep = (t) => {
        scene.gpuItems.push(t);
        return t;
      },
      up = (g, nearest) => keep(gpu.texture(0, 0, { canvas: g.canvas, nearest }));
    const glowOf = (tex, w, h, spread) => {
      // halo of the painted lights, folded once and kept
      const chain = gpu.chain(w, h, 6, true);
      gpu.pyramid(tex, chain, spread, w, h);
      const keepOne = chain[1] || chain[0];
      chain.forEach((t) => {
        if (t !== keepOne) gpu.free(t);
      });
      return keep(keepOne).tex;
    };
    for (const p of [back, near]) {
      const e = { rect: [-hx, p.top, hx, p.bottom], color: up(p.color), light: up(p.light), data: up(p.data, true) };
      yield;
      e.glow = glowOf(e.light, p.w, p.h, 0.86);
      e.parts = p === near ? nearParts(near) : [[0, 0, 1, 1]];
      p.release();
      scene.plates.push(e);
      yield;
    }
    const mc = up(mirror.color),
      ml = up(mirror.light),
      st = keep(gpu.target(mirror.w, mirror.h, true));
    gpu.blend('none');
    gpu.into(st);
    gpu.use('streak', { uTex: ml, uTexel: [1 / mirror.w, 1 / mirror.h], uLen: 0.17 / (mirror.bottom - mirror.top) });
    gpu.full();
    scene.mirror = mc;
    scene.streak = st.tex;
    scene.mirrorRect = [-hx, mirror.top, hx, mirror.bottom];
    mirror.release();
    if (scene.smoke.length > 14) scene.smoke = scene.smoke.sort((a, b) => b[2] - a[2]).slice(0, 14);
    return scene;
  }

  /** The foreground only fills the corners; draw those two strips and leave the open middle alone. */
  function nearParts(pl) {
    const m = pl.gap;
    if (!m || m[1] - m[0] < 0.12) return [[0, 0, 1, 1]];
    const u = (x) => clamp01((x + pl.hx) / (2 * pl.hx));
    return [
      [0, 0, u(m[0]), 1],
      [u(m[1]), 0, 1, 1]
    ];
  }

  /** Where a shell is right now, in pixels (S to the stage unit): centre and radius. Sky shells keep their place on the screen, river ones ride the scene. */
  function seatOf(f, m, w, h, S) {
    const q = f.spec.moor;
    if (!q) return [f.spec.x * w, f.spec.y * h, f.spec.r * Math.min(w, h)];
    const ox = w / 2 + (m.pan + m.driftX) * S,
      oy = m.horizon * S,
      z = m.zoom * S;
    return q.falls ? [ox, oy, z] : [ox + q.X * z, oy + q.Y * z, f.spec.h * q.u * z];
  }

  class GlRenderer {
    constructor(canvas, seed) {
      this.canvas = canvas;
      this.gpu = new Gpu(canvas);
      this.scene = null;
      this.fx = {};
      this.size = null;
      this.maskOn = false;
      this.maxSize = Math.min(8192, this.gpu.gl.getParameter(this.gpu.gl.MAX_TEXTURE_SIZE));
      const g = this.gpu,
        P = (n, v, f) => g.program(n, v, f);
      P('down', VS_FULL, FS_DOWN);
      P('up', VS_FULL, FS_UP);
      P('light', VS_FULL, FS_LIGHT);
      P('ribbon', vsRibbon(''), FS_RIBBON);
      P('spark', vsSpark(''), FS_SPARK);
      P('riseRibbon', vsRibbon('RISE'), FS_RIBBON);
      P('riseSpark', vsSpark('RISE'), FS_SPARK);
      P('core', VS_CORE, FS_CORE);
      P('haze', VS_CORE, FS_HAZE);
      P('snow', VS_SNOW, FS_SNOW);
      P('stars', VS_STARS, FS_STARS);
      P('dust', VS_DUST, FS_STARS);
      P('mask', VS_FULL, FS_MASK);
      P('panemask', VS_FULL, FS_PANEMASK);
      this.landReady = false;
      this.seedStatics(seed);
    }
    /** Programs only the painted scene needs; overlay instances never compile them. */
    needLand() {
      if (this.landReady) return;
      this.landReady = true;
      const g = this.gpu,
        P = (n, v, f) => g.program(n, v, f);
      P('sky', VS_GRID, FS_SKY);
      P('river', VS_GRID, FS_RIVER);
      P('plate', VS_QUAD, FS_PLATE);
      P('smoke', VS_SMOKE, FS_SMOKE);
      P('streak', VS_FULL, FS_STREAK);
      P('pane', VS_FULL, FS_PANE);
      P('copy', VS_FULL, FS_COPY);
      P('ribbonW', vsRibbon('RIVER'), FS_RIBBON);
      P('sparkW', vsSpark('RIVER'), FS_SPARK);
    }
    landUsable() {
      const g = this.gpu;
      return ['sky', 'river', 'plate', 'smoke', 'streak', 'pane', 'copy', 'down', 'up'].map((n) => g.ready(n)).every(Boolean);
    }

    seedStatics(seed) {
      const g = this.gpu;
      if (this.noise) {
        g.free(this.noise);
        g.free(this.course);
        [this.snow, this.dust, this.stars].forEach((s) => {
          g.free(s.vao);
          g.free(s.buf);
        });
      }
      this.noise = g.texture(256, 256, { data: noisePixels(seed), repeat: true, mips: true });
      this.course = g.texture(REACH[2], 2, { data: courseOf(seed), float: true, nearest: true });
      const block = (name, n, fill) => {
        const a = new Float32Array(n * 8),
          R = Rng(hashSeed(seed, name));
        for (let i = 0; i < n; i++) {
          const v = fill(R, i);
          for (let k = 0; k < 4; k++) a[i * 8 + k] = v[k];
          for (let k = 4; k < 8; k++) a[i * 8 + k] = R();
        }
        return this.points(a);
      };
      this.snow = block('snow', FLAKES, (R) => {
        return [R(), R(), Math.pow(R(), 1.55), R()];
      });
      this.dust = block('dust', MOTES, (R) => {
        return [R(), R(), R(), R()];
      });
      /* stars keep company: a faint slanted drift of small ones, a handful that stand alone */
      const Rc = Rng(hashSeed(seed, 'drift')),
        knots = [];
      for (let i = 0; i < 11; i++) {
        const t = i / 10;
        knots.push([0.04 + t * 0.94 + (Rc() - 0.5) * 0.1, 0.62 - t * 0.5 + (Rc() - 0.5) * 0.22, 0.03 + Rc() * 0.09]);
      }
      this.stars = block('stars', STARS, (R, i) => {
        const k = knots[(R() * knots.length) | 0],
          loose = R() < 0.42,
          x = loose ? R() : k[0] + R.gauss() * k[2] * 1.4,
          y = loose ? Math.pow(R(), 0.9) * 0.96 : k[1] + R.gauss() * k[2] * 1.7;
        return [x, clamp(y, 0.01, 0.97), i < 7 ? 0.72 + 0.28 * R() : 0.12 + 0.62 * Math.pow(R(), 2.6), R() * R()];
      });
    }
    points(data) {
      const g = this.gpu,
        gl = g.gl,
        vao = g.own('VertexArray', gl.createVertexArray()),
        buf = g.own('Buffer', gl.createBuffer());
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      for (let k = 0; k < 2; k++) {
        gl.enableVertexAttribArray(k);
        gl.vertexAttribPointer(k, 4, gl.FLOAT, false, 32, k * 16);
      }
      gl.bindVertexArray(null);
      return { vao, buf, n: data.length / 8 };
    }

    /** ratio: device pixels per css pixel. */
    resize(w, h, ratio) {
      const g = this.gpu,
        cw = Math.max(1, Math.round(w * ratio)),
        ch = Math.max(1, Math.round(h * ratio)),
        s = this.size;
      if (s && s.w === w && s.h === h && s.cw === cw && s.ch === ch) return false;
      if (this.canvas.width !== cw) this.canvas.width = cw;
      if (this.canvas.height !== ch) this.canvas.height = ch;
      this.size = { w, h, cw, ch, ratio };
      this.dropFx();
      g.free(this.maskT);
      g.free(this.paneT);
      this.maskT = this.paneT = null;
      this.maskKey = this.paneKey = '';
      return true;
    }
    /** Light buffers, each with its own glow: `air` for the sky, `water` for what stands on the river, `image` for its reflection. */
    dropFx(names) {
      const g = this.gpu;
      for (const k of names || Object.keys(this.fx))
        if (this.fx[k]) {
          g.free(this.fx[k].t);
          this.fx[k].chain.forEach((t) => g.free(t));
          delete this.fx[k];
        }
    }
    needFx(name, share, levels) {
      if (this.fx[name]) return this.fx[name];
      const s = this.size,
        f = Math.min(1, Math.sqrt(4.2e6 / (s.cw * s.ch))) * share,
        t = this.gpu.target(Math.ceil(s.cw * f), Math.ceil(s.ch * f), true);
      return (this.fx[name] = { t, chain: this.gpu.chain(t.w, t.h, levels, true) });
    }

    setScene(scene) {
      const old = this.scene;
      this.scene = scene;
      if (old && old.gpuItems) old.gpuItems.forEach((t) => this.gpu.free(t));
      if (this.smoke) {
        this.gpu.free(this.smoke.vao);
        this.gpu.free(this.smoke.buf);
        this.smoke = null;
      }
      if (scene && scene.smoke.length) this.smoke = this.smokeBuffer(scene.smoke);
    }
    smokeBuffer(list) {
      const g = this.gpu,
        gl = g.gl,
        vao = g.own('VertexArray', gl.createVertexArray()),
        buf = g.own('Buffer', gl.createBuffer());
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([].concat.apply([], list)), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 16, 0);
      gl.vertexAttribDivisor(0, 1);
      gl.bindVertexArray(null);
      return { vao, buf, n: list.length };
    }

    /* ---- region mask & window ---- */

    updateMask(regions, pane, paneAsMask) {
      if (regions === this.maskFrom && pane === this.paneFrom && paneAsMask === this.paneWas && this.maskKey) return; // options are never edited in place
      const s = this.size,
        g = this.gpu,
        gl = g.gl,
        has = regions.allow.length + regions.exclude.length > 0;
      const key = JSON.stringify([regions.allow, regions.exclude, regions.feather, paneAsMask ? pane : 0, s.w, s.h]);
      if (key === this.maskKey) {
        this.maskFrom = regions;
        this.paneFrom = pane;
        this.paneWas = paneAsMask;
        return;
      }
      if (!g.ready('mask') || !g.ready('panemask')) {
        this.maskPending = true;
        return;
      }
      this.maskKey = key;
      this.maskPending = false;
      this.maskFrom = regions;
      this.paneFrom = pane;
      this.paneWas = paneAsMask;
      this.maskOn = has;
      this.maskAny = has || paneAsMask;
      if (!this.maskAny) return;
      const f = Math.min(1, 2048 / Math.max(s.cw, s.ch));
      if (!this.maskT) this.maskT = g.target(Math.ceil(s.cw * f), Math.ceil(s.ch * f), false);
      const base = regions.allow.length ? 0 : 1;
      g.into(this.maskT, [base, 1, 0, 1]);
      const short = Math.min(s.w, s.h),
        tight = s.w / this.maskT.w,
        V = new Float32Array(128);
      gl.enable(gl.BLEND);
      const pass = (shape, kind) => {
        const p = outline(shape);
        if (p.length < 3) return;
        p.forEach((q, i) => {
          V[i * 2] = q[0] * s.w;
          V[i * 2 + 1] = q[1] * s.h;
        });
        gl.blendEquation(kind ? gl.MIN : gl.MAX);
        g.use('mask', { uV: V, uN: p.length, uKind: kind, uRes: [s.w, s.h], uFeather: regions.feather * short, uTight: tight });
        g.full();
      };
      gl.colorMask(true, false, false, false);
      regions.allow.forEach((r) => pass(r, 0));
      regions.exclude.forEach((r) => pass(r, 1));
      if (paneAsMask) {
        gl.colorMask(false, true, false, false);
        g.blend('none');
        g.use('panemask', this.paneUniforms(pane));
        g.full();
      }
      gl.colorMask(true, true, true, true);
      gl.blendEquation(gl.FUNC_ADD);
    }
    paneUniforms(p) {
      const s = this.size,
        u = Math.min(s.w, s.h);
      return {
        uPane: [p.frame * u, p.bar * u, p.sill * u, 0.006 * u],
        uGrid: [p.columns || (s.w / s.h > 2.6 ? 5 : s.w / s.h > 1.15 ? 3 : 2), p.rows, p.transom, 0],
        uRes: [s.w, s.h]
      };
    }
    updatePane(p) {
      const s = this.size,
        g = this.gpu,
        key = JSON.stringify([p, s.w, s.h, s.cw]);
      if (key === this.paneKey) return;
      if (!g.ready('pane')) return;
      this.paneKey = key;
      const f = Math.min(1, 2200 / Math.max(s.cw, s.ch));
      if (!this.paneT) this.paneT = g.target(Math.ceil(s.cw * f), Math.ceil(s.ch * f), false);
      g.blend('none');
      g.into(this.paneT);
      g.use('pane', Object.assign({ uNoise: this.noise, uS: Math.min(s.w, s.h) }, this.paneUniforms(p)));
      g.full();
    }

    /* ---- fireworks into the light buffers ---- */

    /** `flip` is undefined for the sky, 0 for the river and 1 for its reflection. */
    drawShell(f, m, to, flip) {
      if (f.fade < 0.004) return;
      const g = this.gpu,
        gl = g.gl,
        s = this.size,
        v = f.v,
        wet = flip !== undefined,
        [cx, cy, R] = seatOf(f, m, s.w, s.h, m.frame.S),
        px = [clamp(Math.min(s.w, s.h) / 900, 0.72, 1.7), s.w / to.w];
      const t = m.calm ? f.pose : m.world - f.born - f.rise,
        wind = wet ? f.wind * 0.1 : (f.wind * 0.11) / Math.max(0.05, f.spec.r),
        gain = v.gain * (f.spec.gain === undefined ? 1 : f.spec.gain) * f.fade,
        thick = v.thick * lerp(1, 0.62, f.far);
      const common = (age) => ({
        uShell: [cx, cy, R, age],
        uBody: [v.drag, v.fall, v.trail, f.life],
        uAir: [wind, 0, v.twinkle, v.grain],
        uTone: [gain, thick, v.cool || 3, f.key],
        uForm: f.form,
        uShift: f.shift,
        uHot: f.tint.hot,
        uWarm: f.tint.warm,
        uEmber: f.tint.ember,
        uRes: [s.w, s.h],
        uPx: px,
        uShim: m.shimmer,
        uSeg: f.seg
      });
      gl.bindVertexArray(this.shellVaos[f.slot]);
      if (f.rise > 0.05 && t < 0.45 && !m.calm && !f.spec.quiet) {
        const u = common(t + f.rise),
          drop = f.spec.launch !== undefined ? f.spec.launch * s.h : Math.min(m.ground * s.h, cy + 0.62 * s.h);
        u.uRise = [cx + f.sway * R * 0.22, Math.max(drop, cy + R * 0.7), f.rise, R * 0.1 * f.sway];
        u.uBody = [v.drag, v.fall, v === VARIETIES.palm ? 0.95 : 0.55, f.rise];
        u.uTone = [gain * 0.8, (v === VARIETIES.palm ? 1.5 : 0.95) * lerp(1, 0.65, f.far), 3, f.key];
        u.uSeg = SEG; // a palm keeps its trunk
        if (g.ready('riseRibbon')) {
          g.use('riseRibbon', u);
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, SEG * 2 + 2, 1);
        }
        if (g.ready('riseSpark')) {
          g.use('riseSpark', u);
          gl.drawArraysInstanced(gl.POINTS, 0, Math.round(lerp(70, 26, f.far)), 1);
        }
      }
      if (t <= 0) return;
      const u = common(t),
        steady = v.form >= FALLS;
      u.uTone = [gain * (steady ? 1 : lerp(0.2, 1, smooth(0, 0.34, t))), thick, v.cool || 3, f.key]; // all rays start in one point: ease in, so it opens rather than flashes
      if (wet) {
        const p = this.scene.plates[0],
          k = m.zoom * m.frame.S,
          w = p.rect[2] - p.rect[0],
          h = p.rect[3] - p.rect[1],
          ox = s.w / 2 + (m.pan + m.driftX) * m.frame.S,
          oy = m.horizon * m.frame.S;
        Object.assign(u, {
          uColor: p.color,
          uData: p.data,
          uMap: [1 / (k * w), 1 / (k * h), (-ox / k - p.rect[0]) / w, (-oy / k - p.rect[1]) / h],
          uSeat: [flip, f.spec.moor.deep || 0]
        });
      }
      const line = wet ? 'ribbonW' : 'ribbon',
        dots = wet ? 'sparkW' : 'spark';
      if (g.ready(line)) {
        g.use(line, u);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, f.seg * 2 + 2, f.n);
      }
      if (g.ready(dots)) {
        g.use(dots, u);
        gl.drawArraysInstanced(gl.POINTS, 0, (flip ? Math.ceil(f.sparks * 0.5) : f.sparks) + 1, f.n);
      }
      if (flip || v.form === FALLS) return;
      if (g.ready('haze')) {
        const lit = v.form === BLOOMS ? t - f.form[1] * 0.85 : t,
          k =
            (v.form === JET ? shellLight(t, f) * 0.6 : lit <= 0 ? 0 : smooth(0, 0.5, lit) * Math.exp(-lit * 0.75)) *
            (m.background ? 0.075 : 0.03) *
            gain *
            (v.cone ? 0.6 : 1),
          rr = R * (0.72 + 0.16 * Math.min(t, 3));
        if (k > 0.002) {
          g.use('haze', {
            uCore: [cx + wind * R * t * 0.7, cy + R * (v.cone || v.comets ? -0.5 : 0.1 + 0.05 * t), rr, 0],
            uRes: [s.w, s.h],
            uCol: mul3(f.tint.warm, k),
            uNoise: this.noise,
            uSeed: [f.key, (f.key * 7.7) % 1, t]
          });
          g.quad();
        }
      }
      if (t < 0.5 && !v.cone && !steady && g.ready('core')) {
        const k = smooth(0, 0.05, t) * Math.pow(1 - t / 0.5, 2) * (v.form ? 0.2 : v === VARIETIES.kamuro ? 0.3 : 0.42) * gain;
        g.use('core', { uCore: [cx, cy, R * (0.2 + 0.5 * t), 0], uRes: [s.w, s.h], uCol: mul3(f.tint.hot, k) });
        g.quad();
      }
    }
    drawShells(list, m, fx, flip) {
      const g = this.gpu;
      g.into(fx.t, [0, 0, 0, 0]);
      g.blend('add');
      for (const f of list) this.drawShell(f, m, fx.t, flip);
      g.pyramid(fx.t.tex, fx.chain, 0.74, fx.t.w, fx.t.h);
    }

    /** Everything, back to front. `m` is the moment: clocks, looks, live shells, frame. */
    draw(m) {
      const g = this.gpu,
        gl = g.gl,
        s = this.size,
        F = m.frame,
        L = m.look,
        land = m.background,
        stage = [F.halfW, s.h / F.S];
      this.updateMask(m.regions, m.pane, !land && L.pane > 0.5);
      if (land && L.pane > 0.003) this.updatePane(m.pane);
      const mask = {
        uMask: this.maskAny ? this.maskT.tex : g.blank,
        uMaskOn: [this.maskAny && this.maskOn ? 1 : 0, 1 / s.cw, 1 / s.ch]
      };
      const sc = land && this.scene,
        scOk = sc && this.landUsable(),
        can = m.effects.fireworks && g.ready('light') && g.ready('down') && g.ready('up');
      const high = can ? m.shells.filter((f) => !f.spec.moor) : [],
        low = can && scOk && g.ready('ribbonW') && g.ready('sparkW') ? m.shells.filter((f) => f.spec.moor) : [],
        air = high.length ? this.needFx('air', 1, 6) : null,
        water = low.length ? this.needFx('water', 1, 6) : null,
        image = water ? this.needFx('image', 0.5, 4) : null;
      if (water) this.dry = 0;
      else if (this.fx.water && ++this.dry > 600) this.dropFx(['water', 'image']); // hand the memory back some seconds after the last river effect
      if (air) this.drawShells(high, m, air);
      if (water) {
        this.drawShells(low, m, water, 0);
        this.drawShells(low, m, image, 1);
      }
      const view = [m.pan + m.driftX, m.horizon, m.zoom, 0],
        common = {
          uStage: stage,
          uT: m.shimmer,
          uFlashP: m.flashP,
          uFlashC: m.flashC,
          uFlashOn: m.flashOn ? 1 : 0,
          uNoise: this.noise
        },
        grid = () => {
          gl.bindVertexArray(g.vao);
          gl.drawArrays(gl.TRIANGLES, 0, GRID_X * GRID_Y * 6);
        };

      g.into(null, [0, 0, 0, land ? 1 : 0]);
      g.blend('over');
      const ready = land && g.ready('sky');
      if (ready) {
        g.use(
          'sky',
          Object.assign(
            {
              uRect: [
                -F.halfW / m.zoom - 0.12,
                -m.horizon / m.zoom - 0.01,
                F.halfW / m.zoom + 0.12,
                this.scene && m.reveal > 0.99 ? 0.03 : F.below / m.zoom + 0.1
              ],
              uView: view,
              uWater: 0,
              uMist: L.mist
            },
            common,
            mask
          )
        );
        grid();
      }
      if (m.effects.stars && L.stars > 0.004 && g.ready('stars')) {
        gl.bindVertexArray(this.stars.vao);
        g.use(
          'stars',
          Object.assign(
            {
              uRes: [s.w, s.h],
              uField: [0, 0, s.w, land ? m.horizon * F.S * 0.97 : s.h * 0.66],
              uT: m.shimmer,
              uPx: s.ratio * clamp(F.S / 900, 0.85, 1.5),
              uAmount: L.stars * m.brightness * m.appear,
              uTwinkle: L.twinkle,
              uGround: land ? 1 : 0.35
            },
            mask
          )
        );
        gl.drawArrays(
          gl.POINTS,
          0,
          Math.min(this.stars.n, Math.round(150 * clamp((s.w * s.h) / (F.S * F.S * 1.78), 0.5, 2) * clamp(m.density, 0.2, 1.7)))
        );
      }
      const light = (fx, core, glow) => {
        g.use('light', Object.assign({ uFx: fx.t.tex, uBloom: fx.chain[0].tex, uMix: [core, glow, m.brightness] }, mask));
        g.full();
      };
      if (air) light(air, 1, 0.17);

      if (scOk) {
        const up = m.reveal,
          city = L.city * m.show.city * smooth(0.3, 1, up);
        g.use(
          'river',
          Object.assign(
            {
              uRect: [-F.halfW / m.zoom - 0.12, 0.004, F.halfW / m.zoom + 0.12, F.below / m.zoom + 0.06],
              uView: view,
              uMirror: sc.mirror,
              uStreak: sc.streak,
              uCourse: this.course,
              uFx: air ? air.t.tex : g.none,
              uBloom: air ? air.chain[1].tex : g.none,
              uFx2: image ? image.t.tex : g.none,
              uBloom2: image ? image.chain[1].tex : g.none,
              uMirrorRect: sc.mirrorRect,
              uCity: city,
              uFxOn: air ? 1 : 0,
              uFx2On: image ? 1 : 0,
              uFlow: m.flow,
              uWater: 1,
              uReveal: smooth(0, 0.5, up)
            },
            common,
            mask
          )
        );
        grid();
        const plate = (p, dx, grade) => {
          g.use(
            'plate',
            Object.assign(
              {
                uRect: p.rect,
                uPart: p.parts[0],
                uView: [m.pan + dx, m.horizon, m.zoom, 0],
                uColor: p.color,
                uLight: p.light,
                uData: p.data,
                uGlow: p.glow,
                uCity: city,
                uMist: L.mist,
                uLand: L.land,
                uReveal: smooth(0, 0.7, up),
                uGrade: grade
              },
              common,
              mask
            )
          );
          g.quad();
          if (p.parts[1]) {
            g.unit = 0;
            g.set({ uPart: p.parts[1] });
            g.quad();
          }
        };
        plate(sc.plates[0], m.driftX, [0.62, 0.62, 0.42, 0]);
        if (this.smoke && L.smoke > 0.01) {
          gl.bindVertexArray(this.smoke.vao);
          g.use('smoke', { uView: view, uStage: stage, uLean: m.lean, uNoise: this.noise, uT: m.flow, uAmount: L.smoke * up });
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 26, this.smoke.n);
        }
        if (water) light(water, 1, 0.2); // in front of the far bank, behind the near roofs
        this.drawSnow(m, mask, [0, 0.62], stage, view, sc);
        plate(sc.plates[1], m.driftX * 2.6, [0.62, 0.5, 0.5, 1]);
        this.drawSnow(m, mask, [0.62, 1.01], stage, view, sc);
        if (air || water) {
          // a breath of the glow hangs in the air in front of the roofs; the sky already has its own
          const top = Math.round(s.ch * clamp01(1 - ((m.horizon - 0.2) * F.S) / s.h));
          gl.enable(gl.SCISSOR_TEST);
          gl.scissor(0, 0, s.cw, top);
          if (air) light(air, 0, 0.022);
          if (water) light(water, 0, 0.03);
          gl.disable(gl.SCISSOR_TEST);
        }
      } else this.drawSnow(m, mask, [0, 1.01], stage, view, null);
      if (m.effects.stardust && L.dust > 0.01 && g.ready('dust')) {
        gl.bindVertexArray(this.dust.vao);
        g.use(
          'dust',
          Object.assign(
            {
              uRes: [s.w, s.h],
              uT: m.shimmer,
              uFall: m.flow,
              uWind: m.windPos,
              uPx: s.ratio * clamp(F.S / 900, 0.8, 1.5),
              uScale: F.S,
              uAmount: clamp01(L.dust * m.density) * m.appear,
              uTint: [1, 0.86, 0.62]
            },
            mask
          )
        );
        gl.drawArrays(gl.POINTS, 0, this.dust.n);
      }
      if (land && L.pane > 0.003) {
        if (this.paneT && g.ready('copy')) {
          g.use('copy', { uTex: this.paneT.tex, uK: smooth(0, 1, L.pane) });
          g.full();
        }
      }
      gl.bindVertexArray(null);
    }
    drawSnow(m, mask, layer, stage, view, sc) {
      const g = this.gpu,
        gl = g.gl,
        s = this.size,
        F = m.frame,
        amount = m.look.snow * m.show.snow;
      if (!m.effects.snow || amount < 0.005 || !g.ready('snow')) return;
      const n = Math.min(this.snow.n, Math.round(((1080 * s.w * s.h) / (F.S * F.S)) * clamp(m.density, 0, 2) * m.lod));
      gl.bindVertexArray(this.snow.vao);
      g.use(
        'snow',
        Object.assign(
          {
            uRes: [s.w, s.h],
            uT: m.shimmer,
            uFall: m.flow,
            uWind: m.windPos,
            uPx: s.ratio * clamp(F.S / 900, 0.8, 1.6),
            uScale: F.S,
            uAmount: amount * m.appear,
            uGust: m.gust,
            uLit: sc ? 1 : 0,
            uLayer: layer,
            uGlowRect: sc ? sc.plates[0].rect : [0, 0, 1, 1],
            uView: view,
            uStage: stage,
            uNoise: this.noise,
            uGlow: sc ? sc.plates[0].glow : g.none,
            uBright: Math.min(1.25, m.brightness)
          },
          mask
        )
      );
      gl.drawArrays(gl.POINTS, 0, n);
    }
    destroy() {
      this.scene = null;
      this.gpu.destroy();
    }
  }

  /** Region shapes → outline points. Accepts {type:'rect'}, {type:'polygon'}, [x,y,w,h] and [[x,y],…]. */
  function outline(r) {
    if (Array.isArray(r))
      return Array.isArray(r[0])
        ? r
        : [
            [r[0], r[1]],
            [r[0] + r[2], r[1]],
            [r[0] + r[2], r[1] + r[3]],
            [r[0], r[1] + r[3]]
          ];
    if (r.type === 'polygon' || r.points) return r.points;
    return [
      [r.x, r.y],
      [r.x + r.w, r.y],
      [r.x + r.w, r.y + r.h],
      [r.x, r.y + r.h]
    ];
  }
  function insideShape(r, x, y) {
    const p = outline(r);
    let c = false;
    for (let i = 0, j = p.length - 1; i < p.length; j = i++)
      if (p[i][1] > y !== p[j][1] > y && x < ((p[j][0] - p[i][0]) * (y - p[i][1])) / (p[j][1] - p[i][1]) + p[i][0]) c = !c;
    return c;
  }

  /* ==================================================================== *
   *  Fallback for machines without WebGL2: the same town, the same shells
   *  and the same masks through Canvas 2D, with fewer grains and no glow pass
   * ==================================================================== */

  /** The motion of one star, exactly as in the shell shaders: `shed(s, t)` is where a grain dropped at s has got to by t. */
  function motion(v, f, q, o, id, wind) {
    const E = (t, k) => (1 - Math.exp(-k * t)) / k,
      a = q[o + 4],
      b = q[o + 5],
      c = q[o + 6],
      e = q[o + 7],
      w = q[o + 3],
      d = [q[o], q[o + 1], q[o + 2]],
      fall = v.fall;
    if (v.form === FALLS)
      return {
        born: 0,
        shed: (s, t) => {
          const g = t - s;
          return [d[0] + w * ((c - 0.5) * 1.1 + wind * 7 * g) * g, d[1] + w * fall * (g - E(g, v.drag)), 0];
        }
      };
    const k = v.drag * (0.86 + 0.28 * a),
      blooms = v.form === BLOOMS,
      splits = blooms || v.form === SPLIT,
      cut = splits ? f.form[1] * (blooms ? 0.8 + 0.42 * a : 0.93 + 0.14 * a) : 1e6,
      fr = (n) => n - Math.floor(n);
    const flight = (s) => {
        const g = w * k * E(s, k);
        return [d[0] * g + wind * (s - E(s, k)), d[1] * g + (fall / k) * (s - E(s, k)), d[2] * g];
      },
      pace = (s) => {
        const g = w * k * Math.exp(-k * s);
        return [d[0] * g, d[1] * g + (fall / k) * (1 - Math.exp(-k * s)), d[2] * g];
      };
    let kin = null;
    if (blooms) {
      const z = fr(b * 17.31 + c * 5.17) * 2 - 1,
        r = fr(e * 11.73 + b * 3.39) * TAU,
        h = Math.sqrt(Math.max(0, 1 - z * z));
      kin = [h * Math.cos(r), z, h * Math.sin(r)];
    } else if (splits) {
      const n = Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0],
        x = (p, r) => [p[1] * r[2] - p[2] * r[1], p[2] * r[0] - p[0] * r[2], p[0] * r[1] - p[1] * r[0]],
        u0 = x(d, n),
        l = Math.hypot(u0[0], u0[1], u0[2]) || 1,
        u = u0.map((m) => m / l),
        y = x(d, u),
        r = a * TAU + ((id % 4) * TAU) / 4;
      kin = u.map((m, i) => m * Math.cos(r) + y[i] * Math.sin(r));
    }
    const where = (s) => {
      if (s < cut) return flight(s);
      const g = s - cut,
        k2 = v.drag2,
        h = E(g, k2),
        p = flight(cut),
        u = pace(cut),
        r = v.reach * (0.72 + 0.5 * e) * k2 * h;
      return [
        p[0] + u[0] * h * 0.6 + kin[0] * r + wind * (g - h),
        p[1] + u[1] * h * 0.6 + kin[1] * r + (fall / k2) * (g - h),
        p[2] + u[2] * h * 0.6 + kin[2] * r
      ];
    };
    return {
      born: splits ? cut : 0,
      shed: (s, t) => {
        const g = t - s,
          p = where(s),
          u = s < cut ? pace(s) : [0, 0, 0],
          h = 0.2 * E(g, 4.5);
        return [
          p[0] + u[0] * h + wind * (g - E(g, 2.2)),
          p[1] + u[1] * h + (fall * 0.62 * g * g) / (1 + 1.3 * g),
          p[2] + u[2] * h
        ];
      }
    };
  }

  class CanvasRenderer {
    constructor(canvas, seed) {
      this.canvas = canvas;
      this.g = canvas.getContext('2d');
      if (!this.g) throw new Error('No canvas context available');
      this.fx = document.createElement('canvas').getContext('2d');
      this.maskC = null;
      this.scene = null;
      this.seedStatics(seed);
    }
    seedStatics(seed) {
      const R = Rng(hashSeed(seed, 'flat')),
        make = (n, f) => Array.from({ length: n }, f);
      this.flakes = make(420, () => [R(), R(), Math.pow(R(), 1.5), R(), R(), R()]);
      this.stars = make(130, () => [R(), Math.pow(R(), 1.2), 0.15 + 0.85 * Math.pow(R(), 3.2), R()]);
    }
    resize(w, h, ratio) {
      ratio = Math.min(ratio, 1.25);
      const cw = Math.max(1, Math.round(w * ratio)),
        ch = Math.max(1, Math.round(h * ratio)),
        s = this.size;
      if (s && s.w === w && s.h === h && s.cw === cw) return false;
      for (const c of [this.canvas, this.fx.canvas]) {
        c.width = cw;
        c.height = ch;
      }
      this.size = { w, h, cw, ch, ratio };
      this.maskKey = '';
      return true;
    }
    setScene(s) {
      const o = this.scene;
      this.scene = s;
      if (o) [o.back, o.mirror, o.near].forEach((p) => p.release());
    }

    updateMask(r, pane, paneOn) {
      const s = this.size,
        key = JSON.stringify([r, paneOn && pane, s.cw, s.ch]);
      if (key === this.maskKey) return;
      this.maskKey = key;
      if (!r.allow.length && !r.exclude.length && !paneOn) {
        this.maskC = null;
        return;
      }
      const m = document.createElement('canvas');
      m.width = s.cw;
      m.height = s.ch;
      const g = m.getContext('2d'),
        blur = (r.feather * Math.min(s.cw, s.ch)) / 2;
      const trace = (x, l) => {
        x.beginPath();
        for (const a of l) {
          outline(a).forEach((p, i) => (i ? x.lineTo(p[0] * s.cw, p[1] * s.ch) : x.moveTo(p[0] * s.cw, p[1] * s.ch)));
          x.closePath();
        }
      };
      const soft = (x) => {
          if (blur > 0.5 && 'filter' in x) x.filter = 'blur(' + blur.toFixed(1) + 'px)';
        },
        hard = (x) => {
          if ('filter' in x) x.filter = 'none';
        };
      g.fillStyle = '#000';
      if (r.allow.length) {
        trace(g, r.allow);
        soft(g);
        g.fill();
        hard(g);
        g.globalCompositeOperation = 'destination-in';
        g.fill();
      } else g.fillRect(0, 0, s.cw, s.ch);
      g.globalCompositeOperation = 'destination-out';
      if (r.exclude.length)
        for (const a of r.exclude) {
          trace(g, [a]);
          soft(g);
          g.fill();
          hard(g);
          g.fill();
        } // soft edge first, then the shape itself, so its inside is exactly empty
      if (paneOn) {
        const k = document.createElement('canvas');
        k.width = s.cw;
        k.height = s.ch;
        const x = k.getContext('2d');
        x.fillRect(0, 0, s.cw, s.ch);
        x.globalCompositeOperation = 'destination-out';
        this.panes(pane).forEach((p) => x.fillRect(p[0], p[1], p[2], p[3]));
        g.drawImage(k, 0, 0);
      }
      this.maskC = m;
    }
    panes(p) {
      const s = this.size,
        u = Math.min(s.cw, s.ch),
        n = p.columns || (s.w / s.h > 2.6 ? 5 : s.w / s.h > 1.15 ? 3 : 2),
        f = p.frame * u,
        W = (s.cw - 2 * f) / n,
        H = s.ch - 2 * f - p.sill * u,
        b = (p.bar * u) / 2,
        out = [];
      const rows =
        p.rows < 2
          ? [[0, H]]
          : [[0, H * p.transom]].concat(
              Array.from({ length: p.rows - 1 }, (_, i) => [
                H * p.transom + (i * H * (1 - p.transom)) / (p.rows - 1),
                (H * (1 - p.transom)) / (p.rows - 1)
              ])
            );
      for (let c = 0; c < n; c++)
        rows.forEach((r, i) =>
          out.push([
            f + c * W + (c ? b : 0),
            f + r[0] + (i ? b : 0),
            W - (c ? b : 0) - (c < n - 1 ? b : 0),
            r[1] - (i ? b : 0) - (i < rows.length - 1 ? b : 0)
          ])
        );
      return out;
    }

    draw(m) {
      const g = this.g,
        x = this.fx,
        s = this.size,
        F = m.frame,
        L = m.look,
        k = (F.S * s.cw) / s.w,
        hy = m.horizon * k,
        cx = s.cw / 2 + (m.pan + m.driftX) * k,
        sc = m.background && this.scene;
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.globalAlpha = 1;
      g.globalCompositeOperation = 'source-over';
      g.clearRect(0, 0, s.cw, s.ch);
      x.setTransform(1, 0, 0, 1, 0, 0);
      x.globalCompositeOperation = 'source-over';
      x.globalAlpha = 1;
      x.clearRect(0, 0, s.cw, s.ch);
      this.updateMask(m.regions, m.pane, !m.background && L.pane > 0.5);
      this.maskPending = false;
      if (m.background) {
        const sky = g.createLinearGradient(0, 0, 0, hy);
        [
          [0, '#080b1e'],
          [0.4, '#141836'],
          [0.7, '#25264c'],
          [0.88, '#3b3658'],
          [1, '#66516a']
        ].forEach((q) => sky.addColorStop(q[0], q[1]));
        g.fillStyle = sky;
        g.fillRect(0, 0, s.cw, hy + 2);
        const wat = g.createLinearGradient(0, hy, 0, s.ch);
        [
          [0, '#4b4460'],
          [0.25, '#23244a'],
          [1, '#0b0e24']
        ].forEach((q) => wat.addColorStop(q[0], q[1]));
        g.fillStyle = wat;
        g.fillRect(0, hy, s.cw, s.ch - hy);
      }
      const px = k / 900;
      if (m.effects.stars) {
        x.fillStyle = '#dfe8ff';
        for (const t of this.stars) {
          x.globalAlpha = clamp01(
            L.stars *
              m.brightness *
              m.appear *
              t[2] *
              (0.8 + 0.2 * Math.sin(m.shimmer * 0.4 + t[3] * 40)) *
              (m.background ? smooth(1, 0.55, t[1]) : 1)
          );
          const r = (0.6 + t[2] * 1.1) * Math.max(px, 0.7);
          x.beginPath();
          x.arc(t[0] * s.cw, t[1] * (m.background ? hy : s.ch * 0.66), r, 0, TAU);
          x.fill();
        }
      }
      const shells = (list, flip) => {
        if (!m.effects.fireworks || !list.length) return false;
        this.share = 6000 / m.shells.length / 7;
        x.globalCompositeOperation = 'lighter';
        for (const f of list) this.shell(x, f, m, s, px, k, flip);
        x.globalCompositeOperation = 'source-over';
        return true;
      };
      const afloat = sc ? m.shells.filter((f) => f.spec.moor) : [];
      shells(m.shells.filter((f) => !f.spec.moor));
      const snow = () => {
        if (!m.effects.snow) return;
        x.fillStyle = '#e4ebff';
        const n = Math.min(this.flakes.length, Math.round((300 * clamp(m.density, 0, 2) * s.w * s.h) / (F.S * F.S * 1.78))),
          a = L.snow * m.show.snow * m.appear;
        for (let i = 0; i < n; i++) {
          const q = this.flakes[i],
            d = q[2],
            v = 0.02 + 0.09 * d * d;
          if (q[5] > a) continue;
          const X = (((q[0] + m.windPos * (0.3 + d) + 0.01 * Math.sin(m.flow * 0.5 + q[3] * 9)) % 1) + 1) % 1,
            Y = (q[1] + m.flow * v) % 1;
          x.globalAlpha = (0.2 + 0.5 * d) * Math.min(1, m.brightness);
          x.beginPath();
          x.arc(X * s.cw, Y * s.ch, (0.7 + 2.2 * d * d) * Math.max(px, 0.7), 0, TAU);
          x.fill();
        }
      };
      const flush = (fade) => {
        x.globalAlpha = 1;
        if (this.maskC) {
          x.globalCompositeOperation = 'destination-in';
          x.drawImage(this.maskC, 0, 0);
          x.globalCompositeOperation = 'source-over';
        }
        g.globalAlpha = fade || 1;
        g.drawImage(x.canvas, 0, 0);
        g.globalAlpha = 1;
        x.clearRect(0, 0, s.cw, s.ch);
      };
      if (!sc) {
        snow();
        flush();
        return;
      }
      flush();
      const put = (p, c, op, a) => {
        g.globalCompositeOperation = op;
        g.globalAlpha = a * m.reveal;
        g.drawImage(
          c.canvas,
          cx - p.hx * k * m.zoom,
          hy + p.top * k * m.zoom,
          2 * p.hx * k * m.zoom,
          (p.bottom - p.top) * k * m.zoom
        );
        g.globalAlpha = 1;
        g.globalCompositeOperation = 'source-over';
      };
      const city = L.city * m.show.city;
      put(sc.mirror, sc.mirror.color, 'source-over', 0.5);
      put(sc.mirror, sc.mirror.light, 'lighter', 0.55 * city);
      if (shells(afloat, true)) flush(0.42);
      put(sc.back, sc.back.color, 'source-over', 1);
      put(sc.back, sc.back.light, 'lighter', city);
      if (shells(afloat, false)) flush();
      put(sc.near, sc.near.color, 'source-over', 1);
      put(sc.near, sc.near.light, 'lighter', city);
      snow();
      flush();
      if (L.pane > 0.01) {
        g.globalAlpha = L.pane;
        g.fillStyle = '#100e1a';
        g.beginPath();
        g.rect(0, 0, s.cw, s.ch);
        this.panes(m.pane).forEach((p) => {
          g.moveTo(p[0], p[1]);
          g.lineTo(p[0], p[1] + p[3]);
          g.lineTo(p[0] + p[2], p[1] + p[3]);
          g.lineTo(p[0] + p[2], p[1]);
          g.closePath();
        });
        g.fill('evenodd');
        g.globalAlpha = 1;
      }
    }

    /** One shell in strokes. `flip` is set for river effects: false upright, true as their reflection. */
    shell(x, f, m, s, px, S, flip) {
      const v = f.v,
        t = m.calm ? f.pose : m.world - f.born - f.rise,
        [cx, cy, R] = seatOf(f, m, s.cw, s.ch, S),
        wet = flip !== undefined,
        wind = wet ? f.wind * 0.1 : (f.wind * 0.11) / Math.max(0.05, f.spec.r),
        gain = clamp(v.gain * (f.spec.gain === undefined ? 1 : f.spec.gain) * m.brightness * f.fade, 0, 1.6),
        falls = v.form === FALLS;
      const col = (c, a) =>
        css(
          c.map((q) => 255 * (1 - Math.exp(-q * 1.1))),
          clamp01(a)
        );
      x.lineCap = 'round';
      if (f.rise > 0.05 && t < 0 && !f.spec.quiet) {
        const u = clamp01((t + f.rise) / f.rise),
          y0 = Math.min(m.ground * s.ch, cy + 0.62 * s.ch),
          y = (q) => lerp(y0, cy, 1 - Math.pow(1 - clamp01(q), 1.75));
        x.strokeStyle = col(f.tint.warm, 0.6 * gain);
        x.lineWidth = Math.max(0.9, 1.5 * px);
        x.beginPath();
        x.moveTo(cx, y(u - 0.14));
        x.lineTo(cx, y(u));
        x.stroke();
      }
      if (t <= 0) return;
      const q = f.stars,
        STEPS = 7,
        group = v.form === SPLIT ? 4 : 1,
        N = Math.min(f.n, Math.max(group * 6, Math.round(Math.min(96, this.share) / group) * group));
      for (let i = 0; i < N; i++) {
        const g = (i / group) | 0,
          id = Math.floor((g * (f.n / group)) / Math.ceil(N / group)) * group + (i % group),
          o = id * FLOATS,
          way = motion(v, f, q, o, id, wind),
          age = t - (v.form >= FALLS ? f.form[1] * q[o + 4] : 0);
        const life = falls ? f.life : way.born + f.life * (0.7 + 0.34 * q[o + 5]),
          span = v.trail * (0.72 + 0.5 * q[o + 6]),
          head = Math.min(age, life),
          tail = Math.max(v.form === BLOOMS ? way.born : 0, age - span);
        if (head <= tail) continue;
        const water = falls ? cy + q[o + 2] * R : cy,
          at = (w) => {
            const p = way.shed(w, age),
              z = 1 / (1 - p[2] * 0.17),
              y = cy + p[1] * R * z;
            return [cx + p[0] * R * z, wet && flip ? 2 * water - y : y, wet && y > water];
          };
        const c2 = f.shift,
          pick = (w) =>
            c2[3] < 0 ? (q[o + 3] <= -c2[3] ? c2 : f.tint.warm) : c2[3] > 0 && w / life > c2[3] ? c2 : f.tint.warm,
          lead = 0.4 + 0.6 * q[o + 7],
          from = v.form === BLOOMS ? way.born : 0;
        let a = at(head);
        for (let n = 1; n <= STEPS; n++) {
          const w = lerp(head, tail, Math.pow(n / STEPS, 1.2)),
            b = at(w),
            c = (age - w) / span;
          if (a[2] || b[2]) {
            a = b;
            continue;
          }
          x.strokeStyle = col(
            mix3(mix3(f.tint.hot, pick(w), smooth(0, 0.15, c)), f.tint.ember, smooth(0.2, 0.85, c)),
            lead *
              gain *
              Math.exp(-c * 0.87 * (v.cool || 3)) *
              (1 - smooth(0.75, 1, c)) *
              (falls ? 1 : smooth(0, 0.2, w - from)) *
              1.5
          );
          x.lineWidth = Math.max(0.8, (2.1 - 1.0 * c) * px * v.thick);
          x.beginPath();
          x.moveTo(a[0], a[1]);
          x.lineTo(b[0], b[1]);
          x.stroke();
          if (n === 1 && !flip) {
            x.globalAlpha = clamp01(gain * lead * (1 - age / (life * 1.1)));
            const r = 5.5 * px * v.thick;
            x.drawImage(softDot([255, 224, 178]), a[0] - r, a[1] - r, r * 2, r * 2);
            x.globalAlpha = 1;
          }
          a = b;
        }
      }
    }
    destroy() {
      this.setScene(null);
      this.canvas.width = this.canvas.height = this.fx.canvas.width = this.fx.canvas.height = 0;
      this.maskC = null;
    }
  }

  /* ==================================================================== *
   *  Engine: options, clocks, presets, scheduling, lifecycle
   * ==================================================================== */

  const DEFAULTS = {
    mode: 'background', // 'background' full scene · 'overlay' effects on transparency
    preset: 'quiet', // 'quiet' | 'window' | 'panorama' | 'still' | 'finale'
    seed: 42, // number or string; same seed, same town, same fireworks
    autoplay: true,
    density: 1, // 0–2   snow, dust, stars, sparks, how often fireworks come
    brightness: 1, // 0–2   effects only, the scenery keeps its own exposure
    speed: 1, // 0–3
    wind: 0.15, // −1 (from the right) … 1 (from the left)
    palette: 'champagne', // 'champagne' | 'honey' | 'rose' | 'silver' | { main, accents: [] }
    variation: 1, // 0–1   how far each firework strays from its colour in hue, saturation and brightness; 0 is exact
    effects: { snow: true, stars: true, stardust: true, fireworks: true },
    window: { enabled: 'auto', columns: 0, rows: 2, frame: 0.042, bar: 0.016, transom: 0.3, sill: 0.055 },
    regions: { targets: [], allow: [], exclude: [], feather: 0.02 },
    reducedMotion: 'auto', // 'auto' follows the system · true · false
    maxDpr: 2,
    maxFps: 60,
    maxParticles: 96000,
    quality: 'auto',
    onEvent: null // (type, detail) => {}   'bloom' | 'movement' | 'end' | 'preset' | 'skyline'
  };

  /* How each mood looks. `sky` tilts the view up, `rest` is the silence between rounds in seconds. */
  const MOODS = {
    quiet: {
      pan: 0,
      land: 1,
      snow: 0.7,
      stars: 1,
      twinkle: 1,
      dust: 0.3,
      mist: 1,
      city: 1,
      smoke: 1,
      sky: 0,
      zoom: 1,
      pane: 0,
      still: 0
    },
    window: {
      pan: 0.062,
      land: 0.96,
      snow: 0.46,
      stars: 0.75,
      twinkle: 0.6,
      dust: 0,
      mist: 1,
      city: 0.96,
      smoke: 1,
      sky: 0.25,
      zoom: 1.06,
      pane: 1,
      still: 0
    },
    panorama: {
      pan: 0,
      land: 0.88,
      snow: 0.2,
      stars: 0.95,
      twinkle: 1,
      dust: 0.22,
      mist: 0.8,
      city: 0.92,
      smoke: 0.9,
      sky: 1,
      zoom: 1,
      pane: 0,
      still: 0
    },
    finale: {
      pan: 0,
      land: 0.8,
      snow: 0.14,
      stars: 0.85,
      twinkle: 1,
      dust: 0.45,
      mist: 0.75,
      city: 0.76,
      smoke: 0.8,
      sky: 1,
      zoom: 1,
      pane: 0,
      still: 0
    }
  };
  const ROUNDS = { window: { lead: 2.6, rest: [9, 17] }, panorama: { lead: 1.0, rest: [3.4, 6.8] } };
  const PRESETS = ['quiet', 'window', 'panorama', 'still', 'finale'];

  const num = (v, d, a, b) => {
    v = +v;
    return isFinite(v) ? clamp(v, a, b) : d;
  };
  const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

  /** Merge a patch over current options, clamping what is out of range and ignoring what is unknown. */
  function mergeOptions(cur, p) {
    const o = Object.assign({}, cur, {
      effects: Object.assign({}, cur.effects),
      window: Object.assign({}, cur.window),
      regions: Object.assign({}, cur.regions)
    });
    if (!isObj(p)) return o;
    if (p.mode === 'background' || p.mode === 'overlay') o.mode = p.mode;
    if (PRESETS.indexOf(p.preset) >= 0) o.preset = p.preset;
    if (p.seed !== undefined && p.seed !== null) o.seed = p.seed;
    if (p.autoplay !== undefined) o.autoplay = !!p.autoplay;
    if (p.density !== undefined) o.density = num(p.density, cur.density, 0, 2);
    if (p.brightness !== undefined) o.brightness = num(p.brightness, cur.brightness, 0, 2);
    if (p.speed !== undefined) o.speed = num(p.speed, cur.speed, 0, 3);
    if (p.wind !== undefined) o.wind = num(p.wind, cur.wind, -1, 1);
    if (PALETTES[p.palette] || (isObj(p.palette) && p.palette.main)) o.palette = p.palette;
    if (p.variation !== undefined) o.variation = num(p.variation, cur.variation, 0, 1);
    if (Array.isArray(p.effects)) for (const k in o.effects) o.effects[k] = p.effects.indexOf(k) >= 0;
    else if (isObj(p.effects)) for (const k in o.effects) if (p.effects[k] !== undefined) o.effects[k] = !!p.effects[k];
    if (typeof p.window === 'boolean') o.window.enabled = p.window;
    else if (isObj(p.window)) {
      const w = p.window;
      if (w.enabled !== undefined) o.window.enabled = w.enabled === 'auto' ? 'auto' : !!w.enabled;
      if (w.columns !== undefined) o.window.columns = Math.round(num(w.columns, 0, 0, 12));
      if (w.rows !== undefined) o.window.rows = Math.round(num(w.rows, 2, 1, 8));
      for (const [k, a, b] of [
        ['frame', 0, 0.2],
        ['bar', 0, 0.1],
        ['transom', 0.05, 0.95],
        ['sill', 0, 0.3]
      ])
        if (w[k] !== undefined) o.window[k] = num(w[k], cur.window[k], a, b);
    }
    if (isObj(p.regions)) {
      const r = p.regions;
      for (const k of ['allow', 'exclude']) if (Array.isArray(r[k])) o.regions[k] = r[k].map(cleanShape).filter(Boolean);
      if (Array.isArray(r.targets))
        o.regions.targets = r.targets
          .map((t) => (Array.isArray(t) ? { x: +t[0], y: +t[1], r: t[2] } : t))
          .filter((t) => t && isFinite(t.x) && isFinite(t.y))
          .map((t) => ({ x: +t.x, y: +t.y, r: num(t.r, 0.2, 0.01, 1) }));
      if (r.feather !== undefined) o.regions.feather = num(r.feather, cur.regions.feather, 0, 0.5);
    }
    if (p.reducedMotion !== undefined) o.reducedMotion = p.reducedMotion === 'auto' ? 'auto' : !!p.reducedMotion;
    if (p.maxDpr !== undefined) o.maxDpr = num(p.maxDpr, 2, 0.5, 2);
    if (p.maxFps !== undefined) o.maxFps = num(p.maxFps, 60, 10, 240);
    if (p.maxParticles !== undefined) o.maxParticles = num(p.maxParticles, 96000, 1000, 200000);
    if (p.onEvent === null || typeof p.onEvent === 'function') o.onEvent = p.onEvent;
    if (p.quality !== undefined) o.quality = p.quality === 'high' || p.quality === 'low' ? p.quality : 'auto';
    return o;
  }
  /** Keep only finite points, drop repeats, cap at the 64 corners the mask shader reads. */
  function cleanShape(r) {
    if (!r) return null;
    let p;
    try {
      p = outline(r);
    } catch (e) {
      return null;
    }
    if (!Array.isArray(p)) return null;
    p = p
      .filter((q) => Array.isArray(q) && isFinite(q[0]) && isFinite(q[1]))
      .map((q) => [+q[0], +q[1]])
      .filter((q, i, a) => !i || Math.hypot(q[0] - a[i - 1][0], q[1] - a[i - 1][1]) > 1e-5);
    if (p.length < 3) return null;
    if (p.length > 64) {
      const n = p.length;
      p = p.filter((q, i) => Math.floor((i * 64) / n) !== Math.floor(((i - 1) * 64) / n));
    }
    return { type: 'polygon', points: p };
  }

  /** Slow gusts, in closed form so that drift does not depend on frame rate. */
  const GUST = [
    [0.047, 0.42, 0.3],
    [0.113, 0.24, 2.1],
    [0.291, 0.12, 4.4]
  ]; // rad/s, amplitude, phase
  const gustAt = (t) => {
    let g = 1;
    for (const [w, a, p] of GUST) g += a * Math.sin(w * t + p);
    return g;
  };
  const gustSum = (t) => {
    let g = t;
    for (const [w, a, p] of GUST) g -= (a / w) * Math.cos(w * t + p);
    return g;
  };

  class Engine {
    constructor(host, options) {
      if (!host || typeof host.appendChild !== 'function')
        throw new TypeError('createAtmosphere(host, options): host must be an element');
      this.host = host;
      this.dead = false;
      this.playing = false;
      this.raf = 0;
      this.opt = mergeOptions(DEFAULTS, options);
      this.tick = this.tick.bind(this);
      this.offs = [];
      this.makeCanvas();

      this.calm = global.matchMedia ? global.matchMedia('(prefers-reduced-motion: reduce)') : null;
      const on = (t, e, f) => {
        t.addEventListener(e, f);
        this.offs.push(() => t.removeEventListener(e, f));
      };
      on(document, 'visibilitychange', () => this.wake());
      if (this.calm && this.calm.addEventListener)
        on(this.calm, 'change', () => {
          this.wake();
          this.paintOnce();
        });
      if (global.ResizeObserver) {
        this.ro = new ResizeObserver(() => this.onHostResize());
        this.ro.observe(host);
      } else on(global, 'resize', () => this.onHostResize());
      this.inView = true;
      this.news = [];
      if (global.IntersectionObserver) {
        this.io = new IntersectionObserver((e) => {
          this.inView = e[e.length - 1].isIntersecting;
          this.wake();
        });
        this.io.observe(this.canvas);
      }

      this.resolution = this.opt.quality === 'low' ? 0.62 : 1;
      this.lod = 1;
      this.pace = { n: 0, sum: 0, tries: 0, settled: 0 };
      this.bootRenderer();
      this.restart();
      this.measure();
      this.opt.autoplay ? this.play() : this.paintOnce();
    }

    makeCanvas() {
      const c = (this.canvas = document.createElement('canvas'));
      c.setAttribute('aria-hidden', 'true');
      c.style.cssText =
        'position:absolute;left:0;top:0;width:100%;height:100%;max-width:none;max-height:none;margin:0;padding:0;border:0;background:none;display:block;pointer-events:none;';
      c.addEventListener('webglcontextlost', (e) => {
        e.preventDefault();
        if (c !== this.canvas) return;
        this.lost = true;
        this.sleep();
      });
      c.addEventListener('webglcontextrestored', () => {
        if (this.dead || c !== this.canvas) return;
        this.lost = false;
        this.bootRenderer();
        this.sizeDirty = true;
        this.wake();
      });
      this.mount();
    }
    mount() {
      if (this.opt.mode === 'background') this.host.insertBefore(this.canvas, this.host.firstChild);
      else this.host.appendChild(this.canvas);
    }
    bootRenderer() {
      this.gfx = null;
      if (!this.flat)
        try {
          this.gfx = new GlRenderer(this.canvas, this.opt.seed);
        } catch (e) {
          if (e.message !== 'webgl2') throw e;
        }
      if (!this.gfx) {
        this.flat = true;
        this.gfx = new CanvasRenderer(this.canvas, this.opt.seed);
      }
      const show = this.show;
      this.show = new Fireworks(this.gfx.gpu || null);
      this.gfx.shellVaos = this.show.vaos;
      if (show) {
        for (const s of show.live) if (s.spec.at + s.rise + s.end > this.world) this.show.ignite(s.spec, this.opt.maxParticles);
        this.show.queue = show.queue;
      }
      if (this.opt.mode === 'background' && this.gfx.needLand) this.gfx.needLand();
      this.build = null;
      this.sceneKey = '';
    }

    /** The driver refused a shader: carry on in 2-D on a fresh canvas. */
    goFlat() {
      const old = this.canvas;
      this.flat = true;
      this.gfx.destroy();
      old.remove();
      if (this.io) this.io.unobserve(old);
      this.makeCanvas();
      if (this.io) this.io.observe(this.canvas);
      this.bootRenderer();
      this.sizeDirty = true;
    }

    /** Back to the first second of this seed. */
    restart() {
      const p = this.opt.preset,
        base = p === 'still' ? 'quiet' : p;
      this.world = 0;
      this.shimmer = 0;
      this.windPos = 0;
      this.windNow = this.opt.wind;
      this.shots = 0;
      this.appear = 0;
      this.reveal = 0;
      this.scale = { from: 1, to: 1, t: 0, ms: 0, v: 1 };
      this.base = base;
      this.before = 'quiet';
      this.armed = 0;
      this.act = null;
      this.marks = [];
      this.dealt = [];
      this.auto = null;
      this.targetIndex = 0;
      this.news = [];
      this.moorings = null;
      this.skyKey = '';
      this.look = Object.assign({}, MOODS[base], { still: p === 'still' ? 1 : 0 });
      this.move = null;
      this.flashP = new Float32Array(12);
      this.flashC = new Float32Array(9);
      this.show.clear();
      if (p === 'still') {
        // open on a held moment: snow mid-air, one willow part-way down
        this.world = 40;
        const pal = this.palette(),
          at = (x, y, r, variety, tint, age, o) =>
            Object.assign(
              {
                at: this.world - age,
                x,
                y,
                r,
                variety,
                tint,
                rise: 0,
                wind: this.opt.wind,
                seed: hashSeed(this.opt.seed, 'held', x)
              },
              o
            );
        this.show.schedule([
          at(0.64, 0.27, 0.25, 'willow', pal.main, 1.75),
          at(0.31, 0.35, 0.12, 'chrysanthemum', pal.accents[0], 0.72, { depth: 0.4 })
        ]);
      }
      this.cueRounds();
    }

    /* ---- time ---- */

    awake() {
      return this.playing && !this.dead && !this.lost && !document.hidden && this.inView;
    }
    wake() {
      if (this.awake()) {
        if (!this.raf) {
          this.last = null;
          this.raf = requestAnimationFrame(this.tick);
        }
      } else this.sleep();
    }
    sleep() {
      if (this.raf) cancelAnimationFrame(this.raf);
      this.raf = 0;
      this.last = null;
    }
    tick() {
      this.raf = 0;
      if (!this.awake()) return;
      this.raf = requestAnimationFrame(this.tick);
      const now = performance.now(),
        gap = this.last === null ? 0 : now - this.last;
      if (this.last !== null && gap < 660 / this.opt.maxFps) return; // skip whole display frames, landing on the step nearest the target
      this.last = now;
      if (gap) this.keepPace(gap);
      this.advance(Math.min(gap, 100) / 1000); // after a stall we carry on from where we were; nothing is replayed
      this.render();
      this.deliver();
    }
    reduced() {
      return this.opt.reducedMotion === 'auto' ? !!(this.calm && this.calm.matches) : this.opt.reducedMotion;
    }

    advance(dt) {
      const L = this.look,
        S = this.scale;
      if (S.ms > 0) {
        S.t += dt * 1000;
        const k = clamp01(S.t / S.ms);
        S.v = lerp(S.from, S.to, easeInOut(k));
        if (k >= 1) S.ms = 0;
      } else S.v = S.to;
      if (this.move) {
        const m = this.move;
        m.t += dt * 1000;
        const k = m.ms > 0 ? clamp01(m.t / m.ms) : 1,
          e = easeInOut(k);
        for (const n in m.to) L[n] = lerp(m.from[n], m.to[n], e);
        if (k >= 1) this.move = null;
      }
      const calm = this.reduced(),
        rate = this.opt.speed * S.v * (1 - L.still),
        step = dt * rate,
        w0 = this.world;
      this.world += step;
      this.rate = rate;
      this.shimmer = (this.shimmer + dt * lerp(0.42, 1, clamp01(rate))) % HOUR; // glints keep a slow pulse while the world is held
      this.windNow += (this.opt.wind - this.windNow) * (1 - Math.exp(-dt * 1.6));
      if (!calm) this.windPos = (this.windPos + this.windNow * 0.105 * (gustSum(this.world) - gustSum(w0)) + 1600) % 16;
      this.flow = calm ? 20 : this.world % HOUR;
      this.appear = Math.min(1, this.appear + dt / 0.9);
      if (this.gfx.scene) this.reveal = Math.min(1, this.reveal + dt / 2.2);
      this.runRounds();
      this.show.step(this.world, this.opt.maxParticles * this.lod, this.windNow * gustAt(this.world), (s) => {
        s.vary = this.opt.variation;
        return this.settle(s);
      });
      for (const s of this.show.live)
        if (!s.told && this.world >= s.born + s.rise) {
          s.told = true;
          if (!s.spec.quiet) this.tell('bloom', { x: s.spec.x, y: s.spec.y, radius: s.spec.r, variety: s.spec.variety });
        }
      while (this.marks.length && this.world >= this.marks[0].at) {
        const q = this.marks.shift();
        this.tell('movement', { name: q.name, index: q.index, total: q.total, atMs: q.ms });
      }
      if (this.act && !this.act.told && this.world > this.act.end) {
        this.act.told = true;
        this.tell('end', {});
      }
      if (this.act && this.world > this.act.end + 4) this.act = null;
      if (this.armed && this.world > this.armed) {
        this.armed = 0;
        this.setPreset(this.before, 2600);
        this.tell('preset', { name: this.before });
      } // the show is over: back to how it was
    }

    /** Listeners hear about a frame once it is drawn, so they are free to call anything, destroy() included. */
    tell(type, detail) {
      if (this.opt.onEvent) this.news.push([type, detail]);
    }
    deliver() {
      while (!this.dead && this.news.length) {
        const [type, detail] = this.news.shift(),
          f = this.opt.onEvent;
        if (f)
          try {
            f(type, detail);
          } catch (e) {
            setTimeout(() => {
              throw e;
            });
          }
      }
    }

    /** Lower resolution only when the machine is really struggling, and only if lowering it helps. */
    keepPace(ms) {
      const p = this.pace;
      if (this.opt.quality !== 'auto' || ms > 400) return;
      if (this.build || (this.opt.mode === 'background' && this.reveal < 1)) {
        p.n = p.sum = 0;
        return;
      } // painting the town is not the machine's normal pace
      p.sum += ms;
      if (++p.n < 50) return;
      const avg = p.sum / p.n;
      p.n = p.sum = 0;
      if (p.settled) return;
      if (p.prev && avg > p.prev * 0.9) {
        this.resolution = p.was;
        this.lod = p.wasLod;
        p.settled = 1;
        this.sizeDirty = true;
        return;
      } // no gain: the limit is elsewhere
      if (avg > 27 && p.tries < 4) {
        p.prev = avg;
        p.was = this.resolution;
        p.wasLod = this.lod;
        p.tries++;
        this.resolution = Math.max(0.45, this.resolution * 0.8);
        this.lod = Math.max(0.5, this.lod * 0.85);
        this.sizeDirty = true;
      } else {
        p.prev = 0;
        if (avg < 20) p.settled = p.tries ? 1 : 0;
      }
    }

    /* ---- what happens when ---- */

    palette() {
      const p = this.opt.palette;
      if (PALETTES[p]) return PALETTES[p];
      const a = p.accents && p.accents.length ? p.accents : [p.main];
      return { main: p.main, accents: a };
    }
    permitted(x, y) {
      const r = this.opt.regions;
      return (
        x > 0.02 &&
        x < 0.98 &&
        y > 0.02 &&
        y < 0.98 &&
        (!r.allow.length || r.allow.some((s) => insideShape(s, x, y))) &&
        !r.exclude.some((s) => insideShape(s, x, y))
      );
    }
    horizon() {
      const F = this.frame;
      return ((F.hz + this.look.sky * 0.085 * (1 - 0.35 * F.tall)) * F.h) / F.S;
    } // stage units from the top
    /** Where land begins at x, as a share of the height from the top. Nothing stands in the way of an overlay. */
    ridge(x) {
      if (this.opt.mode !== 'background' || !this.frame) return 1;
      const F = this.frame,
        L = this.look,
        r = this.gfx.scene && this.gfx.scene.ridge;
      let up = -0.12;
      if (r) {
        const n = r.y.length,
          q = clamp((((((x - 0.5) * F.w) / F.S - L.pan) / L.zoom / r.hx + 1) / 2) * n - 0.5, 0, n - 1),
          i = q | 0;
        up = lerp(r.y[i], r.y[Math.min(i + 1, n - 1)], q - i);
      }
      return clamp01(((this.horizon() + up * L.zoom) * F.S) / F.h);
    }

    /**
     * The last word on where something opens, given at the moment it leaves the ground: marked centres first, then
     * the regions, then the land. In the full scene every shell bursts in the sky behind the hills, so a centre on
     * land is lifted above the ridge, and one that sits low is far away: smaller, thinner, dimmer.
     */
    settle(s) {
      const F = this.frame;
      if (!F) return false;
      const land = this.opt.mode === 'background',
        short = Math.min(F.w, F.h),
        v = VARIETIES[s.variety] || VARIETIES.willow;
      if (s.barge !== undefined || v.form === FALLS) return this.onWater(s, v, land, short);
      const marks = s.marks || (s.fixed ? [] : this.opt.regions.targets),
        low = (x, y) => (land ? Math.min(y, this.ridge(x) - 0.022) : y);
      if (marks.length) {
        // a marked circle is filled, not just its middle: a finale scatters its smaller flowers inside it
        const p = marks[this.targetIndex++ % marks.length],
          q = s.share === undefined ? 1 : clamp(s.share, 0.32, 1),
          a = ((s.seed % 4096) / 4096) * TAU,
          d = p.r * (1 - q) * 0.9 * short;
        s.x = p.x + (Math.cos(a) * d) / F.w;
        s.y = p.y + (Math.sin(a) * d) / F.h;
        if (!s.sized) s.r = p.r * q;
      } else if (!s.fixed && !this.permitted(s.x, low(s.x, s.y))) {
        for (let i = 1; i <= 90; i++) {
          const a = i * 2.39996,
            d = 0.0675 * Math.sqrt(i),
            x = s.x + Math.cos(a) * d,
            y = s.y + Math.sin(a) * d * 0.8;
          if (y === low(x, y) && this.permitted(x, y)) {
            s.x = x;
            s.y = y;
            break;
          }
        }
      }
      if (!land) return true;
      const top = this.ridge(s.x),
        room = (Math.max(0.03, top - s.y) * F.h) / short; // clear sky between the centre and the ridge
      if (s.fixed && !s.sized) {
        const near = smooth(0.05, 0.34, room);
        s.r = clamp(room * 0.8, 0.045, s.r);
        s.depth = Math.max(s.depth || 0, 0.9 * (1 - near));
        s.gain = (s.gain === undefined ? 1 : s.gain) * lerp(0.7, 1, near);
      }
      s.y = Math.min(s.y, top - Math.min((Math.max(0.02, s.r * 0.6) * short) / F.h, top * 0.75));
      return true; // most of the flower clears the ridge; only its last embers sink behind it
    }
    /** River effects: moored along the bend in the scene, along the lower edge of a bare overlay. */
    onWater(s, v, land, short) {
      const F = this.frame,
        L = this.look,
        M = this.moorings || (this.moorings = Moorings(this.opt.seed)),
        hang = v.form === FALLS;
      if (land) {
        if (hang) {
          const q = M.falls[((M.falls.length * (s.line.part[0] + s.line.part[1])) / 2) | 0];
          s.line = Object.assign({}, s.line, { falls: M.falls });
          s.moor = { falls: true, X: q[0], Y: q[1] };
        } else {
          // narrow frames see less of the river; a point that was asked for takes the nearest mooring
          let end = 1,
            p = clamp01(s.barge);
          while (end > 0.4 && Math.abs(M.barge(end).X) > F.halfW * 0.9) end -= 0.05;
          if (s.fixed) {
            const want = (((s.x - 0.5) * F.w) / F.S - L.pan) / L.zoom;
            let gap = 9;
            for (let i = 0; i <= 24; i++) {
              const d = Math.abs(M.barge((i / 24) * end).X - want);
              if (d < gap) {
                gap = d;
                p = i / 24;
              }
            }
          }
          s.moor = M.barge(p * end);
        }
        s.x = 0.5 + ((s.moor.X * L.zoom + L.pan) * F.S) / F.w;
        s.y = ((this.horizon() + (s.moor.Y - (hang ? 0 : s.h * s.moor.u * 0.5)) * L.zoom) * F.S) / F.h;
        s.r = ((hang ? 0.07 : s.h * s.moor.u * L.zoom * 0.7) * F.S) / short;
      } else if (hang) {
        // the overlay's falls: one level line just above the lower edge, measured from the top left of the stage
        const b = F.h / F.S - 0.012,
          w = F.halfW * 0.86;
        s.line = Object.assign({}, s.line, {
          falls: Array.from({ length: 200 }, (_, i) => [lerp(-w, w, (i + 0.5) / 200), b - 0.17, b, 0.0079])
        });
        s.x = 0.5;
        s.y = 0;
        s.r = F.S / short;
      } else {
        if (!s.fixed) {
          s.x = 0.09 + 0.82 * clamp01(s.barge);
          s.y = 0.99;
        }
        if (!s.sized) s.r = (s.h * 0.0046 * F.S) / short;
      }
      return true;
    }
    /** Listeners learn where the sky ends whenever the view or the town changes: [[x, y], …], or null when all of it is sky. */
    tellSkyline() {
      if (!this.opt.onEvent || !this.frame) return;
      const land = this.opt.mode === 'background',
        L = this.look;
      if (land && !this.gfx.scene) return;
      const key = land ? [this.gfx.scene.id, this.horizon().toFixed(3), L.pan.toFixed(3), L.zoom.toFixed(3)].join() : 'none';
      if (key === this.skyKey) return;
      this.skyKey = key;
      this.tell('skyline', {
        points: land ? Array.from({ length: 65 }, (_, i) => [i / 64, +this.ridge(i / 64).toFixed(4)]) : null
      });
    }
    spread() {
      return lerp(1, 1.45, this.frame ? this.frame.tall : 0);
    }

    cueRounds() {
      const c = ROUNDS[this.base];
      this.auto = c ? { c, next: this.world + c.lead, n: 0 } : null;
    }
    runRounds() {
      const a = this.auto;
      if (!a || !this.opt.effects.fireworks || this.world < a.next) return;
      if (this.act && this.world < this.act.end + 2) {
        a.next = this.act.end + 5;
        return;
      }
      const n = a.n++,
        R = Rng(hashSeed(this.opt.seed, 'round', this.base, n)),
        at = a.next,
        pal = this.palette();
      const specs = SCORE[this.base](R, pal, this.spread(), n);
      let last = 0;
      for (const s of specs) {
        last = Math.max(last, s.at + s.rise + VARIETIES[s.variety].life);
        s.at += at;
        s.auto = true;
        s.density = (s.density || 1) * lerp(0.6, 1.25, this.opt.density / 2);
      }
      this.show.schedule(specs);
      a.next = at + last + R.range(a.c.rest[0], a.c.rest[1]) * lerp(1.7, 0.6, this.opt.density / 2);
    }

    burst(kind, o) {
      o = isObj(o) ? o : {};
      const now = this.world,
        pal = this.palette(),
        seed = o.seed !== undefined ? hashSeed(o.seed, 'burst') : hashSeed(this.opt.seed, 'burst', this.shots++),
        R = Rng(seed);
      const ms = (v, d) => num(v, d, 0, 600000) / 1000,
        k = this.spread(),
        dense = lerp(0.7, 1.3, this.opt.density / 2),
        bright = num(o.brightness, 1, 0, 3);
      const fin = (p) => p && isFinite(p[0]) && isFinite(p[1]),
        pts = (
          Array.isArray(o.points) ? o.points : o.point ? [o.point] : isFinite(o.x) && isFinite(o.y) ? [[o.x, o.y]] : []
        ).map((p) => (fin(p) ? [clamp(+p[0], -0.5, 1.5), clamp(+p[1], -0.5, 1.5), p[2]] : null)),
        radii = Array.isArray(o.radii) ? o.radii : [],
        tints = Array.isArray(o.colors) ? o.colors : [];
      const rise = o.riseMs !== undefined ? ms(o.riseMs, 950) : 0.95,
        side = R() < 0.5 ? 0.37 : 0.63,
        specs = [];
      let span = 0;
      /* a point that was asked for is kept, and so is a radius; whatever is left open is chosen here and in settle() */
      const one = (i, at, x, y, r, variety, tint) => {
        const p = pts[i],
          size = radii[i] !== undefined ? radii[i] : o.radius !== undefined ? o.radius : p ? p[2] : undefined,
          name = (o.varieties || [])[i] || o.variety,
          second = o.second;
        const s = {
            at,
            x,
            y,
            r: r * k,
            rise,
            variety: VARIETIES[name] ? name : variety,
            tint: tints[i] || o.color || tint,
            gain: bright,
            density: dense,
            seed: (R() * 4294967296) >>> 0
          },
          v = VARIETIES[s.variety];
        if (second) s.second = second;
        else if (v.heart || v.ring) s.second = pal.accents[0] === s.tint ? pal.main : pal.accents[0];
        if (p) {
          s.fixed = true;
          s.x = p[0];
          s.y = p[1];
          s.r *= 0.78 + 0.3 * R();
        }
        if (size !== undefined && isFinite(size)) {
          s.sized = true;
          s.r = num(size, r * k, 0.01, 1);
        }
        if (v.form >= FALLS || v.cone) {
          s.rise = 0;
          if (v.form === FALLS) s.line = { part: [0, 1], order: 0 };
          else {
            s.barge = side;
            s.h = { fan: 118, fountain: 88 }[s.variety] || 68;
            if (s.sized) s.h *= s.r / 0.2;
          }
        } // these stand on the river
        specs.push(s);
        return at - now + s.rise + v.life + (v.form ? v.split : 0);
      };
      if (kind === 'finale') {
        const wait = ms(o.delayMs, 0),
          own = o.seed !== undefined,
          shuffle = Rng(hashSeed(seed, 'deal'));
        const deal = (n) => {
          const bag = MOVEMENTS.map((m) => [shuffle(), m])
              .sort((a, b) => a[0] - b[0])
              .map((m) => m[1]),
            stale = own ? [] : this.dealt,
            hand = bag
              .filter((m) => stale.indexOf(m) < 0)
              .concat(bag.filter((m) => stale.indexOf(m) >= 0))
              .slice(0, n);
          if (!own) this.dealt = hand;
          return hand;
        };
        const score = finaleScore(Rng(seed), pal, k, {
            ms: num(o.durationMs, FINALE_MS, 12000, 60000),
            deal,
            calm: this.reduced()
          }),
          marks = pts
            .filter(Boolean)
            .map((p) => ({ x: p[0], y: p[1], r: num(o.radius !== undefined ? o.radius : p[2], 0.26, 0.01, 1) }));
        this.show.queue = this.show.queue.filter((s) => !s.grand);
        let i = 0; // a new show takes over from one still running
        for (const s of score.specs) {
          if (marks.length) s.marks = marks;
          else if (o.radius !== undefined && s.r) s.r *= num(o.radius, 0.335, 0.01, 1) / (0.335 * k);
          if (tints.length || o.color) {
            s.tint = tints.length ? tints[i % tints.length] : o.color;
            if (s.second) s.second = tints.length ? tints[(i + 1) % tints.length] : pal.main;
          }
          s.gain = (s.gain === undefined ? 1 : s.gain) * bright;
          s.density = (s.density || 1) * dense;
          s.at += now + wait;
          s.grand = true;
          i++;
        }
        specs.push.apply(specs, score.specs);
        span = wait + score.seconds;
        this.marks = score.marks.map((q, n) => ({
          at: now + wait + q.at,
          ms: Math.round((wait + q.at) * 1000),
          name: q.name,
          index: n,
          total: score.marks.length
        }));
        this.act = { start: now + wait, end: now + span, grand: true };
      } else {
        if (kind === 'double') {
          const wait = ms(o.startMs, 0),
            gap = ms(o.delayMs, 700);
          span = Math.max(
            one(0, now + wait, 0.34, 0.3, 0.2, 'willow', pal.main),
            one(1, now + wait + gap, 0.67, 0.25, 0.185, 'chrysanthemum', pal.accents[0])
          );
        } else span = one(0, now + ms(o.delayMs, 0), side, 0.28, 0.23, 'willow', pal.main);
        const act = this.act;
        this.act = { start: act ? act.start : now, end: Math.max(now + span, act ? act.end : 0), grand: !!(act && act.grand) };
      }
      this.show.schedule(specs);
      if (this.opt.preset === 'finale') this.armed = this.act.end + 1.6;
      return Math.round(span * 1000);
    }

    setPreset(name, ms) {
      if (PRESETS.indexOf(name) < 0) return;
      ms = num(ms, 1200, 0, 120000);
      if (name === 'finale' && this.opt.preset !== 'finale')
        this.before = this.opt.preset === 'still' ? this.base : this.opt.preset;
      this.opt.preset = name;
      if (name !== 'still') this.armed = 0;
      const to = name === 'still' ? Object.assign({}, MOODS[this.base], { still: 1 }) : MOODS[name];
      if (name !== 'still' && name !== this.base) {
        this.base = name;
        this.cueRounds();
        this.show.queue = this.show.queue.filter((s) => !s.auto);
      } // rounds not yet launched belong to the old mood
      if (name === 'quiet' && this.act) {
        this.show.queue.length = 0;
        this.marks.length = 0;
        this.act.end = Math.min(this.act.end, this.world + 1.5);
      } // quiet means quiet: what is in the air finishes, nothing more goes up
      this.move = { from: Object.assign({}, this.look), to: Object.assign({}, to), t: 0, ms };
      if (!ms) {
        Object.assign(this.look, to);
        this.move = null;
      }
      this.paintOnce();
    }
    setTimeScale(v, ms) {
      v = num(v, 1, 0, 4);
      const S = this.scale;
      this.scale = { from: S.v, to: v, t: 0, ms: num(ms, 0, 0, 120000), v: ms > 0 ? S.v : v };
    }

    setOptions(patch) {
      const old = this.opt,
        o = (this.opt = mergeOptions(old, patch));
      o.preset = old.preset;
      if (o.onEvent !== old.onEvent) this.skyKey = '';
      if (o.mode !== old.mode) {
        this.mount();
        if (o.mode === 'background' && this.gfx.needLand) this.gfx.needLand();
        this.appear = 0.4;
      }
      if (o.quality !== old.quality) {
        this.resolution = o.quality === 'low' ? 0.62 : 1;
        this.lod = 1;
        this.pace = { n: 0, sum: 0, tries: 0, settled: 0 };
        this.sizeDirty = true;
      }
      if (o.maxDpr !== old.maxDpr) this.sizeDirty = true;
      if (isObj(patch) && patch.seed !== undefined) {
        if (o.seed !== old.seed) {
          this.gfx.seedStatics(o.seed);
          this.sceneKey = '';
        }
        this.restart();
      }
      if (isObj(patch) && PRESETS.indexOf(patch.preset) >= 0 && patch.preset !== o.preset) this.setPreset(patch.preset);
      this.paintOnce();
    }

    /* ---- size and scenery ---- */

    onHostResize() {
      this.sizeDirty = true;
      this.resizedAt = performance.now();
      if (!this.raf) this.paintOnce();
    }
    measure() {
      this.sizeDirty = false;
      const w = this.host.clientWidth,
        h = this.host.clientHeight;
      if (w < 2 || h < 2) {
        this.frame = null;
        return;
      }
      this.dpr = global.devicePixelRatio || 1;
      const ratio = Math.min(this.dpr, this.opt.maxDpr, 2) * this.resolution,
        cap = Math.min(Math.sqrt(7e6 / (w * h)), (this.gfx.maxSize || 8192) / Math.max(w, h));
      this.frame = frameOf(w, h);
      this.gfx.resize(w, h, Math.min(ratio, cap));
    }
    /** Paint the town for this size in small slices; the old one stays on screen until the new one is ready. */
    tendScene() {
      if (this.opt.mode !== 'background' || !this.frame) return;
      const F = this.frame,
        key = [this.opt.seed, F.w, F.h, Math.min(this.dpr, this.opt.maxDpr)].join();
      if (key !== this.sceneKey && !(this.gfx.scene && performance.now() - (this.resizedAt || -1e9) < 160)) {
        if (this.gfx.landUsable && !this.gfx.landUsable()) return;
        this.sceneKey = key;
        const ratio = Math.min(this.dpr, this.opt.maxDpr, 2),
          wide = 2 * (F.halfW + PAD),
          k = Math.min(F.S * ratio, 3200 / wide, Math.sqrt(4.6e6 / (wide * (F.below + SKYLINE))));
        this.build = buildScene(this.gfx.gpu || null, this.opt.seed, F, k);
      }
      if (!this.build) return;
      const t0 = performance.now(),
        room = this.gfx.scene ? 7 : 22;
      do {
        const r = this.build.next();
        if (r.done) {
          this.gfx.setScene(r.value);
          this.build = null;
          break;
        }
      } while (performance.now() - t0 < room);
    }

    moment() {
      const F = this.frame,
        L = this.look,
        calm = this.reduced(),
        land = this.opt.mode === 'background',
        w = this.world;
      const horizon = this.horizon(),
        sw = calm ? 0 : 1;
      const act = this.act,
        a = act && act.grand ? smooth(act.start, act.start + 1.4, w) * (1 - smooth(act.end + 0.4, act.end + 3.6, w)) : 0;
      const shells = this.show.live,
        lights = [];
      for (const s of shells) {
        const t = w - s.born - s.rise;
        s.fade = calm ? smooth(-s.rise, 0.6, t) * (1 - smooth(s.main * 0.75, s.main * 1.35, t)) : 1; // reduced motion: an open flower that fades in and out
        const power =
          shellLight(calm ? s.pose * 0.5 : t, s) *
          s.fade *
          (s.spec.gain === undefined ? 1 : s.spec.gain) *
          s.spec.r *
          (s.spec.moor ? 0.9 : 3.2);
        if (power > 0.004) lights.push([power, s]);
      }
      lights.sort((p, q) => q[0] - p[0]);
      this.flashP.fill(0);
      this.flashC.fill(0);
      for (let i = 0; i < Math.min(3, lights.length); i++) {
        const [p, s] = lights[i],
          X = ((s.spec.x - 0.5) * F.w) / F.S,
          Y = (s.spec.y * F.h) / F.S;
        this.flashP.set([(X - L.pan) / L.zoom, (Y - horizon) / L.zoom, 0, 0], i * 4);
        const k = 0.55 * p * this.opt.brightness;
        this.flashC.set(
          s.tint.warm.map((c) => c * k),
          i * 3
        );
      }
      return {
        frame: F,
        look: L,
        background: land,
        effects: this.opt.effects,
        regions: this.opt.regions,
        density: this.opt.density,
        brightness: this.opt.brightness,
        lod: this.lod,
        pane: this.opt.window,
        world: w,
        shimmer: this.shimmer,
        flow: this.flow === undefined ? w % HOUR : this.flow,
        windPos: this.windPos,
        gust: calm ? 0 : gustAt(w) - 1,
        lean: this.windNow * 1.5 * (calm ? 1 : gustAt(w)),
        horizon,
        zoom: L.zoom,
        pan: L.pan,
        driftX: sw * 0.0035 * Math.sin(w * 0.052),
        ground: ((horizon * F.S) / F.h) * 0.985,
        appear: smooth(0, 1, this.appear),
        reveal: this.reveal,
        calm,
        show: { city: 1 - 0.2 * a, snow: 1 - 0.55 * a },
        shells,
        flashP: this.flashP,
        flashC: this.flashC,
        flashOn: lights.length > 0
      };
    }
    paneLook() {
      // `window.enabled` overrides the preset's own choice
      const e = this.opt.window.enabled;
      if (e !== 'auto') this.look.pane = e ? 1 : 0;
      else if (!this.move) this.look.pane = MOODS[this.base].pane;
    }
    render() {
      if (this.dead || this.lost) return;
      if (this.gfx.gpu && this.gfx.gpu.failed) this.goFlat();
      if (this.sizeDirty || (global.devicePixelRatio || 1) !== this.dpr) this.measure();
      if (!this.frame) return;
      this.paneLook();
      this.tendScene();
      this.tellSkyline();
      this.gfx.draw(this.moment());
    }
    /** One frame while paused (after a resize or an option change) without starting the clock. */
    paintOnce() {
      if (this.dead || this.lost || this.raf || this.pending) return;
      this.pending = requestAnimationFrame(() => {
        this.pending = 0;
        if (this.raf || this.dead) return;
        if (this.gfx.scene && this.reveal < 0.02) this.reveal = 1;
        if (this.appear < 0.02) this.appear = 1;
        this.render();
        this.deliver();
        if (this.dead) return;
        if (this.build || (this.opt.mode === 'background' && !this.gfx.scene) || this.gfx.maskPending) this.paintOnce();
      });
    }

    play() {
      if (this.dead) return;
      this.playing = true;
      this.wake();
    }
    pause() {
      this.playing = false;
      this.sleep();
    }
    destroy() {
      if (this.dead) return;
      this.dead = true;
      this.playing = false;
      this.sleep();
      if (this.pending) cancelAnimationFrame(this.pending);
      this.offs.forEach((f) => f());
      if (this.ro) this.ro.disconnect();
      if (this.io) this.io.disconnect();
      if (this.build && this.build.return) this.build.return();
      this.build = null;
      this.gfx.destroy();
      if (this.canvas.parentNode) this.canvas.parentNode.removeChild(this.canvas);
      this.canvas.width = this.canvas.height = 0;
      this.host = this.canvas = this.gfx = this.show = this.ro = this.io = this.offs = null;
    }
  }

  /* ==================================================================== *
   *  Public surface — the only thing this file adds to the page
   * ==================================================================== */

  global.createAtmosphere = function createAtmosphere(host, options) {
    const e = new Engine(host, options),
      live = (f) =>
        function () {
          return e.dead ? undefined : f.apply(null, arguments);
        };
    return Object.freeze({
      play: live(() => e.play()),
      pause: live(() => e.pause()),
      setPreset: live((name, transitionMs) => e.setPreset(name, transitionMs)),
      setOptions: live((patch) => e.setOptions(patch)),
      burst: live((kind, overrides) => e.burst(kind, overrides)),
      setTimeScale: live((value, transitionMs) => e.setTimeScale(value, transitionMs)),
      resize: live(() => {
        e.sizeDirty = true;
        if (!e.raf) e.paintOnce();
      }),
      destroy: () => e.destroy()
    });
  };
})(typeof window !== 'undefined' ? window : this);
