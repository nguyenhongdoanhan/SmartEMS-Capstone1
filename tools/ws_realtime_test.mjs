/**
 * Realtime (WebSocket) test for SmartEMS, and the measurement that proves the
 * "< 1.5 s average location update latency" target from the project plan (PMP 1.2 / 7.1).
 *
 *   node tools/ws_realtime_test.mjs                       # defaults to port 8000
 *   node tools/ws_realtime_test.mjs http://localhost:8001
 *
 * Needs Node 22+ (global fetch and WebSocket). Reset the data first so the counters and
 * the ambulance states are predictable:
 *   docker compose exec backend python -m scripts.seed_demo --reset
 *
 * What it asserts:
 *   - a caller's SOS reaches the dispatchers channel          (new_emergency)
 *   - matching pushes its result without being asked          (dispatch_recommendation)
 *   - confirming a dispatch rings the right driver            (dispatch_assigned)
 *   - the CALLER receives trip status updates                 (was the blocker: the
 *     backend used to broadcast to dispatchers only)
 *   - a driver's GPS ping reaches dispatchers AND the caller  (ambulance_position)
 *   - ping/pong heartbeat answers (connection-loss detection, risk R2)
 *   - a token-less / bad-token socket is closed with 4401
 *   - end-to-end GPS latency: p50 / p95 / max over N pings
 */

const BASE = (process.argv[2] || 'http://localhost:8000').replace(/\/$/, '');
const API = `${BASE}/api/v1`;
const WS = BASE.replace(/^http/, 'ws') + '/ws';
const PASSWORD = 'Smart@123';
const GPS_PINGS = 30;
const GPS_INTERVAL_MS = 200;
const LATENCY_TARGET_MS = 1500;

let pass = 0;
const failures = [];
function ok(cond, label) {
  if (cond) { pass++; console.log(`  PASS  ${label}`); }
  else { failures.push(label); console.log(`  FAIL  ${label}`); }
}

async function login(email) {
  const body = new URLSearchParams({ username: email, password: PASSWORD });
  const res = await fetch(`${API}/auth/login`, { method: 'POST', body });
  if (!res.ok) throw new Error(`login ${email} -> ${res.status}`);
  return (await res.json()).access_token;
}

