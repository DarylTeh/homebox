// Usage: node why.cjs <gtDir> <raw.json> <predictions.json>
// For every clear baseline piece the app missed: what did the raw detector say about that spot?
const fs = require('fs');
const path = require('path');
const [, , gtDir, rawPath, predPath] = process.argv;
const gt = {};
for (const f of fs.readdirSync(gtDir).filter((f) => f.endsWith('.json'))) Object.assign(gt, JSON.parse(fs.readFileSync(path.join(gtDir, f), 'utf8')));
const raw = JSON.parse(fs.readFileSync(rawPath, 'utf8'));
const pred = JSON.parse(fs.readFileSync(predPath, 'utf8'));
const area = (b) => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
const inter = (a, b) => area([Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])]);
const iou = (a, b) => { const i = inter(a, b); return i / (area(a) + area(b) - i || 1); };
const centre = (b) => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
const has = (b, p) => p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3];
const nested = (a, b) => inter(a, b) / Math.min(area(a), area(b)) >= 0.7 && Math.min(area(a), area(b)) / Math.max(area(a), area(b)) >= 0.25;
const matches = (a, b) => iou(a, b) >= 0.3 || (has(a, centre(b)) && has(b, centre(a))) || nested(a, b);
const tally = {};
const rows = [];
for (const [name, g] of Object.entries(gt)) {
  if (!g.interior) continue;
  for (const piece of g.pieces) {
    if (!piece.sure) continue;
    if ((pred[name] || []).some((p) => matches(piece.box, p.slice(2, 6)))) continue;
    const near = (raw[name] || []).map((d) => ({ ...d, b: [d.box.x0, d.box.y0, d.box.x1, d.box.y1] })).filter((d) => matches(piece.box, d.b)).sort((a, b) => b.score - a.score);
    const top = near[0];
    const bestStorage = near.find((d) => !/monitor|laptop|keyboard|television|lamp|fan|plant|backpack|bag|box|suitcase|trunk|trash|clothes|pillow|blanket|painting|chair|stool|bench|sofa|armchair|bed$|crib|piano|stove|oven|washing|sink|bathtub|toilet|fireplace|door|window|curtain|mirror|picture|radiator|rug|wall|floor|ceiling|staircase|person/.test(d.label));
    const verdict = !top ? 'model saw nothing there' : !bestStorage ? `model only saw clutter (${top.label} ${top.score})` : top === bestStorage ? `storage label was top (${top.label} ${top.score}) but filtered` : `clutter outranked storage (${top.label} ${top.score} > ${bestStorage.label} ${bestStorage.score})`;
    const key = verdict.replace(/\(.*\)/, '').trim();
    tally[key] = (tally[key] || 0) + 1;
    rows.push(`${name} ${piece.kind} [${piece.box.join(',')}] ${piece.note || ''} => ${verdict}`);
  }
}
console.log(tally);
console.log(rows.join('\n'));
