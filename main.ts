// cutest-puppy-01 — Draw the Cutest Puppy (make.fun).
//
// A program that draws ONE cute puppy entirely with code: a software
// rasterizer paints a golden-retriever puppy portrait into a pixel
// buffer — soft 3D-style shading, warm key light, glossy eyes, fur
// fringe, a pink bow and a tiny tongue sticking out — and writes the
// result as a PNG to $MAKEFUN_OUTPUT_DIR/entry.png.
//
// No photo, no copied artwork, no network, no clock, no randomness
// beyond a fixed seed: run it twice and the bytes are identical.
// The picture is 1024 x 1024 px, inside the competition gate
// (whole PNG, at most 1 MiB, at most 1024 x 1024).

import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// ---------------------------------------------------------------------------
// Canvas: a float RGB buffer, composited with plain "over" blending.
// ---------------------------------------------------------------------------

const W = 1024;
const H = 1024;

const buf = new Float32Array(W * H * 3);

function idx(x: number, y: number): number {
  return (y * W + x) * 3;
}

function put(x: number, y: number, r: number, g: number, b: number, a: number): void {
  if (x < 0 || y < 0 || x >= W || y >= H || a <= 0) return;
  const i = idx(x | 0, y | 0);
  const inv = 1 - a;
  buf[i] = r * a + buf[i] * inv;
  buf[i + 1] = g * a + buf[i + 1] * inv;
  buf[i + 2] = b * a + buf[i + 2] * inv;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(a: number, b: number, v: number): number {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
}

// A colour as [r, g, b] in 0..255.
type RGB = [number, number, number];

function mix(c1: RGB, c2: RGB, t: number): RGB {
  return [
    c1[0] + (c2[0] - c1[0]) * t,
    c1[1] + (c2[1] - c1[1]) * t,
    c1[2] + (c2[2] - c1[2]) * t,
  ];
}

// ---------------------------------------------------------------------------
// Deterministic random numbers (fixed seed: the picture never changes).
// ---------------------------------------------------------------------------

let seed = 20261206;
function rnd(): number {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

// ---------------------------------------------------------------------------
// Shape helpers. Every filled ellipse gets soft anti-aliased edges and a
// shading callback that sees the normalized position, so volumes read
// as rounded 3D forms under one warm key light from the upper left.
// ---------------------------------------------------------------------------

// Light direction (upper left) used by the fake 3D shading.
const LX = -0.55;
const LY = -0.83;

function shade(base: RGB, nx: number, ny: number, strength: number): RGB {
  // Fake sphere normal from the normalized ellipse position.
  const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
  const diffuse = Math.max(0, nx * LX + ny * LY + nz * 0.55);
  const rim = Math.pow(Math.max(0, -nx * LX - ny * LY), 3) * 0.35;
  const f = 1 + (diffuse - 0.62) * strength + rim * 0.4;
  return [base[0] * f, base[1] * f, base[2] * f];
}

type ShadeFn = (nx: number, ny: number, r: number) => RGB;

function ellipse(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  rot: number,
  color: ShadeFn,
  alpha: number,
): void {
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const x0 = Math.max(0, Math.floor(cx - rx - ry - 2));
  const x1 = Math.min(W - 1, Math.ceil(cx + rx + ry + 2));
  const y0 = Math.max(0, Math.floor(cy - rx - ry - 2));
  const y1 = Math.min(H - 1, Math.ceil(cy + rx + ry + 2));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      // Rotate into the ellipse's own frame.
      const ux = (dx * cos + dy * sin) / rx;
      const uy = (-dx * sin + dy * cos) / ry;
      const r = Math.sqrt(ux * ux + uy * uy);
      if (r >= 1.02) continue;
      const edge = 1 - smoothstep(0.985, 1.005, r);
      if (edge <= 0) continue;
      const c = color(ux, uy, r);
      put(x, y, c[0], c[1], c[2], alpha * edge);
    }
  }
}

