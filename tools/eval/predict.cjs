// Usage: node predict.cjs <raw.json> <predictions.json>
// Runs the app's own filtering rules (src/domain/storageDetect.ts) over saved raw detector output.
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '../..');
const esbuild = require(path.join(root, 'node_modules/esbuild'));
const [, , rawPath, outPath, imagesDir] = process.argv;
const sharp = imagesDir ? require(path.join(root, 'node_modules/sharp')) : null;

const built = esbuild.buildSync({ entryPoints: [path.join(root, 'src/domain/storageDetect.ts')], bundle: true, format: 'cjs', platform: 'node', write: false });
const mod = { exports: {} };
new Function('module', 'exports', 'require', built.outputFiles[0].text)(mod, mod.exports, require);
const { selectStorage, DEFAULT_FILTER } = mod.exports;
const opts = { ...DEFAULT_FILTER, ...JSON.parse(process.env.OPTS || '{}') };

const raw = JSON.parse(fs.readFileSync(rawPath, 'utf8'));
const out = {};
(async () => {
for (const [name, dets] of Object.entries(raw)) {
  let aspect = 4 / 3;
  if (sharp) { const m = await sharp(path.join(imagesDir, name + '.jpg')).metadata(); aspect = m.width / m.height; }
  out[name] = selectStorage(dets, opts, aspect).map((d) => [d.kind, +d.score.toFixed(2), +d.box.x0.toFixed(3), +d.box.y0.toFixed(3), +d.box.x1.toFixed(3), +d.box.y1.toFixed(3), d.onTopOf ? 1 : 0]);
}
fs.writeFileSync(outPath, JSON.stringify(out));
if (!process.env.QUIET) console.log('predictions for', Object.keys(out).length, 'images,', Object.values(out).reduce((s, a) => s + a.length, 0), 'pieces');
})();
