/**
 * APEX Admin console — local / simple production static server (zero dependencies)
 *
 *   node server.js             -> http://localhost:8081
 *   PORT=9000 node server.js   -> custom port
 *
 * Serves only public/. Server code, tests and docs live outside it and can
 * never be requested.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 8081;
const ROOT = path.resolve(__dirname, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2'
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'X-Robots-Tag': 'noindex, nofollow',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
};

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS });
  res.end(body);
}

const server = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method Not Allowed');

  let reqPath;
  try {
    reqPath = decodeURIComponent(req.url.split('?')[0]);
  } catch (e) {
    return send(res, 400, 'Bad Request');
  }
  if (reqPath.endsWith('/')) reqPath += 'index.html';

  const filePath = path.resolve(ROOT, '.' + reqPath);
  if (!filePath.startsWith(ROOT + path.sep)) return send(res, 403, 'Forbidden');

  let stat = null;
  try {
    stat = fs.statSync(filePath);
  } catch (e) {}
  if (!stat || !stat.isFile()) return send(res, 404, '404 Not Found');

  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    ...SECURITY_HEADERS,
    'Cache-Control': /\.(png|woff2)$/.test(ext) ? 'public, max-age=604800' : 'no-cache'
  });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(filePath)
    .on('error', () => res.destroy())
    .pipe(res);
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Try: PORT=9000 node server.js`);
    process.exit(1);
  }
  throw err;
});

server.listen(PORT, '0.0.0.0', () => console.log(`APEX Admin running at http://localhost:${PORT}`));