function flatEllipse(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  rot: number,
  color: RGB,
  alpha: number,
): void {
  ellipse(cx, cy, rx, ry, rot, () => color, alpha);
}

function disc(cx: number, cy: number, r: number, color: RGB, alpha: number): void {
  flatEllipse(cx, cy, r, r, 0, color, alpha);
}

// A soft round blob (radial falloff) — used for bokeh, blush, glow.
function blob(cx: number, cy: number, r: number, color: RGB, alpha: number): void {
  const x0 = Math.max(0, Math.floor(cx - r));
  const x1 = Math.min(W - 1, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r));
  const y1 = Math.min(H - 1, Math.ceil(cy + r));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy) / r;
      if (d >= 1) continue;
      const a = alpha * (1 - d * d) * (1 - d * d);
      put(x, y, color[0], color[1], color[2], a);
    }
  }
}

// A short tapered fur stroke from (x, y) along `angle`.
function stroke(
  x: number,
  y: number,
  angle: number,
  len: number,
  w: number,
  color: RGB,
  alpha: number,
): void {
  const steps = Math.max(2, Math.ceil(len));
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    const px = x + dx * len * t;
    const py = y + dy * len * t;
    const taper = 1 - t * 0.55;
    const half = (w * taper) / 2;
    const r = Math.max(0.6, half);
    disc(px, py, r, color, alpha * (1 - t * 0.4));
  }
}

// Fur fringe along an ellipse rim: many short strokes pointing outward.
function furFringe(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  rot: number,
  count: number,
  len: number,
  color: RGB,
  alpha: number,
  arcFrom: number,
  arcTo: number,
): void {
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  for (let i = 0; i < count; i++) {
    const a = arcFrom + ((arcTo - arcFrom) * i) / count + (rnd() - 0.5) * 0.05;
    const ex = Math.cos(a);
    const ey = Math.sin(a);
    const px = cx + (ex * cos - ey * sin) * rx;
    const py = cy + (ex * sin + ey * cos) * ry;
    const outward = Math.atan2(
      ex * sin + ey * cos,
      ex * cos - ey * sin,
    );
    const jitter = (rnd() - 0.5) * 0.5;
    // Blend toward the surrounding fur so the fringe reads as soft
    // hair, not dark spikes.
    const c = mix(color, [238, 196, 132], 0.45 + rnd() * 0.3);
    stroke(px, py, outward + jitter, len * (0.6 + rnd() * 0.8), 2.0, c, alpha * (0.4 + rnd() * 0.4));
  }
}

// A thin polyline through points, drawn as a chain of small discs.
function polyline(points: Array<[number, number]>, color: RGB, alpha: number, w: number): void {
  for (let i = 0; i < points.length - 1; i++) {
    const [x0, y0] = points[i];
    const [x1, y1] = points[i + 1];
    const len = Math.hypot(x1 - x0, y1 - y0);
    const steps = Math.max(1, Math.ceil(len / 2));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      disc(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, w / 2, color, alpha);
    }
  }
}

// Quadratic bezier sample points.
function quadPoints(
  x0: number,
  y0: number,
  cx: number,
  cy: number,
  x1: number,
  y1: number,
  n: number,
): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const u = 1 - t;
    pts.push([
      u * u * x0 + 2 * u * t * cx + t * t * x1,
      u * u * y0 + 2 * u * t * cy + t * t * y1,
    ]);
  }
  return pts;
}

// ---------------------------------------------------------------------------
// Palette — warm golden puppy, cream chest, rosy cheeks, pink bow.
// ---------------------------------------------------------------------------

const GOLD: RGB = [224, 170, 94];
const GOLD_DARK: RGB = [186, 128, 58];
const GOLD_DEEP: RGB = [146, 96, 40];
const CREAM: RGB = [248, 231, 200];
const CREAM_SOFT: RGB = [246, 223, 184];
const NOSE: RGB = [58, 35, 32];
const PINK: RGB = [255, 125, 156];
const PINK_DEEP: RGB = [228, 84, 120];
const TONGUE: RGB = [244, 128, 144];
const BLUSH: RGB = [255, 150, 150];

