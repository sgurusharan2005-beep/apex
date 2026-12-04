/**
 * APEX Multi-App Local Static Server (Player App + Partner Portal)
 *
 *   node server.js            -> http://localhost:8080/apex-pwa/  &  http://localhost:8080/apex-partner/
 *   PORT=3000 node server.js  -> custom port
 */
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 8080;
const baseDir = path.resolve(__dirname);

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};

const BLOCKED = [
  /^\/\.git\//,
  /^\/\.github\//,
  /^\/node_modules\//,
  /^\/server\.js$/,
  /^\/package/,
  /^\/DB_ANALYSIS\.md$/,
  /^\/SRS\.md$/,
  /^\/README\.md$/,
  /^\/apex-pwa\/test-/,
  /^\/apex-pwa\/run-all-tests\.js$/,
  /^\/apex-pwa\/build-production\.js$/,
  /^\/apex-pwa\/server\.js$/,
  /^\/apex-pwa\/sql\//,
  /^\/apex-pwa\/docs\//,
  /^\/apex-pwa\/dist\//,
  /^\/apex-partner\/dist\//
];

function send(res, status, body, type = 'text/plain; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type });
  res.end(body);
}

const server = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return send(res, 405, 'Method Not Allowed');
  }

  let reqPath;
  try {
    reqPath = decodeURIComponent(req.url.split('?')[0]);
  } catch (e) {
    return send(res, 400, 'Bad Request');
  }

  if (reqPath === '' || reqPath === '/') {
    res.writeHead(302, { Location: '/apex-pwa/' });
    return res.end();
  }
  if (reqPath === '/apex-pwa' || reqPath === '/apex-partner') {
    res.writeHead(302, { Location: `${reqPath}/` });
    return res.end();
  }
  if (reqPath === '/apex-pwa/') reqPath = '/apex-pwa/index.html';
  if (reqPath === '/apex-partner/') reqPath = '/apex-partner/index.html';

  if (BLOCKED.some((re) => re.test(reqPath))) {
    return send(res, 404, '404 Not Found');
  }

  let filePath = path.resolve(baseDir, '.' + reqPath);
  if (filePath !== baseDir && !filePath.startsWith(baseDir + path.sep)) {
    return send(res, 403, 'Forbidden');
  }

  let stat = null;
  try {
    stat = fs.statSync(filePath);
  } catch (e) {}

  if (!stat || stat.isDirectory()) {
    if (!path.extname(filePath)) {
      if (reqPath.startsWith('/apex-partner/')) {
        filePath = path.join(baseDir, 'apex-partner', 'index.html');
      } else {
        filePath = path.join(baseDir, 'apex-pwa', 'index.html');
      }
    } else {
      return send(res, 404, '404 Not Found');
    }
  }

  const ext = path.extname(filePath).toLowerCase();
  const headers = {
    'Content-Type': mimeTypes[ext] || 'application/octet-stream',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Cache-Control': /\.(png|jpe?g|gif|webp|woff2|ico)$/.test(ext) ? 'public, max-age=604800' : 'no-cache'
  };

  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  const stream = fs.createReadStream(filePath);
  stream.on('error', () => {
    if (!res.headersSent) send(res, 500, 'Server Error');
    else res.destroy();
  });
  stream.pipe(res);
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use.`);
    process.exit(1);
  }
  throw err;
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`APEX multi-app server running at http://localhost:${PORT}/apex-pwa/ and http://localhost:${PORT}/apex-partner/`);
});
