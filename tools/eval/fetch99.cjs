// Usage: node fetch99.cjs <outDir> <count> [perListing]
// Downloads photos from current 99.co HDB resale listings for LOCAL detector testing only.
// Listing photos are copyrighted: keep them out of the repository.
const fs = require('fs');
const path = require('path');
const [, , outDir, countArg, perArg] = process.argv;
const want = Number(countArg || 100);
const perListing = Number(perArg || 4);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = (u) => fetch(u, { headers: { 'User-Agent': UA } });
const decode = (s) => s.replace(/\\u002F/g, '/').replace(/\\\//g, '/').replace(/&amp;/g, '&').replace(/\\u0026/g, '&');

(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const links = new Set();
  for (const p of ['https://www.99.co/singapore/sale/hdb', 'https://www.99.co/singapore/sale/hdb?page_num=2', 'https://www.99.co/singapore/sale/hdb?page_num=3']) {
    try {
      const html = await (await get(p)).text();
      for (const l of html.match(/\/singapore\/sale\/property\/[a-zA-Z0-9_-]+/g) || []) links.add(l);
    } catch { /* next page */ }
    await sleep(2000);
  }
  console.log('listings found', links.size);
  const manifest = [];
  const seen = new Set();
  for (const link of links) {
    if (manifest.length >= want) break;
    let html;
    try { html = decode(await (await get('https://www.99.co' + link)).text()); } catch { continue; }
    await sleep(2000);
    // Full-size gallery variants only (800x600), one per photo id, in page order.
    const urls = [];
    for (const u of html.match(/https:\/\/pic2\.99\.co\/v3\/[A-Za-z0-9]+\?[^"'\\\s<)]+/g) || []) {
      const id = u.match(/v3\/([A-Za-z0-9]+)/)[1];
      if (!/width=800/.test(u) || seen.has(id)) continue;
      seen.add(id);
      urls.push(u);
    }
    // Skip the cover photo (often the block exterior) and take the next few.
    let taken = 0;
    for (const u of urls.slice(1)) {
      if (taken >= perListing || manifest.length >= want) break;
      try {
        const r = await get(u);
        const buf = Buffer.from(await r.arrayBuffer());
        if (r.ok && buf.length > 15000) {
          const name = `img${String(manifest.length + 1).padStart(3, '0')}`;
          fs.writeFileSync(path.join(outDir, name + '.jpg'), buf);
          manifest.push({ name, listing: link });
          fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 1));
          taken++;
        }
      } catch { /* skip */ }
      await sleep(1200);
    }
  }
  console.log('downloaded', manifest.length, 'from', new Set(manifest.map((m) => m.listing)).size, 'listings');
})();
