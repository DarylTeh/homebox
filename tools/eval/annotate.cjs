// Usage: node annotate.cjs <detections.json> <imagesDir> <outDir>
// Draws the detected boxes onto 640px-wide copies of the test photos so results can be inspected.
const fs = require('fs');
const path = require('path');
const sharp = require(path.resolve(__dirname, '../../node_modules/sharp'));

const [, , jsonPath, imagesDir, outDir] = process.argv;
const data = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
const colors = ['#e6194b', '#3cb44b', '#0082c8', '#f58231', '#911eb4', '#008080', '#aa6e28', '#000080', '#808000', '#ff00ff'];
fs.mkdirSync(outDir, { recursive: true });

(async () => {
  for (const [name, dets] of Object.entries(data)) {
    const src = path.join(imagesDir, name + '.jpg');
    const meta = await sharp(src).metadata();
    const W = 640;
    const H = Math.round((meta.height / meta.width) * W);
    const boxes = dets
      .map(([kind, score, x0, y0, x1, y1, stacked], i) => {
        const c = colors[i % colors.length];
        const x = x0 * W, y = y0 * H, w = (x1 - x0) * W, h = (y1 - y0) * H;
        const label = `${i + 1} ${kind} ${score}${stacked ? ' (on)' : ''}`;
        return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="none" stroke="${c}" stroke-width="4"/>` +
          `<rect x="${x}" y="${y}" width="${label.length * 8 + 8}" height="18" fill="${c}"/>` +
          `<text x="${x + 4}" y="${y + 13}" font-family="Arial" font-size="13" font-weight="bold" fill="#fff">${label}</text>`;
      })
      .join('');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${boxes}</svg>`;
    await sharp(src).resize(W, H).composite([{ input: Buffer.from(svg) }]).jpeg({ quality: 70 }).toFile(path.join(outDir, name + '.jpg'));
  }
  console.log('annotated', Object.keys(data).length);
})();