// ---------------------------------------------------------------------------
// 1. Background — warm cream gradient, sun glow, soft bokeh, vignette.
// ---------------------------------------------------------------------------

function paintBackground(): void {
  const top: RGB = [255, 237, 214];
  const mid: RGB = [255, 227, 189];
  const bot: RGB = [249, 196, 137];
  for (let y = 0; y < H; y++) {
    const t = y / (H - 1);
    const c = t < 0.55 ? mix(top, mid, t / 0.55) : mix(mid, bot, (t - 0.55) / 0.45);
    for (let x = 0; x < W; x++) {
      const i = idx(x, y);
      buf[i] = c[0];
      buf[i + 1] = c[1];
      buf[i + 2] = c[2];
    }
  }
  // Warm sun glow, upper left.
  blob(180, 130, 420, [255, 250, 225], 0.55);
  blob(180, 130, 200, [255, 252, 240], 0.5);
  // Soft bokeh circles melting into the background.
  const bokeh: Array<[number, number, number, RGB, number]> = [
    [120, 300, 46, [255, 190, 170], 0.16],
    [880, 210, 58, [255, 220, 160], 0.18],
    [930, 480, 38, [255, 170, 190], 0.14],
    [80, 700, 52, [255, 205, 150], 0.13],
    [950, 760, 44, [255, 235, 200], 0.16],
    [200, 880, 34, [255, 185, 165], 0.12],
    [820, 900, 30, [255, 215, 175], 0.12],
    [500, 90, 26, [255, 240, 210], 0.2],
  ];
  for (const [x, y, r, c, a] of bokeh) blob(x, y, r, c, a);
}

// ---------------------------------------------------------------------------
// 2. Ground shadow under the puppy.
// ---------------------------------------------------------------------------

function paintShadow(): void {
  flatEllipse(512, 918, 330, 52, 0, [120, 70, 35], 0.16);
  flatEllipse(512, 912, 270, 40, 0, [110, 62, 30], 0.2);
  flatEllipse(512, 906, 200, 28, 0, [100, 55, 28], 0.22);
}

// ---------------------------------------------------------------------------
// 3. Body, chest and front paws.
// ---------------------------------------------------------------------------

function paintBody(): void {
  // Torso — big rounded golden form, lit from the upper left.
  ellipse(512, 800, 268, 218, 0, (nx, ny) => shade(GOLD, nx, ny, 0.5), 1);
  // Softer belly light at the bottom centre.
  blob(512, 880, 150, [245, 205, 140], 0.25);
  // Cream chest patch.
  ellipse(512, 838, 140, 116, 0, (nx, ny) => shade(CREAM_SOFT, nx, ny, 0.3), 1);
  // Fur fringe along the body's lower sides.
  furFringe(512, 800, 268, 218, 0, 60, 10, GOLD_DARK, 0.4, Math.PI * 0.15, Math.PI * 0.85);
  // Front paws resting at the bottom, toes forward.
  for (const px of [398, 626]) {
    ellipse(px, 912, 82, 60, 0, (nx, ny) => shade(GOLD, nx, ny, 0.45), 1);
    // Toe separations.
    polyline(
      [[px - 26, 872], [px - 30, 902], [px - 26, 928]],
      GOLD_DEEP,
      0.5,
      3,
    );
    polyline(
      [[px + 26, 872], [px + 30, 902], [px + 26, 928]],
      GOLD_DEEP,
      0.5,
      3,
    );
    // Pink toe-bean pads peeking at the paw front.
    disc(px - 30, 946, 9, PINK_DEEP, 0.85);
    disc(px, 950, 10, PINK_DEEP, 0.85);
    disc(px + 30, 946, 9, PINK_DEEP, 0.85);
    // Paw fur fringe.
    furFringe(px, 912, 82, 60, 0, 26, 8, GOLD_DARK, 0.35, Math.PI * 0.1, Math.PI * 0.9);
  }
}

