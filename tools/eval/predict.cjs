// Usage: node predict.cjs <raw.json> <predictions.json>
// Runs the app's own filtering rules (src/domain/storageDetect.ts) over saved raw detector output.
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '../..');
const esbuild = require(path.join(root, 'node_modules/esbuild'));
const [, , rawPath, outPath] = process.argv;

const built = esbuild.buildSync({ entryPoints: [path.join(root, 'src/domain/storageDetect.ts')], bundle: true, format: 'cjs', platform: 'node', write: false });
const mod = { exports: {} };
new Function('module', 'exports', 'require', built.outputFiles[0].text)(mod, mod.exports, require);
const { selectStorage } = mod.exports;

const raw = JSON.parse(fs.readFileSync(rawPath, 'utf8'));
const out = {};
for (const [name, dets] of Object.entries(raw)) {
  out[name] = selectStorage(dets).map((d) => [d.kind, +d.score.toFixed(2), +d.box.x0.toFixed(3), +d.box.y0.toFixed(3), +d.box.x1.toFixed(3), +d.box.y1.toFixed(3), d.onTopOf ? 1 : 0]);
}
fs.writeFileSync(outPath, JSON.stringify(out));
console.log('predictions for', Object.keys(out).length, 'images,', Object.values(out).reduce((s, a) => s + a.length, 0), 'pieces');
