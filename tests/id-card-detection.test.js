import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";

function loadStudio() {
  const src = readFileSync("apps/customer-portal/image-studio.js", "utf8");
  const sandbox = {
    window: {},
    document: { createElement: () => { throw new Error("DOM not used in headless CV test"); } },
    Math, Array, Uint8Array, Uint32Array, Int32Array, Float32Array, Float64Array, Set, Map,
  };
  vm.runInNewContext(src, sandbox);
  return sandbox.window.PrintSetuImageStudio;
}

function pointInPoly(px, py, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1];
    const xj = poly[j][0], yj = poly[j][1];
    const intersect = ((yi > py) !== (yj > py)) && (px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-9) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

function renderCardScene({
  w = 400,
  h = 300,
  quad,
  bgFn,
  cardBase = [248, 248, 246],
  accent = [235, 130, 40],
  accent2 = [25, 135, 70],
  rounded = true,
  shadow = false,
  blankDecoyQuad = null,
}) {
  const rgba = new Uint8ClampedArray(w * h * 4);
  const cx = (quad[0][0] + quad[1][0] + quad[2][0] + quad[3][0]) / 4;
  const cy = (quad[0][1] + quad[1][1] + quad[2][1] + quad[3][1]) / 4;

  // Inverse bilinear map via quick iterative Newton or simple affine approx for content drawing
  const ux = quad[1][0] - quad[0][0], uy = quad[1][1] - quad[0][1];
  const vx = quad[3][0] - quad[0][0], vy = quad[3][1] - quad[0][1];
  const det = ux * vy - uy * vx;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let [r, g, b] = bgFn(x, y);
      // Optional blank decoy patch (tests content-awareness)
      if (blankDecoyQuad && pointInPoly(x, y, blankDecoyQuad)) {
        r = cardBase[0]; g = cardBase[1]; b = cardBase[2];
      }
      if (pointInPoly(x, y, quad)) {
        const dx = x - quad[0][0], dy = y - quad[0][1];
        const u = (dx * vy - dy * vx) / det;
        const v = (ux * dy - uy * dx) / det;
        // Trim rounded CR80 corners slightly so test checks real rounded ID cards
        const inCorner = rounded && (
          (u < 0.06 && v < 0.09 && Math.hypot((0.06 - u) / 0.06, (0.09 - v) / 0.09) > 1) ||
          (u > 0.94 && v < 0.09 && Math.hypot((u - 0.94) / 0.06, (0.09 - v) / 0.09) > 1) ||
          (u < 0.06 && v > 0.91 && Math.hypot((0.06 - u) / 0.06, (v - 0.91) / 0.09) > 1) ||
          (u > 0.94 && v > 0.91 && Math.hypot((u - 0.94) / 0.06, (v - 0.91) / 0.09) > 1)
        );
        if (!inCorner) {
          r = cardBase[0]; g = cardBase[1]; b = cardBase[2];
          // Top tricolor / header band
          if (v > 0.07 && v < 0.21 && u > 0.06 && u < 0.94) {
            [r, g, b] = v < 0.14 ? accent : accent2;
          }
          // Photo box
          if (u > 0.08 && u < 0.30 && v > 0.30 && v < 0.74) {
            [r, g, b] = [68, 92, 130];
            if (u > 0.14 && u < 0.24 && v > 0.37 && v < 0.56) [r, g, b] = [212, 170, 140];
          }
          // Text lines & ID number stripes
          for (const lv of [0.36, 0.45, 0.54, 0.65, 0.80]) {
            if (Math.abs(v - lv) < 0.022 && u > (lv > 0.75 ? 0.22 : 0.36) && u < (lv > 0.75 ? 0.78 : 0.88)) {
              const gap = Math.sin(u * 65 + lv * 100) > -0.65;
              if (gap) [r, g, b] = [32, 36, 44];
            }
          }
        }
      }
      if (shadow) {
        const s = 0.78 + 0.22 * (x / w);
        r *= s; g *= s; b *= s;
      }
      // Subtle deterministic noise
      const n = (((x * 374761393 + y * 668265263) ^ (x * y)) & 15) - 7;
      const i = (y * w + x) * 4;
      rgba[i] = Math.max(0, Math.min(255, r + n * 0.45));
      rgba[i + 1] = Math.max(0, Math.min(255, g + n * 0.45));
      rgba[i + 2] = Math.max(0, Math.min(255, b + n * 0.45));
      rgba[i + 3] = 255;
    }
  }
  return { rgba, w, h, cx, cy };
}