async function api(path, token, { method = 'GET', body } = {}) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${await res.text()}`);
  return res.status === 204 ? null : res.json();
}

/** A WebSocket that records every message and lets a test await a specific one. */
function listen(name, token) {
  const ws = new WebSocket(`${WS}?token=${encodeURIComponent(token)}`);
  const inbox = [];
  const waiters = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    inbox.push(msg);
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (waiters[i].match(msg)) { waiters[i].resolve(msg); waiters.splice(i, 1); }
    }
  });
  return {
    name, ws, inbox,
    open: () => new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', rej, { once: true });
    }),
    /** Resolve with the first message matching `match`, or null after `ms`. */
    expect: (match, ms = 6000) => {
      const found = inbox.find(match);
      if (found) return Promise.resolve(found);
      return new Promise((resolve) => {
        const waiter = { match, resolve };
        waiters.push(waiter);
        setTimeout(() => {
          const idx = waiters.indexOf(waiter);
          if (idx >= 0) { waiters.splice(idx, 1); resolve(null); }
        }, ms);
      });
    },
    send: (data) => ws.send(typeof data === 'string' ? data : JSON.stringify(data)),
    close: () => ws.close(),
  };
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

let restoreAuto = async () => {};

async function main() {
  console.log(`SmartEMS realtime test against ${BASE}\n`);

  // ---------------------------------------------------------------- auth guard
  console.log('=== 1. WS AUTH ===');
  const badClose = await new Promise((resolve) => {
    const ws = new WebSocket(`${WS}?token=not-a-real-jwt`);
    ws.addEventListener('close', (ev) => resolve(ev.code));
    ws.addEventListener('error', () => {});
    setTimeout(() => resolve(0), 5000);
  });
  ok(badClose === 4401, `TC-WS-01 bad token closed with 4401 (got ${badClose})`);

  const callerTok = await login('0905123456@caller.smartems.app');
  const dispTok = await login('dispatcher@smartems.local');
  const adminTok = await login('admin@smartems.local');

  // This suite drives the dispatcher by hand, so switch automatic dispatch off for the
  // run and restore it at the end (the server default is on).
  const autoBefore = (await api('/stats/auto-dispatch', dispTok)).enabled;
  await api('/stats/auto-dispatch', dispTok, { method: 'PUT', body: { enabled: false } });
  restoreAuto = () => api('/stats/auto-dispatch', dispTok, { method: 'PUT', body: { enabled: autoBefore } });

  const dispatcher = listen('dispatcher', dispTok);
  const caller = listen('caller', callerTok);
  await Promise.all([dispatcher.open(), caller.open()]);
  const hello = await dispatcher.expect((m) => m.type === 'connected');
  ok(hello?.channel === 'dispatchers', `TC-WS-02 dispatcher joined the "dispatchers" channel`);
  const helloCaller = await caller.expect((m) => m.type === 'connected');
  ok(helloCaller?.channel?.startsWith('user:'), `TC-WS-03 caller joined its own channel (${helloCaller?.channel})`);

  // ---------------------------------------------------------------- heartbeat
  console.log('\n=== 2. HEARTBEAT (risk R2) ===');
  dispatcher.send('ping');
  const pong = await dispatcher.expect((m) => m.type === 'pong', 3000);
  ok(!!pong, 'TC-WS-04 plain-text "ping" answered with pong');
  dispatcher.send({ type: 'ping' });
  const pong2 = await dispatcher.expect((m) => m.type === 'pong', 3000);
  ok(!!pong2, 'TC-WS-05 JSON {"type":"ping"} answered with pong');

  // ---------------------------------------------------------------- SOS
  console.log('\n=== 3. SOS REACHES THE DISPATCHER ===');
  const sos = await api('/emergencies', callerTok, {
    method: 'POST',
    body: { latitude: 16.0700, longitude: 108.2300, priority: 1,
            description: 'WS test - tai nan giao thong', address: 'Nga 6 Le Duan' },
  });
  const newEm = await dispatcher.expect((m) => m.type === 'new_emergency' && m.emergency_id === sos.id);
  ok(!!newEm, `TC-WS-06 new_emergency pushed to dispatchers (id=${sos.id})`);
  ok(newEm?.latitude === 16.07 && newEm?.priority === 1, 'TC-WS-07 payload carries coordinates and priority');

  const recMsg = await dispatcher.expect(
    (m) => m.type === 'dispatch_recommendation' && m.emergency_id === sos.id, 15000);
  ok(!!recMsg, 'TC-WS-08 matching result pushed automatically (no polling)');
  ok((recMsg?.candidates?.length ?? 0) >= 3, `TC-WS-09 recommendation carries ${recMsg?.candidates?.length ?? 0} candidates`);

  // ---------------------------------------------------------------- dispatch -> driver
  console.log('\n=== 4. DISPATCH RINGS THE DRIVER ===');
  const best = recMsg.candidates.find((c) => c.eligible);
  const drivers = await api('/users?role=driver', adminTok);
  const owner = drivers.find((d) => d.ambulance_id === best.ambulance_id);
  const driverTok = await login(owner.email);
  const driver = listen('driver', driverTok);
  await driver.open();
  await driver.expect((m) => m.type === 'connected');
  console.log(`  chosen ambulance ${best.plate_number} -> driver ${owner.email}`);

  const dispatch = await api('/dispatch', dispTok, {
    method: 'POST', body: { emergency_id: sos.id, ambulance_id: best.ambulance_id, score: best.score },
  });
  const assigned = await driver.expect((m) => m.type === 'dispatch_assigned' && m.dispatch_id === dispatch.id);
  ok(!!assigned, 'TC-WS-10 driver receives dispatch_assigned');
  ok(assigned?.latitude === 16.07, 'TC-WS-11 driver gets the scene coordinates');
  ok(Array.isArray(assigned?.route) || assigned?.route === null, 'TC-WS-12 route field present for navigation');
  // The D-02 alert prints these. A missing distance_km used to crash the whole app
  // (`Cannot read properties of undefined (reading 'toFixed')`), so assert they arrive.
  ok(typeof assigned?.distance_km === 'number',
     `TC-WS-12a dispatch_assigned carries distance_km (${assigned?.distance_km})`);
  ok(typeof assigned?.eta_minutes === 'number',
     `TC-WS-12b dispatch_assigned carries eta_minutes (${assigned?.eta_minutes})`);

  const callerAssigned = await caller.expect(
    (m) => m.type === 'trip_status' && m.event === 'AMBULANCE_ASSIGNED');
  ok(!!callerAssigned, 'TC-WS-13 CALLER is told an ambulance was assigned');
  ok(!!callerAssigned?.plate_number, `TC-WS-14 caller sees the plate (${callerAssigned?.plate_number})`);

  // ---------------------------------------------------------------- FSM -> caller
  console.log('\n=== 5. CALLER FOLLOWS THE WHOLE TRIP ===');
  const accepted = await api(`/dispatch/${dispatch.id}/accept`, driverTok, { method: 'POST' });
  const tripId = accepted.trip_id;
  const callerAccept = await caller.expect(
    (m) => m.type === 'trip_status' && m.event === 'DRIVER_ACCEPTED');
  ok(!!callerAccept, 'TC-WS-15 caller receives DRIVER_ACCEPTED');
  ok(callerAccept?.status === 'DISPATCHED',
     `TC-WS-16 message carries BOTH event and FSM status (status=${callerAccept?.status})`);

  const expectedEvents = {
    EN_ROUTE: 'DRIVER_EN_ROUTE', ON_SCENE: 'ARRIVED_ON_SCENE', TRANSPORTING: 'TRANSPORTING',
    AT_HOSPITAL: 'AT_HOSPITAL', RETURNING: 'RETURNING', AVAILABLE: 'TRIP_COMPLETED',
  };
  for (const [status, event] of Object.entries(expectedEvents)) {
    if (status === 'TRANSPORTING') {
      const hospitals = await api('/hospitals?near=16.0700,108.2300', driverTok);
      await api(`/dispatch/trips/${tripId}/hospital`, driverTok,
                { method: 'PATCH', body: { hospital_id: hospitals[0].id } });
    }
    await api(`/dispatch/trips/${tripId}/status`, driverTok, { method: 'PATCH', body: { status } });
    const got = await caller.expect((m) => m.type === 'trip_status' && m.event === event, 5000);
    ok(!!got, `TC-WS-17 caller receives ${event} (status=${got?.status ?? 'none'})`);
  }
  const completed = caller.inbox.find((m) => m.event === 'TRIP_COMPLETED');
  ok(completed?.status === 'AVAILABLE',
     'TC-WS-18 final message is TRIP_COMPLETED/AVAILABLE so the app can close the case');

  // ---------------------------------------------------------------- GPS latency (the NFR)
  console.log('\n=== 6. GPS LATENCY (target < 1.5 s average) ===');
  // Put the ambulance back on a trip so the caller is subscribed to its position.
  const sos2 = await api('/emergencies', callerTok, {
    method: 'POST', body: { latitude: 16.0705, longitude: 108.2302, priority: 1, description: 'latency run' },
  });
  const d2 = await api(`/dispatch/auto/${sos2.id}`, dispTok, { method: 'POST' });
  const owner2 = drivers.find((d) => d.ambulance_id === d2.ambulance_id);
  const drvTok2 = owner2.email === owner.email ? driverTok : await login(owner2.email);
  const acc2 = await api(`/dispatch/${d2.id}/accept`, drvTok2, { method: 'POST' });
  await api(`/dispatch/trips/${acc2.trip_id}/status`, drvTok2, { method: 'PATCH', body: { status: 'EN_ROUTE' } });

  const latencies = [];
  const seen = new Set();
  dispatcher.ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.type === 'ambulance_position' && m.client_sent_at && !seen.has(m.client_sent_at)) {
      seen.add(m.client_sent_at);
      latencies.push(Date.now() - Date.parse(m.client_sent_at));
    }
  });
  const callerPositions = [];
  caller.ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.type === 'ambulance_position') callerPositions.push(m);
  });

  for (let i = 0; i < GPS_PINGS; i++) {
    await api(`/ambulances/${d2.ambulance_id}/location`, drvTok2, {
      method: 'POST',
      body: { latitude: 16.0705 + i * 0.0003, longitude: 108.2302, speed: 42, heading: 135,
              client_sent_at: new Date().toISOString() },
    });
    await new Promise((r) => setTimeout(r, GPS_INTERVAL_MS));
  }
  await new Promise((r) => setTimeout(r, 1000));

  const sorted = [...latencies].sort((a, b) => a - b);
  const avg = sorted.length ? Math.round(sorted.reduce((a, b) => a + b, 0) / sorted.length) : null;
  console.log(`  samples=${sorted.length}  avg=${avg}ms  p50=${percentile(sorted, 50)}ms  ` +
              `p95=${percentile(sorted, 95)}ms  max=${sorted[sorted.length - 1]}ms`);
  ok(sorted.length >= GPS_PINGS * 0.8, `TC-PERF-01 ${sorted.length}/${GPS_PINGS} position updates arrived`);
  ok(avg !== null && avg < LATENCY_TARGET_MS,
     `TC-PERF-02 average latency ${avg}ms < ${LATENCY_TARGET_MS}ms target`);
  ok(percentile(sorted, 95) < LATENCY_TARGET_MS * 2,
     `TC-PERF-03 p95 ${percentile(sorted, 95)}ms within twice the target`);
  ok(callerPositions.length > 0,
     `TC-PERF-04 the CALLER also receives live positions (${callerPositions.length} msgs)`);
  const withEta = callerPositions.find((m) => m.eta_minutes != null);
  ok(!!withEta, `TC-PERF-05 position carries a live ETA (${withEta?.eta_minutes} min, ${withEta?.distance_km} km)`);

  // ------------------------------------------------- re-dispatch offer payload
  // The driver app builds the SAME case object from `reassign_offer` as from
  // `dispatch_assigned`, so every field the D-02/D-07 popup prints has to be here too.
  // It used to omit the coordinates, the description and distance_km - and the popup
  // called .toFixed() on that missing distance, crashing the app.
  console.log('\n=== 6b. RE-DISPATCH OFFER CARRIES THE SAME FIELDS ===');
  await api(`/dispatch/trips/${acc2.trip_id}/status`, drvTok2, { method: 'PATCH', body: { status: 'ON_SCENE' } });
  for (const status of ['TRANSPORTING', 'AT_HOSPITAL', 'RETURNING']) {
    if (status === 'TRANSPORTING') {
      const hs = await api('/hospitals?near=16.0705,108.2302', dispTok);
      const list = Array.isArray(hs) ? hs : [];
      if (list.length) {
        await api(`/dispatch/trips/${acc2.trip_id}/hospital`, drvTok2,
                  { method: 'PATCH', body: { hospital_id: list[0].id } });
      }
    }
    await api(`/dispatch/trips/${acc2.trip_id}/status`, drvTok2, { method: 'PATCH', body: { status } });
  }
  const driver2Listener = owner2.email === owner.email ? driver : listen('driver2', drvTok2);
  if (driver2Listener !== driver) {
    await driver2Listener.open();
    await driver2Listener.expect((m) => m.type === 'connected');
  }
  const sosR = await api('/emergencies', callerTok, {
    method: 'POST', body: { latitude: 16.0708, longitude: 108.2305, priority: 1, description: 'ca ngay canh xe dang ve' },
  });
  // Auto-dispatch is off for this suite, so re-dispatch the RETURNING ambulance by hand -
  // that is what makes confirm_dispatch emit reassign_offer.
  await api('/dispatch', dispTok, {
    method: 'POST', body: { emergency_id: sosR.id, ambulance_id: d2.ambulance_id },
  });
  const offer = await driver2Listener.expect(
    (m) => m.type === 'reassign_offer' && m.emergency_id === sosR.id, 8000);
  ok(!!offer, 'TC-WS-20 returning driver receives reassign_offer');
  ok(typeof offer?.latitude === 'number' && typeof offer?.longitude === 'number',
     'TC-WS-21 the offer carries the scene coordinates (map would be blank without them)');
  ok(typeof offer?.distance_km === 'number',
     `TC-WS-22 the offer carries distance_km (${offer?.distance_km}) - the popup formats this`);
  ok(offer?.description != null, 'TC-WS-23 the offer carries the description');
  if (driver2Listener !== driver) driver2Listener.close();

  // ---------------------------------------------------------------- isolation
  console.log('\n=== 7. CHANNEL ISOLATION (privacy) ===');
  const caller2Tok = await login('0905123457@caller.smartems.app');
  const caller2 = listen('caller2', caller2Tok);
  await caller2.open();
  await caller2.expect((m) => m.type === 'connected');
  const leaked = await caller2.expect((m) => m.type === 'trip_status', 3000);
  ok(leaked === null, 'TC-WS-19 another caller receives nothing about this trip');

  [dispatcher, caller, caller2, driver].forEach((c) => c.close());
  await restoreAuto();

  console.log('\n======================================================');
  if (failures.length === 0) console.log(` ALL PASSED   ${pass} assertions`);
  else {
    console.log(` PASS: ${pass}   FAIL: ${failures.length}`);
    failures.forEach((f) => console.log(`   - ${f}`));
  }
  console.log('======================================================');
  process.exit(failures.length ? 1 : 0);
}

main().catch(async (err) => {
  console.error('\nTest run crashed:', err.message);
  try { await restoreAuto(); } catch { /* best effort */ }
  process.exit(1);
});
