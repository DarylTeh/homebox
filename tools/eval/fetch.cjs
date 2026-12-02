// Usage: node fetch.cjs <outDir> <count>
// Downloads interior photos from Wikimedia Commons (openly licensed) for local detector testing.
const fs = require('fs');
const path = require('path');
const [, , outDir, countArg] = process.argv;
const want = Number(countArg || 100);
const UA = 'HomeBoxLocalTest/0.1 (local detector evaluation)';
const queries = [
  'apartment interior living room', 'bedroom interior wardrobe', 'modern kitchen interior cabinets', 'home office desk interior',
  'dining room interior sideboard', 'HDB flat interior', 'condominium interior Singapore', 'study room bookshelf interior',
  'children bedroom interior', 'walk-in closet', 'hallway cabinet interior', 'utility room shelves', 'living room TV console',
  'bedroom chest of drawers', 'kitchen pantry cupboard interior', 'student room desk shelves', 'apartment bedroom interior',
  'small apartment interior', 'flat interior kitchen', 'home interior shelving',
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(q) {
  const u = new URL('https://commons.wikimedia.org/w/api.php');
  const p = { action: 'query', generator: 'search', gsrsearch: `filetype:bitmap ${q}`, gsrnamespace: '6', gsrlimit: '20', prop: 'imageinfo', iiprop: 'url|mime|size', iiurlwidth: '1024', format: 'json' };
  for (const [k, v] of Object.entries(p)) u.searchParams.set(k, v);
  const r = await fetch(u, { headers: { 'User-Agent': UA } });
  const j = await r.json();
  return Object.values(j.query?.pages ?? {}).sort((a, b) => a.index - b.index);
}

(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const seen = new Set();
  const manifest = [];
  outer: for (let round = 0; round < 2; round++) {
    for (const q of queries) {
      let pages = [];
      try { pages = await api(q); } catch { continue; }
      let taken = 0;
      for (const pg of pages) {
        const ii = pg.imageinfo?.[0];
        if (!ii || !/jpeg/.test(ii.mime) || ii.width < 900 || seen.has(pg.title)) continue;
        if (ii.width / ii.height > 2.2 || ii.height / ii.width > 2.2) continue; // panoramas
        seen.add(pg.title);
        const name = `img${String(manifest.length + 1).padStart(3, '0')}`;
        let ok = false;
        for (let attempt = 0; attempt < 4 && !ok; attempt++) {
          try {
            const r = await fetch(ii.thumburl, { headers: { 'User-Agent': UA } });
            const buf = Buffer.from(await r.arrayBuffer());
            if (r.ok && buf.length > 20000) {
              fs.writeFileSync(path.join(outDir, name + '.jpg'), buf);
              ok = true;
            } else await sleep(4000 * (attempt + 1));
          } catch { await sleep(4000); }
        }
        await sleep(1500);
        if (!ok) continue;
        manifest.push({ name, title: pg.title, query: q });
        fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 1));
        if (manifest.length >= want) break outer;
        if (++taken >= (round === 0 ? 6 : 12)) break;
      }
    }
  }
  console.log('downloaded', manifest.length);
})();
