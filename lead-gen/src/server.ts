#!/usr/bin/env node
import http from 'http';
import { promises as fs } from 'node:fs';
import path from 'path';
import { URL } from 'url';

const PORT = process.env.PORT ? Number(process.env.PORT) : 3456;
const HOST = process.env.HOST || '127.0.0.1';

const ROOT = path.resolve(process.cwd());
const STORAGE_ROOT = path.join(ROOT, 'storage');
const INPUT_PATH = path.join(STORAGE_ROOT, 'key_value_stores', 'default', 'INPUT.json');

function mimeFor(filePath: string) {
  if (filePath.endsWith('.html')) return 'text/html; charset=utf-8';
  if (filePath.endsWith('.js')) return 'application/javascript; charset=utf-8';
  if (filePath.endsWith('.css')) return 'text/css; charset=utf-8';
  if (filePath.endsWith('.json')) return 'application/json; charset=utf-8';
  if (filePath.endsWith('.jsonl')) return 'text/plain; charset=utf-8';
  if (filePath.endsWith('.txt')) return 'text/plain; charset=utf-8';
  return 'application/octet-stream';
}

async function serveStatic(req: http.IncomingMessage, res: http.ServerResponse, urlPath: string) {
  try {
    let target: string;
    if (urlPath === '/' || urlPath === '/index.html') {
      target = path.join(STORAGE_ROOT, 'dashboard', 'index.html');
    } else if (urlPath.startsWith('/storage/')) {
      // Map /storage/... to the workspace storage directory
      // Prevent path traversal by resolving and ensuring it starts with STORAGE_ROOT
      const resolved = path.resolve(ROOT, '.' + urlPath);
      if (!resolved.startsWith(STORAGE_ROOT)) {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        res.end('Forbidden');
        return;
      }
      target = resolved;
    } else {
      // unknown path -> 404
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
      return;
    }

    const stat = await fs.stat(target);
    if (stat.isDirectory()) {
      // try index.html
      target = path.join(target, 'index.html');
    }
    const data = await fs.readFile(target);
    res.writeHead(200, { 'Content-Type': mimeFor(target), 'Access-Control-Allow-Origin': '*' });
    res.end(data);
  } catch (e) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
  }
}

async function handleSaveConfig(req: http.IncomingMessage, res: http.ServerResponse) {
  // Accept only JSON bodies, small limit
  const MAX = 1_000_000; // 1MB
  let received = 0;
  const chunks: Buffer[] = [];
  return new Promise<void>((resolve) => {
    req.on('data', (chunk: Buffer) => {
      received += chunk.length;
      if (received > MAX) {
        res.writeHead(413, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Payload too large' }));
        req.destroy();
        resolve();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', async () => {
      try {
        const body = Buffer.concat(chunks).toString('utf8');
        const payload = JSON.parse(body);
        // Basic validation
        if (!payload || typeof payload !== 'object') throw new Error('Invalid payload');
        if (!payload.boundingBox || typeof payload.boundingBox !== 'object') throw new Error('missing boundingBox');
        const bb = payload.boundingBox;
        for (const k of ['north', 'south', 'east', 'west']) {
          if (typeof bb[k] !== 'number') throw new Error(`boundingBox.${k} must be a number`);
        }
        // ensure directories
        const kvsDir = path.dirname(INPUT_PATH);
        await fs.mkdir(kvsDir, { recursive: true });
        // Atomic write
        const tmp = INPUT_PATH + '.tmp';
        await fs.writeFile(tmp, JSON.stringify(payload, null, 2), 'utf8');
        await fs.rename(tmp, INPUT_PATH);
        res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ ok: true }));
      } catch (err: any) {
        res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ ok: false, error: String(err && err.message ? err.message : err) }));
      }
      resolve();
    });
  });
}

const server = http.createServer(async (req, res) => {
  // Basic CORS preflight support
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  const url = req.url || '/';
  const method = req.method || 'GET';
  if (method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  try {
    if (method === 'POST' && url === '/api/config') {
      await handleSaveConfig(req, res);
      return;
    }
    // Serve static dashboard and storage files
    await serveStatic(req, res, url);
  } catch (e) {
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('Server error');
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Dashboard server listening at http://${HOST}:${PORT}/ - serves storage/ and POST /api/config`);
});