function makeRotatedQuad(cx, cy, cw, ch, deg) {
  const a = (deg * Math.PI) / 180;
  const ca = Math.cos(a), sa = Math.sin(a);
  const hw = cw / 2, hh = ch / 2;
  return [
    [cx - hw * ca + hh * sa, cy - hw * sa - hh * ca],
    [cx + hw * ca + hh * sa, cy + hw * sa - hh * ca],
    [cx + hw * ca - hh * sa, cy + hw * sa + hh * ca],
    [cx - hw * ca - hh * sa, cy - hw * sa + hh * ca],
  ];
}

function cornerError(studio, got, expected) {
  const a = studio.orderQuad(got);
  const b = studio.orderQuad(expected);
  const dists = a.map((p, i) => Math.hypot(p[0] - b[i][0], p[1] - b[i][1]));
  return {
    avg: dists.reduce((s, d) => s + d, 0) / 4,
    max: Math.max(...dists),
  };
}

test("ID card v2 detector accurately finds all 4 corners & orientation across realistic challenging photos", () => {
  const studio = loadStudio();
  const cases = [
    {
      name: "Rounded Aadhaar-style card on textured wood desk",
      w: 400, h: 300,
      quad: makeRotatedQuad(200, 150, 222, 140, 0),
      bgFn: (x, y) => [118 + Math.sin(y * 0.35) * 14, 78 + Math.sin(y * 0.35 + 1) * 10, 48 + Math.cos(x * 0.1) * 6],
      orient: "landscape",
      maxErr: 9,
    },
    {
      name: "Tilted 18° white card with shadow gradient",
      w: 400, h: 300,
      quad: makeRotatedQuad(204, 152, 228, 144, 18),
      bgFn: () => [62, 68, 78],
      shadow: true,
      orient: "landscape",
      maxErr: 10,
    },
    {
      name: "Perspective trapezoid card (angled phone shot)",
      w: 400, h: 300,
      quad: [[102, 74], [296, 82], [326, 222], [74, 214]],
      bgFn: () => [82, 92, 108],
      orient: "landscape",
      maxErr: 12,
    },
    {
      name: "Colored blue ID card on equal-luminance grey surface (hue edge)",
      w: 400, h: 300,
      quad: makeRotatedQuad(200, 150, 222, 140, -7),
      cardBase: [110, 165, 225],
      accent: [20, 60, 140],
      accent2: [240, 240, 245],
      // Luminance ~154 matches cardBase luminance ~155!
      bgFn: () => [166, 152, 134],
      orient: "landscape",
      maxErr: 12,
    },
    {
      name: "Portrait CR80 ID badge tilted -12°",
      w: 320, h: 400,
      quad: makeRotatedQuad(160, 200, 148, 234, -12),
      bgFn: () => [70, 74, 82],
      orient: "portrait",
      maxErr: 11,
    },
    {
      name: "White card on light off-white table (low contrast)",
      w: 400, h: 300,
      quad: makeRotatedQuad(200, 150, 230, 145, 5),
      cardBase: [250, 250, 248],
      bgFn: () => [212, 208, 200],
      orient: "landscape",
      maxErr: 13,
    },
    {
      name: "Dark card on light desk rotated 32°",
      w: 400, h: 300,
      quad: makeRotatedQuad(200, 150, 216, 136, 32),
      cardBase: [38, 48, 68],
      accent: [230, 180, 50],
      accent2: [220, 230, 240],
      bgFn: () => [225, 222, 214],
      orient: "landscape",
      maxErr: 11,
    },
    {
      name: "ID card picked over identical-size blank glossy decoy",
      w: 440, h: 300,
      quad: makeRotatedQuad(130, 150, 174, 110, 0),
      blankDecoyQuad: makeRotatedQuad(320, 150, 174, 110, 0),
      bgFn: () => [66, 72, 82],
      orient: "landscape",
      maxErr: 8,
    },
    {
      name: "Portrait pastel gradient ID card on multi-color woven carpet",
      w: 240, h: 420,
      quad: makeRotatedQuad(112, 248, 108, 172, -1),
      cardBase: [204, 198, 206],
      accent: [215, 165, 155],
      accent2: [140, 202, 185],
      bgFn: (x, y) => {
        const weave = Math.sin(x * 1.1 + y * 0.35) * Math.cos(y * 1.05 - x * 0.25) * 28;
        if (y < 140 && x > 140) return [218 + weave, 148 + weave * 0.7, 192 + weave * 0.8];
        if (y < 230) return [178 + weave, 156 + weave * 0.8, 72 + weave * 0.4];
        return [122 + weave, 86 + weave * 0.7, 56 + weave * 0.4];
      },
      orient: "portrait",
      maxErr: 12,
    },
  ];

  const report = [];
  for (const tc of cases) {
    const { rgba, w, h } = renderCardScene(tc);
    const t0 = performance.now();
    const res = studio.detectCardQuadFromRgba(rgba, w, h);
    const ms = Math.round(performance.now() - t0);
    assert.ok(res, `Failed to detect card in case: ${tc.name}`);
    const err = cornerError(studio, res.quad, tc.quad);
    report.push(`${tc.name} | ${res.method} | conf=${res.confidence} | avgErr=${err.avg.toFixed(1)}px | maxErr=${err.max.toFixed(1)}px | ${ms}ms`);
    assert.equal(res.orientation, tc.orient, `Wrong orientation for "${tc.name}": got ${res.orientation}, expected ${tc.orient}`);
    assert.ok(err.max <= tc.maxErr, `Corner error too high for "${tc.name}": max=${err.max.toFixed(1)}px > ${tc.maxErr}px (got=${JSON.stringify(res.quad.map(p=>p.map(Math.round)))}, exp=${JSON.stringify(tc.quad.map(p=>p.map(Math.round)))})`);
  }
  console.log("ID Card CV Benchmark:\n  " + report.join("\n  "));
});

test("ID card v2 orderQuad stays consistent across 35° rotation and tools-id-scanner exposes confidence & loupe", () => {
  const studio = loadStudio();
  const q = makeRotatedQuad(200, 150, 220, 138, 35);
  const shuffled = [q[2], q[0], q[3], q[1]];
  const ord = studio.orderQuad(shuffled);
  assert.equal(ord.length, 4);
  // Check clockwise orientation (positive shoelace area in screen coords)
  const cross = (ord[1][0] - ord[0][0]) * (ord[2][1] - ord[0][1]) - (ord[1][1] - ord[0][1]) * (ord[2][0] - ord[0][0]);
  assert.ok(cross > 0, "orderQuad must return clockwise [TL, TR, BR, BL]");

  const scanner = readFileSync("apps/customer-portal/tools-id-scanner.js", "utf8");
  const studioSrc = readFileSync("apps/customer-portal/image-studio.js", "utf8");
  assert.match(studioSrc, /zoom = 2\.4/);
  assert.match(studioSrc, /_refineQuadToEdges/);
  assert.match(studioSrc, /_findHoughCardQuads/);
  assert.match(scanner, /4 corners auto-detected/);
  assert.match(scanner, /quad: null, warped: null, rot: 0/);
});
