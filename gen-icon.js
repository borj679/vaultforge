'use strict';
// Pure-JS icon generator (no native deps): rasterize the VaultForge mark into
// PNGs at several sizes, then pack them into assets/icon.ico. Also writes a
// 256px assets/icon.png used as the in-app / window icon.
const fs = require('fs');
const path = require('path');
const { PNG } = require('pngjs');
const pngToIco = require('png-to-ico');

// ---- geometry in a 256x256 design space ----
const HEX = [ [128,64],[188,98],[188,158],[128,192],[68,158],[68,98] ];
const CENTER = [128, 128];
const HEX_INNER = HEX.map(([x,y]) => [
  CENTER[0] + (x - CENTER[0]) * 0.865,
  CENTER[1] + (y - CENTER[1]) * 0.865,
]);
const TICKS = [ // L-shaped registration marks: list of rects [x,y,w,h]
  [40,40,26,5],[40,40,5,26],
  [190,40,26,5],[211,40,5,26],
  [40,211,26,5],[40,190,5,26],
  [190,211,26,5],[211,190,5,26],
];

const C = {
  bgTop:[23,39,44], bgBot:[14,21,24],
  line:[46,65,71], amber:[242,163,60],
};

function insideConvex(px, py, poly) {
  let sign = 0;
  for (let i = 0; i < poly.length; i++) {
    const [ax, ay] = poly[i];
    const [bx, by] = poly[(i + 1) % poly.length];
    const cross = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
    const s = Math.sign(cross);
    if (s !== 0) { if (sign === 0) sign = s; else if (s !== sign) return false; }
  }
  return true;
}
function insideRoundRect(px, py, x, y, w, h, r) {
  if (px < x || py < y || px > x + w || py > y + h) return false;
  const rx = Math.min(Math.max(px, x + r), x + w - r);
  const ry = Math.min(Math.max(py, y + r), y + h - r);
  const dx = px - rx, dy = py - ry;
  return dx * dx + dy * dy <= r * r;
}
function insideRect(px, py, [x, y, w, h]) {
  return px >= x && py >= y && px <= x + w && py <= y + h;
}
function distSeg(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  const cx = ax + t * dx, cy = ay + t * dy;
  return Math.hypot(px - cx, py - cy);
}

// color at a design-space point -> [r,g,b,a] (0..255)
function sample(x, y) {
  if (!insideRoundRect(x, y, 6, 6, 244, 244, 52)) return [0, 0, 0, 0];
  // corner ticks
  for (const t of TICKS) if (insideRect(x, y, t)) return [...C.amber, 255];
  // core circle
  if (Math.hypot(x - 128, y - 120) <= 22) return [...C.amber, 255];
  // stem capsule
  if (distSeg(x, y, 128, 142, 128, 172) <= 6) return [...C.amber, 255];
  // hexagon ring
  if (insideConvex(x, y, HEX) && !insideConvex(x, y, HEX_INNER)) return [...C.line, 255];
  // background gradient
  const t = Math.min(1, Math.max(0, (y - 6) / 244));
  return [
    Math.round(C.bgTop[0] + (C.bgBot[0] - C.bgTop[0]) * t),
    Math.round(C.bgTop[1] + (C.bgBot[1] - C.bgTop[1]) * t),
    Math.round(C.bgTop[2] + (C.bgBot[2] - C.bgTop[2]) * t),
    255,
  ];
}

function render(size) {
  const png = new PNG({ width: size, height: size });
  const scale = 256 / size;
  const SS = 3; // supersampling grid for anti-aliasing
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const dx = (px + (sx + 0.5) / SS) * scale;
          const dy = (py + (sy + 0.5) / SS) * scale;
          const c = sample(dx, dy);
          r += c[0] * c[3]; g += c[1] * c[3]; b += c[2] * c[3]; a += c[3];
        }
      }
      const n = SS * SS;
      const idx = (size * py + px) << 2;
      const af = a / n;
      png.data[idx]     = a ? Math.round(r / a) : 0;
      png.data[idx + 1] = a ? Math.round(g / a) : 0;
      png.data[idx + 2] = a ? Math.round(b / a) : 0;
      png.data[idx + 3] = Math.round(af);
    }
  }
  return PNG.sync.write(png);
}

(async () => {
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const buffers = sizes.map(render);
  fs.writeFileSync(path.join(__dirname, 'assets', 'icon.ico'), await pngToIco(buffers));
  fs.writeFileSync(path.join(__dirname, 'assets', 'icon.png'), buffers[buffers.length - 1]);
  console.log('icon.ico + icon.png generated');
})().catch((e) => { console.error('icon generation failed:', e.message); process.exit(1); });
