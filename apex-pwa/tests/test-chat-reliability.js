// Cloud-mode chat test: real app UI against a fake Supabase with injected faults.
// Run: node apex-pwa/tests/test-chat-reliability.js   (set CHROME_PATH to use an installed Chrome)
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs');

const PORT = 8099;
const BASE = `http://localhost:${PORT}`;
const MOCK = fs.readFileSync(require('path').join(__dirname, 'mock-supabase.js'), 'utf8');
let passed = 0, failed = 0;
const check = (c, label, extra = '') => { c ? passed++ : failed++; console.log(`  ${c ? '✓' : '✗ FAIL:'} ${label} ${c ? '' : extra}`); };

async function startServer() {
  const proc = spawn(process.execPath, [require('path').join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('server did not start')), 8000);
    proc.stdout.on('data', (d) => { if (String(d).includes('running')) { clearTimeout(t); res(); } });
  });
  return proc;
}

(async () => {
  const server = await startServer();
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  const errors = [];
  try {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    await ctx.route('**/js/env.js', (r) => r.fulfill({ contentType: 'application/javascript', body: 'window.APEX_CONFIG = { supabaseUrl: "https://mock.supabase.co", supabaseAnonKey: "mock-key", otpMode: "sms" };' }));
    await ctx.route('**/js/vendor/supabase.js', (r) => r.fulfill({ contentType: 'application/javascript', body: MOCK }));
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

    await page.goto(`${BASE}/#/chat/33333333-3333-4333-8333-333333333333`);
    await page.waitForSelector('.message-bubble.theirs', { timeout: 10000 });

    const mine = (text) => page.$$eval('.message-row.mine', (rows, t) => rows.filter((r) => r.querySelector('.message-text')?.textContent === t).map((r) => ({ id: r.dataset.msgId, meta: r.querySelector('.message-time')?.textContent || '', cls: r.className })), text);
    const dbCount = (text) => page.evaluate((t) => window.__mock.db.messages.filter((m) => m.content === t).length, text);
    const send = async (text) => { await page.fill('#chat-message-input', text); await page.press('#chat-message-input', 'Enter'); };

    console.log('\n▶ History + read receipts');
    check((await page.textContent('.message-bubble.theirs')).includes('hello from yadav'), 'History shows the opponent message');
    await page.waitForTimeout(300);
    check(await page.evaluate(() => window.__mock.rpcLog.some((r) => r.name === 'rpc_mark_messages_read')), 'Opening the chat marks opponent messages read (RPC)');

    console.log('\n▶ Normal send (response + Realtime echo)');
    await send('msg one');
    await page.waitForTimeout(400);
    let r = await mine('msg one');
    check(r.length === 1, 'Message shown exactly once', JSON.stringify(r));
    check(r[0] && !/Sending|Not sent/.test(r[0].meta), 'Message marked as sent', JSON.stringify(r));
    check(await dbCount('msg one') === 1, 'Stored exactly once in the database');
    check(await page.evaluate((id) => window.__mock.db.messages.some((m) => m.id === id), r[0]?.id), 'Screen id = database id (client-generated UUID)');
    check(await page.inputValue('#chat-message-input') === '', 'Input cleared after Enter');

    console.log('\n▶ THE VANISHING BUG: refresh while a send is still in flight');
    await page.evaluate(() => { window.__mock.insertQueue.push('delay:2500'); });
    await send('slow msg');
    await page.waitForTimeout(300);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));   // triggers a history re-fetch
    await page.waitForTimeout(700);
    r = await mine('slow msg');
    check(r.length === 1 && /Sending/.test(r[0].meta), 'Still on screen as "Sending…" after a refresh without it', JSON.stringify(r));
    await page.waitForTimeout(2500);
    r = await mine('slow msg');
    check(r.length === 1 && !/Sending|Not sent/.test(r[0].meta), 'Becomes sent once the server answers, shown once', JSON.stringify(r));

    console.log('\n▶ Network drop on first attempt, automatic retry');
    await page.evaluate(() => { window.__mock.insertQueue.push('network', 'ok'); });
    await send('retry msg');
    await page.waitForTimeout(1500);
    r = await mine('retry msg');
    check(r.length === 1 && !/Sending|Not sent/.test(r[0].meta), 'Delivered after automatic retry', JSON.stringify(r));
    check(await dbCount('retry msg') === 1, 'No duplicate created by the retry');
    const attempts = await page.evaluate((id) => window.__mock.insertLog.filter((l) => l.id === id).length, r[0]?.id);
    check(attempts === 2, `Retried with the same id (${attempts} attempts)`);

    console.log('\n▶ Saved on server but response lost → retry sees duplicate → success');
    await page.evaluate(() => { window.__mock.insertQueue.push('lostresponse'); });
    await send('lost response msg');
    await page.waitForTimeout(1500);
    r = await mine('lost response msg');
    check(r.length === 1 && !/Sending|Not sent/.test(r[0].meta), 'Shown once as sent', JSON.stringify(r));
    check(await dbCount('lost response msg') === 1, 'Stored exactly once');

    console.log('\n▶ Server rejects → stays on screen with "Tap to retry"');
    await page.evaluate(() => { window.__mock.insertQueue.push('rls'); });
    await send('rejected msg');
    await page.waitForTimeout(600);
    r = await mine('rejected msg');
    check(r.length === 1 && /Not sent/.test(r[0].meta), 'Failed message visible with "Not sent · Tap to retry"', JSON.stringify(r));
    check(/row-level|no longer active/i.test(await page.textContent('.toast-container').catch(() => '')), 'Error toast explains why');
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.waitForTimeout(600);
    r = await mine('rejected msg');
    check(r.length === 1 && /Not sent/.test(r[0].meta), 'Refresh does NOT remove the failed message', JSON.stringify(r));
    await page.click('.msg-retry');
    await page.waitForTimeout(700);
    r = await mine('rejected msg');
    check(r.length === 1 && !/Sending|Not sent/.test(r[0].meta), 'Tap to retry delivers it', JSON.stringify(r));
    check(await dbCount('rejected msg') === 1, 'Stored once after retry');

    console.log('\n▶ Realtime message from opponent');
    await page.evaluate(() => {
      const m = window.__mock;
      const row = { id: '66666666-6666-4666-8666-666666666666', match_id: m.M, sender_id: m.U2, content: 'live from yadav', is_read: false, created_at: new Date().toISOString() };
      m.db.messages.push(row);
      m.emit('messages', 'INSERT', row);
    });
    await page.waitForTimeout(400);
    const theirs = await page.$$eval('.message-row.theirs .message-text', (els) => els.map((e) => e.textContent));
    check(theirs.filter((t) => t === 'live from yadav').length === 1, 'Opponent message appears live, once');
    check(await page.evaluate(() => window.__mock.db.messages.find((m) => m.content === 'live from yadav').is_read), 'Marked read on the server');

    console.log('\n▶ Rapid Enter presses');
    for (const t of ['fast 1', 'fast 2', 'fast 3']) await send(t);
    await page.waitForTimeout(1200);
    const texts = await page.$$eval('.message-row .message-text', (els) => els.map((e) => e.textContent));
    const order = ['fast 1', 'fast 2', 'fast 3'].map((t) => texts.indexOf(t));
    check(order.every((i) => i >= 0) && order[0] < order[1] && order[1] < order[2], 'All three shown in order', JSON.stringify(order));
    check((await Promise.all(['fast 1', 'fast 2', 'fast 3'].map(dbCount))).every((n) => n === 1), 'All three stored once');

    console.log('\n▶ Server unreachable during refresh');
    await page.evaluate(() => { window.__mock.failHistory = true; window.dispatchEvent(new Event('online')); });
    await page.waitForTimeout(4500);
    const countDuring = await page.$$eval('.message-row', (els) => els.length);
    check(countDuring >= 9, `Messages stay on screen while offline (${countDuring})`);
    check(await page.isVisible('.chat-sync-note'), 'Shows "showing messages from earlier" note');
    await page.evaluate(() => { window.__mock.failHistory = false; window.dispatchEvent(new Event('online')); });
    await page.waitForTimeout(800);
    check(!(await page.isVisible('.chat-sync-note')), 'Note clears when the server is back');

    console.log('\n▶ Match action errors are shown, not hidden');
    await page.evaluate(() => { window.__mock.rpcFail = true; });
    await page.click('#btn-report-result');
    await page.click('.winner-option >> nth=0');
    await page.click('#btn-winner-submit');
    await page.waitForTimeout(600);
    const bodyText = await page.textContent('body');
    check(/already reported a result/.test(bodyText), 'Server rejection message is shown to the player');
    check(await page.isEnabled('#btn-winner-submit'), 'Submit button re-enabled so the player can try again');

    console.log('\n▶ Console');
    const real = errors.filter((e) => !/favicon|mock\.supabase\.co|net::ERR|\[APEX DB Mutation Error\]/i.test(e));
    check(real.length === 0, 'No page errors', JSON.stringify(real.slice(0, 5)));
    
  } catch (e) {
    failed++;
    console.log('✗ crashed:', e.message);
  } finally {
    await browser.close();
    server.kill();
  }
  console.log(`\n${failed ? '❌' : '✅'} ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
