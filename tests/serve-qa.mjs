// Test-only HTTP origin. Expose the QA assets, never the live registration module.
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {extname} from 'node:path';
import {createRuntime} from '../server/runtime.mjs';

const runtime = createRuntime({});
const root = new URL('../public/', import.meta.url);
const {headers} = JSON.parse(await readFile(new URL('vercel.json', root)));
const assets = new Set(JSON.parse(await readFile(new URL('../scripts/qa-files.json', import.meta.url))));
const types = {
  '.html': 'text/html', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.mjs': 'text/javascript', '.js': 'text/javascript', '.webmanifest': 'application/manifest+json',
};
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  for (const rule of headers) {
    if (rule.source === '/(.*)' || rule.source === path) {
      for (const {key, value} of rule.headers) res.setHeader(key, value);
    }
  }
  if (path.startsWith('/api/')) {
    const reply = await runtime({path, method: req.method});
    res.writeHead(reply.status, reply.headers);
    res.end(JSON.stringify(reply.body));
    return;
  }
  const file = path === '/' ? 'index.html' : path.slice(1);
  const type = types[extname(file)];
  if (type && assets.has(file) && file !== 'registration-live.mjs') {
    try {
      const body = await readFile(new URL(file, root));
      res.writeHead(200, {'Content-Type': type + '; charset=utf-8'});
      res.end(body);
      return;
    } catch { /* Missing QA asset. */ }
  }
  res.writeHead(404);
  res.end();
});
server.listen(0, '127.0.0.1', () => console.log('http://127.0.0.1:' + server.address().port + '/'));
process.stdin.resume();
process.stdin.on('end', () => server.close());
