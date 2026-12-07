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
    const allLogs = [];
    page.on('console', (m) => allLogs.push(m.type() + ':' + m.text().slice(0, 160)));
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

    await page.goto(`${BASE}/#/chat/33333333-3333-4333-8333-333333333333`);
    await page.waitForSelector('.message-bubble.theirs', { timeout: 10000 });
    // A match made in the last 24h that this device hasn't celebrated yet shows the match screen once
    await page.waitForSelector('.match-celebration-dialog.visible', { timeout: 4000 }).catch(() => {});
    check(await page.isVisible('.match-celebration-dialog.visible'), 'Recent uncelebrated match shows the match screen on opening the app');
    await page.click('#btn-close-celebration');
    await page.waitForTimeout(400);
    await page.reload();
    await page.waitForSelector('.message-bubble.theirs', { timeout: 10000 });
    await page.waitForTimeout(1500);
    check(!(await page.isVisible('.match-celebration-dialog.visible')), 'Shown only once per match');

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

    console.log('\n▶ Free-flowing text: Shift+Enter = new line, Enter = send');
    await page.fill('#chat-message-input', 'line one');
    await page.press('#chat-message-input', 'Shift+Enter');
    await page.type('#chat-message-input', 'line two');
    check((await page.inputValue('#chat-message-input')) === 'line one\nline two', 'Shift+Enter adds a line instead of sending');
    await page.press('#chat-message-input', 'Enter');
    await page.waitForTimeout(500);
    check(await dbCount('line one\nline two') === 1, 'Multi-line message stored with its line break');
    const lines = await page.$$eval('.message-row.mine .message-text', (els) => els.map((e) => e.getBoundingClientRect().height));
    check(lines[lines.length - 1] > 30, 'Line break shows inside the bubble');
    const longWord = 'x'.repeat(180);
    await send(longWord);
    await page.waitForTimeout(400);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    check(overflow, 'A very long word wraps instead of stretching the page');

    console.log('\n▶ Requests tab: both sides');
    await page.evaluate(() => {
      const m = window.__mock; const d = m.db; const day = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
      d.posts.push({ id: 'aaaaaaaa-0000-4000-8000-000000000001', user_id: m.U1, sport: 'badminton', place: 'Besant Nagar', scheduled_date: day, time_slot: 'Evening (6:00 – 9:00 PM)', status: 'open', created_at: new Date().toISOString() });
      d.posts.push({ id: 'aaaaaaaa-0000-4000-8000-000000000002', user_id: m.U2, sport: 'badminton', place: 'Velachery', scheduled_date: day, time_slot: 'Morning (6:00 – 9:00 AM)', status: 'open', created_at: new Date().toISOString() });
      d.requests.push({ id: 'bbbbbbbb-0000-4000-8000-000000000001', post_id: 'aaaaaaaa-0000-4000-8000-000000000001', requester_id: m.U2, poster_id: m.U1, sport: 'badminton', status: 'pending', created_at: new Date().toISOString(), updated_at: new Date().toISOString() });
      d.requests.push({ id: 'bbbbbbbb-0000-4000-8000-000000000002', post_id: 'aaaaaaaa-0000-4000-8000-000000000002', requester_id: m.U1, poster_id: m.U2, sport: 'badminton', status: 'pending', created_at: new Date().toISOString(), updated_at: new Date().toISOString() });
    });
    await page.goto(`${BASE}/#/matches?tab=requests`);
    await page.waitForSelector('.req-section', { timeout: 8000 });
    const inText = await page.textContent('.req-section:nth-of-type(1)');
    const outText = await page.textContent('.req-section:nth-of-type(2)');
    check(/Yadav/.test(inText) && /Accept/.test(inText) && /Besant Nagar/.test(inText), 'Poster side: incoming request with Accept / Decline and game details');
    check(/Waiting for Yadav/.test(outText) && /Cancel request/.test(outText) && /Velachery/.test(outText), 'Requester side: sent request shows "Waiting for …" + Cancel');
    check(!/Invalid Date|undefined|null/.test(inText + outText), 'No broken dates or placeholders');

    // The other player accepts our request: requester side updates live, without a reload
    await page.evaluate(() => {
      const m = window.__mock; const d = m.db;
      const r = d.requests.find((x) => x.id === 'bbbbbbbb-0000-4000-8000-000000000002');
      r.status = 'accepted'; r.updated_at = new Date().toISOString();
      d.matches.push({ id: '88888888-8888-4888-8888-888888888888', post_id: r.post_id, player1_id: m.U2, player2_id: m.U1, sport: 'badminton', venue: 'Velachery', scheduled_date: d.posts[1].scheduled_date, time_slot: d.posts[1].time_slot, status: 'active', result_status: 'none', created_at: new Date().toISOString() });
      m.emit('requests', 'UPDATE', { ...r });
    });
    await page.waitForTimeout(1200);
    const outAfter = await page.textContent('.req-section:nth-of-type(2)');
    check(/accepted\. Match on!/.test(outAfter) && await page.isVisible('.req-section:nth-of-type(2) a.req-open-chat'), 'Live: accepted request shows "Match on!" + Open chat');

    await page.click('.btn-accept-req');
    await page.waitForFunction(() => location.hash.startsWith('#/chat/7777'), null, { timeout: 5000 }).catch(() => {});
    check(page.url().includes('#/chat/7777'), 'Accepting opens the new match chat');
    await page.waitForSelector('.match-celebration-dialog.visible', { timeout: 5000 }).catch(() => {});
    check(await page.isVisible('.match-celebration-dialog.visible'), 'Player who accepted sees the match screen');
    check((await page.$$('.confetti-piece')).length === 0, 'No confetti on the match screen');
    check(!/Match on|Match Accepted/i.test(await page.textContent('.toast-container').catch(() => '')), 'No pop-up notification with it');
    await page.click('#btn-close-celebration');
    await page.waitForTimeout(400);

    // The other side: our own request gets accepted -> realtime notification -> match screen, no pop-up
    await page.evaluate(() => {
      const m = window.__mock;
      const id = '99999999-9999-4999-8999-999999999999';
      m.db.matches.push({ id, post_id: 'aaaaaaaa-0000-4000-8000-000000000003', player1_id: m.U2, player2_id: m.U1, sport: 'badminton', venue: 'Anna Nagar', scheduled_date: m.db.posts[0].scheduled_date, time_slot: 'Evening (6:00 – 9:00 PM)', status: 'active', result_status: 'none', created_at: new Date().toISOString() });
      const n = { id: 'cccccccc-0000-4000-8000-000000000001', user_id: m.U1, type: 'request_accepted', title: 'Match Accepted! 🏸', body: 'Your challenge was accepted', data: { match_id: id }, is_read: false, created_at: new Date().toISOString() };
      m.db.notifications.push(n);
      m.emit('notifications', 'INSERT', n);
    });
    await page.waitForSelector('.match-celebration-dialog.visible', { timeout: 6000 }).catch(() => {});
    check(await page.isVisible('.match-celebration-dialog.visible') && /Anna Nagar/.test(await page.textContent('.match-celebration-dialog')), 'Requester sees the match screen the moment it is accepted');
    if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/match-screen.png` });
    check(!/Match Accepted/i.test(await page.textContent('.toast-container').catch(() => '')), 'Its notification stays in the bell only (no pop-up)');
    await page.waitForTimeout(1500);
    check(await page.isVisible('.match-celebration-dialog.visible'), 'Match screen stays until the player closes it');
    await page.click('#btn-close-celebration');
    await page.waitForTimeout(400);
    await page.evaluate(() => { location.hash = '#/matches?tab=requests'; });
    await page.waitForSelector('.req-section', { timeout: 8000 }).catch(async () => {
      console.log('    [debug] hash=', await page.evaluate(() => location.hash), 'html=', (await page.evaluate(() => (document.querySelector('#matches-tab-mount')?.innerHTML || document.querySelector('#app-content, main')?.innerHTML || '').slice(0, 400))).replace(/\s+/g, ' '));
      console.log('    [debug] logs=', allLogs.slice(-15).join(' | '));
    });
    const inAfter = await page.textContent('.req-section:nth-of-type(1)');
    if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/requests-tab.png`, fullPage: true });
    check(/You accepted\. Match on!/.test(inAfter), 'Poster side history shows the accepted request with Open chat');

    if (process.env.SHOTS_DIR) {
      await page.evaluate(() => { location.hash = '#/chat/33333333-3333-4333-8333-333333333333'; });
      await page.waitForSelector('.message-row'); await page.waitForTimeout(400);
      await page.screenshot({ path: `${process.env.SHOTS_DIR}/chat.png` });
    }
    console.log('\n▶ No blinking: two tabs open, and bursts of live updates');
    const page2 = await ctx.newPage();
    await page2.goto(`${BASE}/#/matches?tab=requests`);
    await page.evaluate(() => { location.hash = '#/matches?tab=requests'; });
    await page.waitForSelector('.req-section'); await page2.waitForSelector('.req-section');
    await page.waitForTimeout(1500);
    await page.evaluate(() => {
      window.__renders = 0; window.__skeletons = 0;
      new MutationObserver((ms) => ms.forEach((m) => m.addedNodes.forEach((n) => {
        if (n.nodeType !== 1) return;
        window.__renders++;
        if (n.matches?.('.skeleton, [class*="skeleton"]') || n.querySelector?.('[class*="skeleton"]')) window.__skeletons++;
      }))).observe(document.getElementById('app-content'), { childList: true, subtree: true });
    });
    await page.waitForTimeout(5000);
    check(await page.evaluate(() => window.__renders) === 0, 'Idle with a second tab open: page never re-renders');
    await page.evaluate(() => {
      const m = window.__mock; const r = m.db.requests[0];
      m.emit('requests', 'UPDATE', { ...r }); m.emit('matches', 'UPDATE', { ...m.db.matches[0] }); m.emit('requests', 'UPDATE', { ...r });
    });
    await page.waitForTimeout(1500);
    check(await page.evaluate(() => window.__skeletons) === 0, 'Live updates refresh in place (no loading flash)');
    await page2.close();

    console.log('\n▶ Another player signs in on this browser in a different tab');
    await page.goto(`${BASE}/#/chat/33333333-3333-4333-8333-333333333333`);
    await page.waitForSelector('#chat-message-input');
    const insertsBefore = await page.evaluate(() => window.__mock.insertLog.length);
    await page.evaluate(() => { window.__mock.sessionUserId = window.__mock.U2; });
    await send('sent after switch');
    await page.waitForTimeout(500);
    const toastText = await page.textContent('.toast-container').catch(() => '');
    check(/different tab|another tab/i.test(toastText) && !/no longer active/i.test(toastText), 'Explains the account switch (not "match no longer active")');
    check((await page.evaluate(() => window.__mock.insertLog.length)) === insertsBefore, 'Nothing is sent under the wrong player');
    const reloaded = await page.waitForEvent('load', { timeout: 5000 }).then(() => true).catch(() => false);
    check(reloaded, 'Tab reloads as the player who is now signed in');

    await page.waitForSelector('#chat-message-input', { timeout: 8000 });
    await page.evaluate(() => {
      window.__mock.sessionUserId = window.__mock.U2;
      window.dispatchEvent(new StorageEvent('storage', { key: 'sb-sfvucemhjmniknubvzck-auth-token' }));
    });
    const reloaded2 = await page.waitForEvent('load', { timeout: 5000 }).then(() => true).catch(() => false);
    check(reloaded2, 'Login change in another tab is noticed straight away (no action needed)');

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