// ---------------------------------------------------------------------------
// 4. Ears — big floppy ears, drawn before the head so the head overlaps.
// ---------------------------------------------------------------------------

function paintEars(): void {
  for (const side of [-1, 1]) {
    const cx = 512 + side * 218;
    const cy = 448;
    const rot = side * 0.42;
    // Outer ear, darker golden brown, lit on its outer edge.
    ellipse(cx, cy, 96, 168, rot, (nx, ny) => shade(GOLD_DARK, nx, ny, 0.5), 1);
    // Inner ear shadow.
    ellipse(cx + side * 6, cy + 18, 50, 100, rot, () => [150, 102, 50], 0.8);
    // Inner ear highlight tuft.
    blob(cx - side * 18, cy - 30, 42, [214, 158, 92], 0.5);
    // Long fur fringe along the ear's outer rim.
    furFringe(cx, cy, 96, 168, rot, 70, 12, GOLD_DEEP, 0.4, side < 0 ? Math.PI * 0.55 : -Math.PI * 0.45, side < 0 ? Math.PI * 1.45 : Math.PI * 0.45);
  }
}

// ---------------------------------------------------------------------------
// 5. Head, blaze, cheeks, eyes, nose, mouth and tongue.
// ---------------------------------------------------------------------------

function paintEye(cx: number, cy: number): void {
  // Eye socket shading.
  blob(cx, cy, 66, [200, 140, 80], 0.35);
  // Eyeball: deep warm brown, glossy.
  ellipse(cx, cy, 52, 54, 0, (nx, ny) => {
    const r = Math.hypot(nx, ny);
    const iris: RGB = r < 0.45 ? [42, 22, 10] : [107, 63, 29];
    return shade(iris, nx, ny, 0.35);
  }, 1);
  // Pupil.
  disc(cx, cy + 2, 27, [16, 9, 5], 1);
  // Big catchlight, upper left — the sparkle that sells the cuteness.
  disc(cx - 16, cy - 18, 14, [255, 255, 255], 0.95);
  disc(cx - 16, cy - 18, 7, [255, 255, 255], 1);
  // Small second catchlight, lower right.
  disc(cx + 14, cy + 16, 6, [255, 255, 255], 0.85);
  // Upper lid line: a soft dark arc over the eye.
  polyline(quadPoints(cx - 52, cy - 18, cx, cy - 62, cx + 52, cy - 18, 18), GOLD_DEEP, 0.55, 4);
  // Lashes: a few short strokes fanning from the lid.
  for (let i = 0; i < 5; i++) {
    const t = -0.7 + i * 0.35;
    const ex = cx + t * 52;
    const ey = cy - 52 + Math.abs(t) * 14;
    stroke(ex, ey, -Math.PI / 2 + t * 0.7, 14, 2.5, [90, 55, 25], 0.7);
  }
}

