import {createServer} from 'node:http';
import {pathToFileURL} from 'node:url';
import {createRuntime} from './runtime.mjs';

const MAX_BODY_BYTES = 16 * 1024;

function reject(res, status) {
  res.writeHead(status, {'Cache-Control': 'no-store'});
  res.end();
}

export function createApiServer(handler = createRuntime(), listen = createServer) {
  return listen(async (req, res) => {
    try {
      const path = new URL(req.url, 'http://localhost').pathname;
      let body;
      if (req.method === 'POST' && path !== '/api/config') {
        let size = 0;
        const chunks = [];
        for await (const chunk of req) {
          size += chunk.length;
          if (size > MAX_BODY_BYTES) return reject(res, 413);
          chunks.push(chunk);
        }
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          return reject(res, 400);
        }
      }
      const result = await handler({method: req.method, path, headers: req.headers, body});
      if (result.cookies.length) res.setHeader('Set-Cookie', result.cookies);
      res.writeHead(result.status, result.headers);
      res.end(JSON.stringify(result.body));
    } catch {
      reject(res, 500);
    }
  });
}

// Keep the adapter behind a trusted same-origin HTTPS reverse proxy.
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  createApiServer().listen(Number(process.env.PORT || 8080), '127.0.0.1');
}
