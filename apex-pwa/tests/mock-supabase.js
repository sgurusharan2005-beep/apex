// In-browser fake of the bits of supabase-js that APEX uses, with fault injection.
(function () {
  const U1 = '11111111-1111-4111-8111-111111111111';
  const U2 = '22222222-2222-4222-8222-222222222222';
  const M = '33333333-3333-4333-8333-333333333333';
  const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
  const profile = (id, name) => ({
    id, phone: '+91900000000' + (id === U1 ? '1' : '2'), full_name: name, age: 25, photo_url: '',
    sports_experience: [{ sport: 'badminton', level: 'intermediate', years: '1-3' }],
    sports_ratings: { badminton: 1200 }, completion_percentage: 100, created_at: today, updated_at: today
  });
  const db = {
    profiles: [profile(U1, 'Hari'), profile(U2, 'Yadav')],
    matches: [{
      id: M, post_id: '44444444-4444-4444-8444-444444444444', player1_id: U1, player2_id: U2, sport: 'badminton',
      venue: 'Adyar', scheduled_date: today, time_slot: 'Afternoon (2:00 – 5:00 PM)', status: 'active',
      result_status: 'none', created_at: new Date(Date.now() - 3600e3).toISOString()
    }],
    messages: [{ id: '55555555-5555-4555-8555-555555555555', match_id: M, sender_id: U2, content: 'hello from yadav', is_read: false, created_at: new Date(Date.now() - 600e3).toISOString() }],
    requests: [], posts: [], notifications: [], blocked_users: [], turfs: [], turf_bookings: []
  };
  const mock = (window.__mock = {
    U1, U2, M, db,
    insertQueue: [],      // behaviours for successive messages inserts
    insertLog: [],
    rpcLog: [],
    channels: [],
    realtimeEcho: true,
    emit(table, eventType, row) {
      mock.channels.forEach((ch) => ch.handlers.forEach((h) => {
        if (h.opts.table !== table) return;
        if (h.opts.filter) {
          const [col, val] = h.opts.filter.split('=eq.');
          if (String(row[col]) !== val) return;
        }
        h.cb({ eventType, new: row, old: {} });
      }));
    }
  });
  const users = { [U1]: { id: U1, phone: '919000000001' }, [U2]: { id: U2, phone: '919000000002' } };
  mock.sessionUserId = U1;
  const currentSession = () => (mock.sessionUserId ? { access_token: 'x', refresh_token: 'y', user: users[mock.sessionUserId] } : null);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const pub = (id) => { const p = db.profiles.find((x) => x.id === id); return p ? { full_name: p.full_name, photo_url: p.photo_url, sports_ratings: p.sports_ratings } : null; };

  function builder(table) {
    const st = { table, filters: [], order: [], limit: null, single: false, maybe: false, op: 'select', payload: null, cols: '*' };
    const b = {
      select(cols) { if (st.op === 'select') st.cols = cols || '*'; else st.returning = true; return b; },
      eq(c, v) { st.filters.push((r) => String(r[c]) === String(v)); return b; },
      neq(c, v) { st.filters.push((r) => String(r[c]) !== String(v)); return b; },
      gte(c, v) { st.filters.push((r) => r[c] >= v); return b; },
      lte(c, v) { st.filters.push((r) => r[c] <= v); return b; },
      lt(c, v) { st.filters.push((r) => r[c] < v); return b; },
      gt(c, v) { st.filters.push((r) => r[c] > v); return b; },
      is(c, v) { st.filters.push((r) => r[c] === v); return b; },
      in(c, vals) { st.filters.push((r) => vals.map(String).includes(String(r[c]))); return b; },
      or(expr) {
        const parts = expr.split(',').map((p) => { const [c, , v] = p.split('.'); return [c, v]; });
        st.filters.push((r) => parts.some(([c, v]) => String(r[c]) === v));
        return b;
      },
      not() { return b; }, ilike() { return b; }, contains() { return b; }, filter() { return b; },
      order(c, o = {}) { st.order.push([c, o.ascending !== false]); return b; },
      limit(n) { st.limit = n; return b; },
      range(a, z) { st.range = [a, z]; return b; },
      single() { st.single = true; return b; },
      maybeSingle() { st.maybe = true; return b; },
      insert(row) { st.op = 'insert'; st.payload = row; return b; },
      update(row) { st.op = 'update'; st.payload = row; return b; },
      upsert(row) { st.op = 'insert'; st.payload = row; return b; },
      delete() { st.op = 'delete'; return b; },
      abortSignal() { return b; },
      then(res, rej) { return run(st).then(res, rej); }
    };
    return b;
  }

  async function run(st) {
    const rows = db[st.table] || (db[st.table] = []);
    if (st.op === 'insert') {
      if (st.table === 'messages') return insertMessage(st.payload);
      const r = { ...st.payload, created_at: new Date().toISOString() };
      rows.push(r);
      return { data: st.single ? clone(r) : [clone(r)], error: null };
    }
    if (st.op === 'update') {
      return { data: null, error: null }; // RLS: players have no UPDATE right any more
    }
    let out = rows.filter((r) => st.filters.every((f) => f(r)));
    out.sort((a, b) => {
      for (const [c, asc] of st.order) {
        if (a[c] < b[c]) return asc ? -1 : 1;
        if (a[c] > b[c]) return asc ? 1 : -1;
      }
      return 0;
    });
    if (st.limit != null) out = out.slice(0, st.limit);
    out = out.map((r) => {
      const x = clone(r);
      if (st.table === 'matches') { x.p1 = pub(r.player1_id); x.p2 = pub(r.player2_id); }
      if (st.table === 'requests') {
        x.requester = pub(r.requester_id); x.poster = pub(r.poster_id);
        const post = db.posts.find((p) => p.id === r.post_id);
        x.post = post ? { place: post.place, scheduled_date: post.scheduled_date, time_slot: post.time_slot, status: post.status } : null;
      }
      return x;
    });
    await sleep(20);
    if (st.table === 'messages' && mock.failHistory) return { data: null, error: { message: 'TypeError: Failed to fetch', code: '' } };
    if (st.single || st.maybe) return { data: out[0] || null, error: null };
    return { data: out, error: null };
  }

  async function insertMessage(row) {
    const behaviour = mock.insertQueue.length ? mock.insertQueue.shift() : 'ok';
    mock.insertLog.push({ id: row.id, behaviour });
    const [kind, arg] = behaviour.split(':');
    if (kind === 'delay') await sleep(Number(arg));
    else await sleep(30);
    if (kind === 'network') return { data: null, error: { message: 'TypeError: Failed to fetch', code: '' } };
    if (kind === 'rls') return { data: null, error: { message: 'new row violates row-level security policy for table "messages"', code: '42501' } };
    if (db.messages.some((m) => m.id === row.id)) {
      return { data: null, error: { message: 'duplicate key value violates unique constraint "messages_pkey"', code: '23505' } };
    }
    const stored = { ...row, is_read: false, created_at: new Date().toISOString() };
    db.messages.push(stored);
    if (mock.realtimeEcho) setTimeout(() => mock.emit('messages', 'INSERT', clone(stored)), kind === 'echofirst' ? 0 : 5);
    if (kind === 'lostresponse') return { data: null, error: { message: 'TypeError: Failed to fetch', code: '' } };
    if (kind === 'echofirst') await sleep(80);
    return { data: clone(stored), error: null };
  }

  function rpc(name, args) {
    mock.rpcLog.push({ name, args });
    const p = (async () => {
      await sleep(20);
      if (name === 'rpc_mark_messages_read') {
        let n = 0;
        db.messages.forEach((m) => { if (m.match_id === args.p_match_id && m.sender_id !== U1 && !m.is_read) { m.is_read = true; n++; } });
        return { data: n, error: null };
      }
      if (name === 'rpc_accept_match_request') {
        const r = db.requests.find((x) => x.id === args.p_request_id);
        if (!r || r.status !== 'pending') return { data: null, error: { message: 'This request is already ' + (r ? r.status : 'gone') + ' and cannot be accepted.', code: 'P0001' } };
        const post = db.posts.find((p) => p.id === r.post_id);
        r.status = 'accepted'; r.updated_at = new Date().toISOString(); post.status = 'matched';
        const id = '77777777-7777-4777-8777-77777777777' + db.matches.length;
        db.matches.push({ id, post_id: r.post_id, player1_id: r.poster_id, player2_id: r.requester_id, sport: r.sport, venue: post.place, scheduled_date: post.scheduled_date, time_slot: post.time_slot, status: 'active', result_status: 'none', created_at: new Date().toISOString() });
        return { data: { success: true, match_id: id }, error: null };
      }
      if (name === 'rpc_decline_match_request' || name === 'rpc_cancel_match_request') {
        const r = db.requests.find((x) => x.id === args.p_request_id);
        if (!r || r.status !== 'pending') return { data: null, error: { message: 'This request is already ' + (r ? r.status : 'gone') + '.', code: 'P0001' } };
        r.status = name === 'rpc_decline_match_request' ? 'declined' : 'cancelled'; r.updated_at = new Date().toISOString();
        return { data: { success: true }, error: null };
      }
      if (name === 'rpc_report_match_result' && mock.rpcFail) {
        return { data: null, error: { message: 'Your opponent already reported a result. Please confirm or dispute it.', code: 'P0001' } };
      }
      return { data: null, error: null };
    })();
    return p;
  }

  function channel(name) {
    const ch = {
      name, handlers: [],
      on(type, opts, cb) { ch.handlers.push({ opts, cb }); return ch; },
      subscribe(cb) { mock.channels.push(ch); setTimeout(() => cb && cb('SUBSCRIBED'), 10); return ch; },
      unsubscribe() { mock.channels = mock.channels.filter((c) => c !== ch); return Promise.resolve('ok'); }
    };
    return ch;
  }

  window.supabase = {
    createClient() {
      return {
        from: builder,
        rpc,
        channel,
        removeChannel(ch) { ch.unsubscribe(); },
        storage: { from: () => ({ upload: async () => ({ error: null }), getPublicUrl: () => ({ data: { publicUrl: '' } }) }) },
        functions: { invoke: async () => ({ data: null, error: null }) },
        auth: {
          getSession: async () => ({ data: { session: currentSession() }, error: null }),
          getUser: async () => ({ data: { user: currentSession()?.user || null }, error: null }),
          refreshSession: async () => ({ data: { session: currentSession() }, error: null }),
          onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
          signOut: async () => ({ error: null }),
          setSession: async () => ({ data: { session: currentSession() }, error: null })
        }
      };
    }
  };
})();
