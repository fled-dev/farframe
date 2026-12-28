// Serves the job folder to the page and receives finished frames. Localhost only.
import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { createServer } from 'node:http';
import { extname } from 'node:path';
import { pipeline } from 'node:stream/promises';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2',
  '.gltf': 'model/gltf+json', '.glb': 'model/gltf-binary',
};

export async function serve(files, partPath) {
  const token = randomUUID();
  const server = createServer(async (req, res) => {
    try {
      const path = decodeURIComponent(new URL(req.url, 'http://x').pathname).slice(1);
      if (req.method === 'POST' && path.startsWith(`${token}/`)) {
        await pipeline(req, createWriteStream(partPath(Number(path.slice(token.length + 1)))));
        res.end();
      } else if (req.method === 'GET' && files.has(path)) {
        res.writeHead(200, { 'content-type': TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream' });
        await pipeline(createReadStream(files.get(path)), res);
      } else if (path === 'favicon.ico') {
        res.writeHead(204).end();
      } else {
        res.writeHead(404).end(`not part of the job: ${path}`);
      }
    } catch (e) {
      if (!res.headersSent) res.writeHead(500).end(e.message); else res.destroy();
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, frameUrl: (i) => `/${token}/${i}`, close: () => { server.closeAllConnections(); server.close(); } };
}
