'use strict';
// Copy the bundled woff2 files out of @fontsource into renderer/fonts with the
// names styles.css expects. Keeps the app fully offline (no CDN at runtime).
const fs = require('fs');
const path = require('path');

const outDir = path.join(__dirname, 'renderer', 'fonts');
fs.mkdirSync(outDir, { recursive: true });

const map = [
  ['@fontsource/space-grotesk/files/space-grotesk-latin-400-normal.woff2', 'space-grotesk-400.woff2'],
  ['@fontsource/space-grotesk/files/space-grotesk-latin-500-normal.woff2', 'space-grotesk-500.woff2'],
  ['@fontsource/space-grotesk/files/space-grotesk-latin-700-normal.woff2', 'space-grotesk-700.woff2'],
  ['@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2', 'jetbrains-mono-400.woff2'],
];

let ok = 0;
for (const [src, dest] of map) {
  try {
    const from = require.resolve(src);
    fs.copyFileSync(from, path.join(outDir, dest));
    ok++;
  } catch (e) {
    console.warn('font missing (fallback will apply):', dest);
  }
}
console.log(`fonts copied: ${ok}/${map.length}`);