function paintHead(): void {
  // Head — the big round golden face.
  ellipse(512, 425, 238, 226, 0, (nx, ny) => shade(GOLD, nx, ny, 0.55), 1);
  // Cream blaze down the forehead.
  ellipse(512, 312, 52, 78, 0, (nx, ny) => shade(CREAM_SOFT, nx, ny, 0.3), 0.85);
  // Rosy cheek blush.
  blob(352, 528, 46, BLUSH, 0.4);
  blob(672, 528, 46, BLUSH, 0.4);
  // Cream eyebrows, tilted inward — the "please love me" look.
  ellipse(408, 318, 34, 12, -0.28, () => CREAM, 0.95);
  ellipse(616, 318, 34, 12, 0.28, () => CREAM, 0.95);
  // The two big eyes.
  paintEye(408, 398);
  paintEye(616, 398);
  // Muzzle — cream, lower centre of the face.
  ellipse(512, 548, 122, 86, 0, (nx, ny) => shade(CREAM, nx, ny, 0.3), 1);
  // Tongue peeking out under the muzzle (drawn before the nose/mouth
  // lines so its top tucks behind the muzzle edge).
  ellipse(512, 618, 36, 46, 0, (nx, ny) => shade(TONGUE, nx, ny, 0.3), 1);
  polyline([[512, 592], [512, 640]], PINK_DEEP, 0.5, 3);
  // Nose — dark, rounded, glossy, with a bright top highlight.
  ellipse(512, 508, 54, 38, 0, (nx, ny) => shade(NOSE, nx, ny, 0.4), 1);
  disc(494, 494, 12, [255, 255, 255], 0.55);
  disc(494, 494, 6, [255, 255, 255], 0.8);
  // Nostrils.
  disc(482, 514, 6, [20, 10, 8], 0.9);
  disc(542, 514, 6, [20, 10, 8], 0.9);
  // Philtrum + smile: one line down from the nose, then two arcs.
  polyline([[512, 540], [512, 566]], [70, 40, 30], 0.7, 3);
  polyline(quadPoints(512, 566, 478, 596, 448, 574, 16), [70, 40, 30], 0.7, 3);
  polyline(quadPoints(512, 566, 546, 596, 576, 574, 16), [70, 40, 30], 0.7, 3);
  // Whiskers, faint and light.
  for (const side of [-1, 1]) {
    for (let i = 0; i < 3; i++) {
      const y = 540 + i * 14;
      polyline(
        [[512 + side * 108, y], [512 + side * 178, y - 12 + i * 10]],
        [255, 245, 225],
        0.55,
        2,
      );
    }
  }
  // Fur fringe along the chin and cheeks — short and soft.
  furFringe(512, 425, 238, 226, 0, 60, 9, GOLD_DARK, 0.35, Math.PI * 0.12, Math.PI * 0.88);
  // Fine face fur: short directional strokes across the forehead.
  for (let i = 0; i < 260; i++) {
    const a = rnd() * Math.PI * 2;
    const r = Math.sqrt(rnd()) * 0.92;
    const x = 512 + Math.cos(a) * r * 225;
    const y = 425 + Math.sin(a) * r * 212;
    // Keep strokes off the eyes, nose and muzzle centre.
    if (Math.hypot(x - 408, y - 398) < 62) continue;
    if (Math.hypot(x - 616, y - 398) < 62) continue;
    if (Math.hypot(x - 512, y - 548) < 118) continue;
    const dir = Math.atan2(y - 425, x - 512) + (rnd() - 0.5) * 0.6;
    // Light tones only, so the fur reads as soft texture, not specks.
    const c: RGB = rnd() < 0.5 ? [240, 200, 140] : [248, 220, 170];
    stroke(x, y, dir, 7 + rnd() * 8, 1.8, c, 0.15);
  }
}

// ---------------------------------------------------------------------------
// 6. Pink bow on the head + warm rim light + vignette.
// ---------------------------------------------------------------------------

function paintBow(): void {
  const cx = 596;
  const cy = 196;
  const rot = -0.28;
  // Two loops.
  ellipse(cx - 42, cy, 46, 26, rot - 0.5, (nx, ny) => shade(PINK, nx, ny, 0.4), 1);
  ellipse(cx + 42, cy, 46, 26, rot + 0.5, (nx, ny) => shade(PINK, nx, ny, 0.4), 1);
  // Two tails.
  ellipse(cx - 26, cy + 34, 22, 30, rot + 0.5, () => PINK_DEEP, 0.95);
  ellipse(cx + 26, cy + 34, 22, 30, rot - 0.5, () => PINK_DEEP, 0.95);
  // Centre knot.
  disc(cx, cy, 17, PINK_DEEP, 1);
  disc(cx - 4, cy - 5, 6, [255, 255, 255], 0.5);
}

function paintFinish(): void {
  // Warm rim light along the puppy's sunlit left edge.
  for (let i = 0; i < 40; i++) {
    const t = i / 39;
    const a = Math.PI * (0.62 + t * 0.5);
    const x = 512 + Math.cos(a) * 232;
    const y = 425 + Math.sin(a) * 220;
    disc(x, y, 5, [255, 225, 170], 0.35);
  }
  // Gentle vignette: warm darkening at the corners.
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const dx = (x - W / 2) / (W / 2);
      const dy = (y - H / 2) / (H / 2);
      const d = Math.hypot(dx, dy);
      if (d <= 0.95) continue;
      const a = (d - 0.95) * 1.6;
      put(x, y, 120, 70, 30, Math.min(0.22, a * 0.22));
    }
  }
}

