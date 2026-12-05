#!/usr/bin/env node
/**
 * Whole stack locally, connected for real:
 *
 *   npm run dev:live
 *     API          http://localhost:4000         (backend/, config from backend/.env)
 *     Player app   http://localhost:8080/        (live mode: talks to the API)
 *     Partner      http://localhost:8080/apex-partner/ (same API, same database)
 *     Admin        http://localhost:8080/admin/  (same API, same database)
 *
 * Run `npm run doctor` in backend/ first if anything fails to start. Ctrl+C stops both.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const BACKEND = path.join(ROOT, 'backend');
const envFile = path.join(BACKEND, '.env');
if (!fs.existsSync(envFile)) {
  console.error('backend/.env is missing. Copy backend/.env.example to backend/.env and set DATABASE_URL.');
  process.exit(1);
}
const env = Object.fromEntries(
  fs.readFileSync(envFile, 'utf8').split(/\r?\n/).map((l) => l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*(#.*)?$/)).filter(Boolean).map((m) => [m[1], m[2]])
);
// Shell env wins over backend/.env (same rule as the API itself), e.g. PORT=4600 WEB_PORT=8180 npm run dev:live
const apiPort = process.env.PORT || env.PORT || 4000;
const apiUrl = (process.env.PUBLIC_API_URL || (process.env.PORT ? '' : env.PUBLIC_API_URL) || `http://localhost:${apiPort}`).replace(/\/+$/, '');
const webPort = process.env.WEB_PORT || 8080;
const cors = process.env.CORS_ORIGINS || [env.CORS_ORIGINS, `http://localhost:${webPort}`].filter(Boolean).join(',');

const procs = [];
const start = (name, args, opts) => {
  const p = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'], ...opts });
  const tag = `[${name}]`;
  p.stdout.on('data', (d) => process.stdout.write(d.toString().split('\n').filter(Boolean).map((l) => `${tag} ${l}`).join('\n') + '\n'));
  p.stderr.on('data', (d) => process.stderr.write(d.toString().split('\n').filter(Boolean).map((l) => `${tag} ${l}`).join('\n') + '\n'));
  p.on('exit', (code) => {
    console.log(`${tag} exited (${code})`);
    procs.forEach((x) => x !== p && x.kill());
    process.exit(code || 0);
  });
  procs.push(p);
};

start('api', ['src/server.js'], { cwd: BACKEND, env: { ...process.env, PORT: String(apiPort), PUBLIC_API_URL: apiUrl, CORS_ORIGINS: cors } });
start('web', ['dev-server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(webPort), APEX_API_URL: apiUrl } });
console.log(`\nAPEX live stack\n  API     ${apiUrl}\n  Player  http://localhost:${webPort}/\n  Partner http://localhost:${webPort}/apex-partner/\n  Admin   http://localhost:${webPort}/admin/\n`);
process.on('SIGINT', () => procs.forEach((p) => p.kill()));
