/**
 * APEX local dev server: player app + admin console on ONE origin.
 *
 *   npm run dev   ->  player app  http://localhost:8080/
 *                     admin       http://localhost:8080/admin/
 *
 * Why: in demo mode (no Supabase keys) both apps keep their data in the
 * browser's localStorage, which is per-origin. Serving them together lets the
 * admin see what players do, and players feel admin decisions (suspensions,
 * verification, announcements, rules) instantly, even across tabs.
 *
 * Development only. In production the apps deploy as two separate sites that
 * share one Supabase database (see apex-admin/README.md). The code stays in two
 * separate folders; this server just mounts both. Zero dependencies.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 8080;
const PLAYER = path.resolve(__dirname, 'apex-pwa');
const ADMIN = path.resolve(__dirname, 'apex-admin', 'public');

const MIME = {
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

// Player-app dev/test files are never served (same rules as apex-pwa/server.js)
const PLAYER_BLOCKED = [/^\/test-/, /^\/run-all-tests\.js$/, /^\/build-production\.js$/, /^\/server\.js$/, /^\/sql\//, /^\/docs\//, /^\/node_modules\//, /^\/dist\//, /\.md$/i];

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff', ...headers });
  res.end(body);
}

function resolveInside(root, rel) {
  const file = path.resolve(root, '.' + rel);
  return file === root || file.startsWith(root + path.sep) ? file : null;
}

const isFile = (f) => {
  try {
    return fs.statSync(f).isFile();
  } catch (e) {
    return false;
  }
};

const server = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method Not Allowed');
  let reqPath;
  try {
    reqPath = decodeURIComponent(req.url.split('?')[0]);
  } catch (e) {
    return send(res, 400, 'Bad Request');
  }

  let file;
  let admin = false;
  if (reqPath === '/admin') {
    res.writeHead(301, { Location: '/admin/' + (req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '') });
    return res.end();
  }
  if (reqPath.startsWith('/admin/')) {
    admin = true;
    const rel = reqPath.slice('/admin'.length);
    file = resolveInside(ADMIN, rel.endsWith('/') ? rel + 'index.html' : rel);
    if (!file) return send(res, 403, 'Forbidden');
    if (!isFile(file)) return send(res, 404, '404 Not Found');
  } else {
    if (reqPath === '/' || reqPath === '') reqPath = '/index.html';
    if (PLAYER_BLOCKED.some((re) => re.test(reqPath))) return send(res, 404, '404 Not Found');
    file = resolveInside(PLAYER, reqPath);
    if (!file) return send(res, 403, 'Forbidden');
    if (!isFile(file)) {
      // SPA fallback for extension-less routes; real 404 for missing assets
      if (path.extname(file)) return send(res, 404, '404 Not Found');
      file = path.join(PLAYER, 'index.html');
    }
  }

  const ext = path.extname(file).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    ...(admin ? { 'X-Frame-Options': 'DENY', 'X-Robots-Tag': 'noindex, nofollow' } : {}),
    'Cache-Control': /\.(png|jpe?g|gif|webp|woff2|ico)$/.test(ext) ? 'public, max-age=604800' : 'no-cache'
  });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file)
    .on('error', () => res.destroy())
    .pipe(res);
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Try: PORT=8090 npm run dev`);
    process.exit(1);
  }
  throw err;
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`APEX dev (player + admin, one origin)`);
  console.log(`  Player app  http://localhost:${PORT}/`);
  console.log(`  Admin       http://localhost:${PORT}/admin/`);
});
