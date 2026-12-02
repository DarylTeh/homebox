// Usage: node score.cjs <gtDir> <predictions.json> [detail.txt]
// Scores detector output against the hand-labelled baseline.
//   predictions.json: { img001: [[kind, score, x0, y0, x1, y1, stacked], ...], ... }
const fs = require('fs');
const path = require('path');
const [, , gtDir, predPath, detailPath] = process.argv;

const gt = {};
for (const f of fs.readdirSync(gtDir).filter((f) => f.endsWith('.json'))) Object.assign(gt, JSON.parse(fs.readFileSync(path.join(gtDir, f), 'utf8')));
const pred = JSON.parse(fs.readFileSync(predPath, 'utf8'));

const FAMILY = { table: 'surface', counter: 'surface', cabinet: 'case', drawers: 'case', cupboard: 'case', fridge: 'case', shelf: 'shelving', rack: 'shelving', shoe_rack: 'shelving' };
const area = (b) => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
const inter = (a, b) => area([Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])]);
const iou = (a, b) => { const i = inter(a, b); return i / (area(a) + area(b) - i || 1); };
const centre = (b) => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
const has = (b, p) => p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3];
// A match: decent overlap, or each box contains the other's centre (hand-drawn boxes are approximate).
// Also the same piece drawn to a different extent (a dresser with or without its mirror): one box mostly inside the other and not tiny beside it.
const nested = (a, b) => inter(a, b) / Math.min(area(a), area(b)) >= 0.7 && Math.min(area(a), area(b)) / Math.max(area(a), area(b)) >= 0.25;
const matches = (a, b) => iou(a, b) >= 0.3 || (has(a, centre(b)) && has(b, centre(a))) || nested(a, b);

let tp = 0, fp = 0, fn = 0, fnSure = 0, gtSure = 0, kindOk = 0, familyOk = 0, perfect = 0, images = 0, negFp = 0, negatives = 0;
const fnByKind = {}, fpByKind = {}, detail = [];
for (const name of Object.keys(gt).sort()) {
  const g = gt[name];
  const p = (pred[name] || []).filter((d) => d[1] >= Number(process.env.MIN || 0)).map((d) => ({ kind: d[0], score: d[1], box: d.slice(2, 6), used: false }));
  const pieces = g.interior ? g.pieces : [];
  images++;
  if (!g.interior) { negatives++; negFp += p.length; }
  const pairs = [];
  pieces.forEach((gp, gi) => p.forEach((pp, pi) => { if (matches(gp.box, pp.box)) pairs.push([iou(gp.box, pp.box), gi, pi]); }));
  pairs.sort((a, b) => b[0] - a[0]);
  const gUsed = new Set();
  const lines = [];
  for (const [, gi, pi] of pairs) {
    if (gUsed.has(gi) || p[pi].used) continue;
    gUsed.add(gi); p[pi].used = true; tp++;
    if (pieces[gi].kind === p[pi].kind) kindOk++;
    if (FAMILY[pieces[gi].kind] === FAMILY[p[pi].kind]) familyOk++;
    else lines.push(`    type: baseline ${pieces[gi].kind} vs app ${p[pi].kind} (${pieces[gi].note || ''})`);
  }
  let missed = 0;
  pieces.forEach((gp, gi) => {
    if (gp.sure) gtSure++;
    if (gUsed.has(gi)) return;
    fn++; missed++; if (gp.sure) fnSure++;
    fnByKind[gp.kind] = (fnByKind[gp.kind] || 0) + 1;
    lines.push(`    MISSED ${gp.kind}${gp.sure ? '' : ' (unsure)'} [${gp.box.join(',')}] ${gp.note || ''}`);
  });
  let extra = 0;
  for (const pp of p) if (!pp.used) { fp++; extra++; fpByKind[pp.kind] = (fpByKind[pp.kind] || 0) + 1; lines.push(`    EXTRA ${pp.kind} ${pp.score} [${pp.box.join(',')}]`); }
  if (!missed && !extra) perfect++;
  detail.push(`${name} ${g.interior ? '' : '(not interior) '}${g.scene || ''}  baseline ${pieces.length}, app ${p.length}${lines.length ? '\n' + lines.join('\n') : '  OK'}`);
}
const pct = (a, b) => (b ? ((100 * a) / b).toFixed(1) + '%' : 'n/a');
const out = [
  `images ${images} (${negatives} not interior)   baseline pieces ${tp + fn} (${gtSure} sure)   app proposals ${tp + fp}`,
  `recall     ${pct(tp, tp + fn)}  (${tp}/${tp + fn})   on "sure" pieces: ${pct(gtSure - fnSure, gtSure)}`,
  `precision  ${pct(tp, tp + fp)}  (${tp}/${tp + fp})`,
  `type right ${pct(kindOk, tp)} exact, ${pct(familyOk, tp)} same family (of matched pieces)`,
  `images with nothing missed and nothing extra: ${perfect}/${images}`,
  `false proposals on non-interior images: ${negFp}`,
  `missed by kind: ${JSON.stringify(fnByKind)}`,
  `extra by kind:  ${JSON.stringify(fpByKind)}`,
].join('\n');
console.log(out);
if (detailPath) fs.writeFileSync(detailPath, out + '\n\n' + detail.join('\n'));