// ---------------------------------------------------------------------------
// PNG encoding: raw RGB scanlines, per-row adaptive filter, zlib level 9.
// ---------------------------------------------------------------------------

const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  const crcData = new Uint8Array(4 + data.length);
  crcData.set(out.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crc32(crcData));
  return out;
}

function filterRow(
  row: Uint8Array,
  prev: Uint8Array | null,
  type: number,
): Uint8Array {
  const out = new Uint8Array(row.length);
  for (let i = 0; i < row.length; i++) {
    const a = i >= 3 ? row[i - 3] : 0;
    const b = prev ? prev[i] : 0;
    const c = prev && i >= 3 ? prev[i - 3] : 0;
    let v = row[i];
    if (type === 1) v = (v - a) & 0xff;
    else if (type === 2) v = (v - b) & 0xff;
    else if (type === 3) v = (v - ((a + b) >> 1)) & 0xff;
    else if (type === 4) {
      const p = a + b - c;
      const pa = Math.abs(p - a);
      const pb = Math.abs(p - b);
      const pc = Math.abs(p - c);
      const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      v = (v - pr) & 0xff;
    }
    out[i] = v;
  }
  return out;
}

function encodePng(): Uint8Array {
  const raw = new Uint8Array(W * H * 3);
  for (let i = 0; i < W * H; i++) {
    raw[i * 3] = Math.max(0, Math.min(255, Math.round(buf[i * 3])));
    raw[i * 3 + 1] = Math.max(0, Math.min(255, Math.round(buf[i * 3 + 1])));
    raw[i * 3 + 2] = Math.max(0, Math.min(255, Math.round(buf[i * 3 + 2])));
  }
  const scan = new Uint8Array(H * (1 + W * 3));
  let prev: Uint8Array | null = null;
  for (let y = 0; y < H; y++) {
    const row = raw.subarray(y * W * 3, (y + 1) * W * 3);
    let bestType = 0;
    let best: Uint8Array | null = null;
    let bestScore = Infinity;
    for (let t = 0; t <= 4; t++) {
      const f = filterRow(row, prev, t);
      let score = 0;
      for (let i = 0; i < f.length; i++) {
        const s = f[i] < 128 ? f[i] : 256 - f[i];
        score += s;
      }
      if (score < bestScore) {
        bestScore = score;
        bestType = t;
        best = f;
      }
    }
    const off = y * (1 + W * 3);
    scan[off] = bestType;
    scan.set(best as Uint8Array, off + 1);
    prev = row;
  }
  const compressed = deflateSync(scan, { level: 9 });
  const ihdr = new Uint8Array(13);
  const iv = new DataView(ihdr.buffer);
  iv.setUint32(0, W);
  iv.setUint32(4, H);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: truecolour RGB
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", compressed),
    chunk("IEND", new Uint8Array(0)),
  ];
  const total = parts.reduce((n, p) => n + p.length, 0);
  const png = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    png.set(p, off);
    off += p.length;
  }
  return png;
}

// ---------------------------------------------------------------------------
// Main: paint the puppy, write only entry.png.
// ---------------------------------------------------------------------------

function main(): void {
  paintBackground();
  paintShadow();
  paintBody();
  paintEars();
  paintHead();
  paintBow();
  paintFinish();

  const png = encodePng();
  const here = dirname(fileURLToPath(import.meta.url));
  void here;
  const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
  mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, "entry.png");
  writeFileSync(outPath, png);
  const hash = createHash("sha256").update(png).digest("hex");
  console.log(`wrote ${outPath} ${W}x${H} ${png.length} bytes sha256=${hash}`);
}

main();
