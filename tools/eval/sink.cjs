// Usage: node sink.cjs <outFile>   — accepts one POST on http://localhost:5199 and writes the body to outFile, then exits.
const http = require('http');
const fs = require('fs');
const out = process.argv[2];
http
  .createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', '*');
    if (req.method !== 'POST') return res.end('ok');
    const parts = [];
    req.on('data', (d) => parts.push(d));
    req.on('end', () => {
      fs.writeFileSync(out, Buffer.concat(parts));
      res.end('saved');
      console.log('saved', Buffer.concat(parts).length);
      setTimeout(() => process.exit(0), 200);
    });
  })
  .listen(5199, '127.0.0.1');
