// Run: npm test   (node --test, no dependencies)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dedupeKey, describeHit, emailMime, loginPage, matchDecoy, notFoundBody, ntfyRequest, parseConfig, type Hit } from '../src/core.ts';
import worker, { alertOnce, sendAlerts } from '../src/index.ts';

const decoy = { host: 'files.example.com', path: '/share/q3-report', id: 'dev1-001', device: 'Laptop', file: '~/Documents/Finance/bank-and-tax-logins.txt' };
const config = { decoys: [decoy] };
const hit: Hit = { time: '2026-01-02T03:04:05.000Z', host: decoy.host, path: decoy.path, ip: '203.0.113.9', country: 'GB', userAgent: 'curl/8', referrer: '', decoy };

test('parseConfig accepts string or object and drops bad entries', () => {
  assert.equal(parseConfig(JSON.stringify(config)).decoys.length, 1);
  assert.equal(parseConfig({ decoys: [{ host: 'x' }, decoy] }).decoys.length, 1);
  assert.deepEqual(parseConfig('not json').decoys, []);
  assert.equal(parseConfig({ ...config, dedupe_seconds: 30 }).dedupeSeconds, 30);
});

test('matchDecoy: exact host and path only', () => {
  const m = (u: string) => matchDecoy(config.decoys, new URL(u));
  assert.ok(m('https://files.example.com/share/q3-report'));
  assert.ok(m('https://FILES.example.com/share/q3-report'));
  assert.equal(m('https://files.example.com/share/q3-report?x=1'), undefined);
  assert.equal(m('https://files.example.com/share/q3-report/'), undefined);
  assert.equal(m('https://files.example.com/'), undefined);
  assert.equal(m('https://files.example.com/robots.txt'), undefined);
  assert.equal(m('https://files.example.com/favicon.ico'), undefined);
  assert.equal(m('https://files.example.com/share/q3-report/extra'), undefined);
  assert.equal(m('https://files.example.com/Share/Q3-Report'), undefined);
  assert.equal(m('https://www.example.com/share/q3-report'), undefined);
});

test('alert payloads', () => {
  const r = ntfyRequest('https://ntfy.example/topic', hit);
  assert.equal(r.init.method, 'POST');
  assert.match(String(r.init.body), /203\.0\.113\.9 \(GB\)/);
  assert.match(String(r.init.body), /Laptop/);
  assert.match(String(r.init.body), /dev1-001/);
  assert.equal((r.init.headers as Record<string, string>).Priority, 'urgent');
  const mime = emailMime('a@example.com', 'b@example.com', hit);
  assert.match(mime, /^From: a@example\.com\r\nTo: b@example\.com\r\nSubject: Decoy opened: dev1-001/);
  assert.match(mime, /Message-ID: <[^>]+@example\.com>/);
  assert.match(describeHit({ ...hit, userAgent: 'café\nX: y' }), /Browser: caf\?\?X: y/);
});

test('visitor-facing output never says canary or trap', () => {
  for (const s of [loginPage, notFoundBody]) assert.doesNotMatch(s, /canary|trap|honey|decoy|alert/i);
});

const mkCache = () => {
  const m = new Map<string, Response>();
  return { async match(r: Request) { return m.get(r.url)?.clone(); }, async put(r: Request, res: Response) { m.set(r.url, res); } };
};

test('dedupe: same ip+path alerts once, other ip alerts again', async () => {
  const calls: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (u: string) => { calls.push(String(u)); return new Response('ok'); }) as typeof fetch;
  try {
    const env = { DECOYS: config, NTFY_URL: 'https://ntfy.example/t' };
    const cache = mkCache();
    assert.equal(await alertOnce(env, hit, cache), 'sent');
    assert.equal(await alertOnce(env, hit, cache), 'duplicate');
    assert.equal(await alertOnce(env, { ...hit, ip: '198.51.100.1' }, cache), 'sent');
    assert.equal(calls.length, 2);
    assert.notEqual(dedupeKey('1', 'a', '/x'), dedupeKey('1', 'a', '/y'));
  } finally { globalThis.fetch = realFetch; }
});

test('KV dedupe is used when bound', async () => {
  const kv = new Map<string, string>();
  const DEDUPE = { get: async (k: string) => kv.get(k) ?? null, put: async (k: string, v: string) => { kv.set(k, v); } };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response('ok')) as typeof fetch;
  try {
    const env = { DECOYS: config, NTFY_URL: 'https://ntfy.example/t', DEDUPE };
    assert.equal(await alertOnce(env, hit), 'sent');
    assert.equal(await alertOnce(env, hit), 'duplicate');
  } finally { globalThis.fetch = realFetch; }
});

test('failed alerts are not deduped, so a retry can still alert', async () => {
  const cache = mkCache();
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => { throw new Error('down'); }) as typeof fetch;
  const origErr = console.error; console.error = () => {};
  try {
    const env = { DECOYS: config, NTFY_URL: 'https://ntfy.example/t' };
    assert.equal(await alertOnce(env, hit, cache), 'failed');
    globalThis.fetch = (async () => new Response('ok')) as typeof fetch;
    assert.equal(await alertOnce(env, hit, cache), 'sent');
  } finally { globalThis.fetch = realFetch; console.error = origErr; }
});

test('ntfy failure does not stop email, and nothing throws', async () => {
  const origErr = console.error; const logged: string[] = []; console.error = (...a) => { logged.push(a.join(' ')); };
  try {
    const env = { DECOYS: config, NTFY_URL: 'https://ntfy.example/secret-topic', ALERT_TO: 'b@example.com', ALERT_FROM: 'a@example.com', EMAIL: { send: async () => {} } };
    const failing = (async () => new Response('no', { status: 500 })) as typeof fetch;
    // cloudflare:email does not exist under node, so email also fails here; both errors must be logged, neither thrown.
    assert.equal(await sendAlerts(env, hit, failing), false);
    assert.ok(logged.some(l => l.includes('ALERT FAILED (ntfy): HTTP 500')));
    assert.ok(logged.some(l => l.includes('ALERT FAILED (email)')));
    assert.ok(!logged.some(l => l.includes('secret-topic')), 'topic must not be logged');
  } finally { console.error = origErr; }
});

test('fetch handler: decoy path gets login page, everything else a bland 404, no alert on 404', async () => {
  const calls: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (u: string) => { calls.push(String(u)); return new Response('ok'); }) as typeof fetch;
  (globalThis as { caches?: unknown }).caches = { default: mkCache() };
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(p); } };
  const env = { DECOYS: JSON.stringify(config), NTFY_URL: 'https://ntfy.example/t' };
  try {
    const ok = await worker.fetch(new Request('https://files.example.com/share/q3-report', { headers: { 'CF-Connecting-IP': '203.0.113.9', 'User-Agent': 'x' } }), env, ctx);
    assert.equal(ok.status, 200);
    assert.match(await ok.text(), /Password/);
    assert.ok(![...ok.headers.keys()].some(k => /canary|trap/i.test(k)));
    await Promise.all(pending);
    assert.equal(calls.length, 1);
    for (const p of ['/', '/robots.txt', '/favicon.ico', '/share']) {
      const r = await worker.fetch(new Request(`https://files.example.com${p}`), env, ctx);
      assert.equal(r.status, 404);
    }
    await Promise.all(pending);
    assert.equal(calls.length, 1, 'no alert for non-decoy paths');
    // a broken config still never errors for the visitor
    const bad = await worker.fetch(new Request('https://files.example.com/share/q3-report'), { DECOYS: '{{' }, ctx);
    assert.equal(bad.status, 404);
  } finally { globalThis.fetch = realFetch; }
});

test('429 from ntfy is explained (shared Workers egress IP quota)', async () => {
  const origErr = console.error; const logged: string[] = []; console.error = (...a) => { logged.push(a.join(' ')); };
  try {
    const env = { DECOYS: config, NTFY_URL: 'https://ntfy.example/secret-topic' };
    const quota = (async () => new Response('{"code":42908,"error":"daily message quota reached"}', { status: 429 })) as typeof fetch;
    assert.equal(await sendAlerts(env, hit, quota), false);
    const all = logged.join('\n');
    assert.match(all, /ALERT FAILED \(ntfy\): HTTP 429/);
    assert.match(all, /share egress IPs/);
    assert.doesNotMatch(all, /42908|daily message quota reached/);
    assert.match(all, /NOT DELIVERED: ntfy=HTTP 429/);
    assert.ok(!all.includes('secret-topic'));
  } finally { console.error = origErr; }
});

test('missing NTFY_URL secret is logged loudly', async () => {
  const origErr = console.error; const logged: string[] = []; console.error = (...a) => { logged.push(a.join(' ')); };
  try { assert.equal(await sendAlerts({ DECOYS: config }, hit, (async () => new Response('')) as typeof fetch), false); } finally { console.error = origErr; }
  assert.ok(logged.some(l => l.includes('NTFY_URL secret is not set')));
});

test('fallback_url is used only when every other channel failed, and carries the visitor details', async () => {
  const origErr = console.error; console.error = () => {};
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const f = (async (u: string, init?: RequestInit) => {
    calls.push({ url: String(u), headers: (init?.headers ?? {}) as Record<string, string> });
    return String(u).includes('ntfy') ? new Response('limit', { status: 429 }) : new Response('', { status: 302 });
  }) as typeof fetch;
  try {
    const withFb = { ...hit, decoy: { ...decoy, fallback_url: 'https://tokens.example/x/y' } };
    assert.equal(await sendAlerts({ DECOYS: config, NTFY_URL: 'https://ntfy.example/t' }, withFb, f), true);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].url, 'https://tokens.example/x/y');
    assert.equal(calls[1].headers['X-Forwarded-For'], '203.0.113.9');
    calls.length = 0;
    const ok = (async (u: string) => { calls.push({ url: String(u), headers: {} }); return new Response('ok'); }) as typeof fetch;
    assert.equal(await sendAlerts({ DECOYS: config, NTFY_URL: 'https://ntfy.example/t' }, withFb, ok), true);
    assert.equal(calls.length, 1, 'fallback not used when ntfy works');
  } finally { console.error = origErr; }
});

test('an old, guessable path is a bland 404 and never alerts once the decoy path has a random segment', async () => {
  const hardened = { ...decoy, path: '/portal/s/k7m2qd9x4t1vbn/login' };
  const env = { DECOYS: { decoys: [hardened] } };
  const waits: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => { waits.push(p); } };
  for (const path of ['/portal/login', '/portal/s/login', '/portal/s/k7m2qd9x4t1vbn']) {
    const res = await worker.fetch(new Request(`https://${decoy.host}${path}`), env, ctx);
    assert.equal(res.status, 404);
    assert.equal(await res.text(), notFoundBody);
  }
  assert.equal(waits.length, 0, 'no alert was started');
  const h = harness();
  try {
    const ok = await worker.fetch(new Request(`https://${decoy.host}${hardened.path}`, { method: 'HEAD' }), { ...env, NTFY_URL: 'https://notify.example.com/topic' }, ctx);
    assert.equal(ok.status, 200);
    assert.equal(waits.length, 1, 'the random path does alert');
    await Promise.allSettled(waits);
    assert.equal(h.sent.length, 1);
  } finally { h.restore(); }
});

// ---- one host, several random paths; true positives only; authenticated ntfy ----
const HOST = 'gateway.example.com';
const mk = (id: string, path: string, file: string, extra: object = {}) => ({ host: HOST, path, id, device: 'Laptop', file, ...extra });
const multi = [
  mk('dev1-001', '/webmail/s/h5j8k2l6p3m9d/login', '~/Documents/Finance/bank-and-tax-logins.txt'),
  mk('dev1-002', '/nas/k7m2qd9x4t1vbn/login', '~/Documents/Finance/bank-and-tax-logins.txt'),
  mk('dev1-004', '/replica/q8w3e5r7t2y4u/admin', '~/Downloads/prod-db-dump-2023/.env'),
  mk('cloud-001', '/backup/z1x3c5v7b9n2m4/console', '~/Dropbox/Shared/crypto-wallet-seeds.txt'),
];
const harness = () => {
  const sent: { url: string; headers: Record<string, string>; body: string }[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (u: string, init?: RequestInit) => { sent.push({ url: String(u), headers: (init?.headers ?? {}) as Record<string, string>, body: String(init?.body ?? '') }); return new Response('ok'); }) as typeof fetch;
  (globalThis as { caches?: unknown }).caches = { default: mkCache() };
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(p); } };
  return { sent, pending, ctx, done: async () => { await Promise.allSettled(pending); }, restore: () => { globalThis.fetch = realFetch; } };
};
const get = (path: string, init: RequestInit = {}, host = HOST) => new Request(`https://${host}${path}`, { headers: { 'CF-Connecting-IP': '203.0.113.9' }, ...init });

test('each decoy path alerts under its own id; the alert names the file', async () => {
  const h = harness();
  try {
    const env = { DECOYS: { decoys: multi }, NTFY_URL: 'https://ntfy.example/t' };
    for (const d of multi) {
      const r = await worker.fetch(get(d.path), env, h.ctx);
      assert.equal(r.status, 200);
      assert.match(await r.text(), /Password/);
    }
    await h.done();
    assert.equal(h.sent.length, 4, 'one alert per decoy');
    multi.forEach((d, i) => { assert.match(h.sent[i].body, new RegExp(`Decoy ${d.id} opened`)); assert.match(h.sent[i].body, new RegExp(d.file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))); });
  } finally { h.restore(); }
});

test('only the exact random paths alert: no guessable path, prefix, probe or method ever does', async () => {
  const h = harness();
  try {
    const env = { DECOYS: { decoys: multi }, NTFY_URL: 'https://ntfy.example/t', NTFY_TOKEN: 'tk_x'.padEnd(32, 'a') };
    const silent = [
      '/', '/robots.txt', '/favicon.ico', '/sitemap.xml', '/.env', '/admin', '/login', '/index.html', '/.well-known/security.txt',
      '/nas', '/nas/', '/nas/login', '/nas/admin', '/nas/k7m2qd9x4t1vbn', '/nas/k7m2qd9x4t1vbn/', '/nas/k7m2qd9x4t1vbn/admin', '/nas/k7m2qd9x4t1vbn/login/x',
      '/replica', '/replica/admin', '/backup', '/backup/console', '/backup/z1x3c5v7b9n2m4',
      '/webmail', '/webmail/login', '/webmail/s/h5j8k2l6p3m9d',
      '/NAS/k7m2qd9x4t1vbn/login', '/nas/K7M2QD9X4T1VBN/login', '//nas/k7m2qd9x4t1vbn/login', '/nas//k7m2qd9x4t1vbn/login', '/nas/k7m2qd9x4t1vbn/login%20', '/nas/k7m2qd9x4t1vbn%2Flogin',
      '/nas/k7m2qd9x4t1vbn/login/', '/nas/k7m2qd9x4t1vbn/login?probe=1',
    ];
    for (const p of silent) for (const method of ['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'DELETE', 'PROPFIND']) {
      const r = await worker.fetch(get(p, { method }), env, h.ctx);
      assert.equal(r.status, 404, `${method} ${p}`);
      if (method !== 'HEAD') assert.equal(await r.text(), notFoundBody);
    }
    // right path, wrong host (e.g. reached via the workers.dev name or another zone host)
    assert.equal((await worker.fetch(get('/nas/k7m2qd9x4t1vbn/login', {}, 'other.example.com'), env, h.ctx)).status, 404);
    // exact path, but a method that is not an opening of the page
    for (const method of ['OPTIONS', 'PUT', 'DELETE', 'PROPFIND', 'PATCH']) assert.equal((await worker.fetch(get(multi[1].path, { method }), env, h.ctx)).status, 404, method);
    await h.done();
    assert.equal(h.pending.length, 0, 'no alert was even started');
    assert.equal(h.sent.length, 0, 'nothing was sent anywhere');
    // sanity: the same environment does alert on the exact path with GET, HEAD and POST
    for (const method of ['GET', 'HEAD', 'POST']) assert.equal((await worker.fetch(get(multi[1].path, { method, headers: { 'CF-Connecting-IP': `198.51.100.${method.length}` } }), env, h.ctx)).status, 200, method);
    await h.done();
    assert.equal(h.pending.length, 3);
  } finally { h.restore(); }
});

test('ntfy: Authorization Bearer is sent when NTFY_TOKEN is set, and absent (anonymous) otherwise', async () => {
  const token = 'tk_' + 'FAKE'.repeat(7) + 'X'; // obviously fake; built in parts so secret scanners skip it
  const r = ntfyRequest('https://ntfy.example/t', hit, token);
  assert.equal((r.init.headers as Record<string, string>).Authorization, `Bearer ${token}`);
  assert.equal((ntfyRequest('https://ntfy.example/t', hit, ` ${token}\n`).init.headers as Record<string, string>).Authorization, `Bearer ${token}`, 'trimmed');
  for (const none of [undefined, '', '  ']) assert.equal('Authorization' in (ntfyRequest('https://ntfy.example/t', hit, none).init.headers as object), false);

  const calls: Record<string, string>[] = [];
  const f = (async (_u: string, init?: RequestInit) => { calls.push((init?.headers ?? {}) as Record<string, string>); return new Response('ok'); }) as typeof fetch;
  const origLog = console.log; const logged: string[] = []; console.log = (...a) => { logged.push(a.join(' ')); };
  try {
    assert.equal(await sendAlerts({ DECOYS: config, NTFY_URL: 'https://ntfy.example/t', NTFY_TOKEN: token }, hit, f), true);
    assert.equal(calls[0].Authorization, `Bearer ${token}`);
    assert.equal(await sendAlerts({ DECOYS: config, NTFY_URL: 'https://ntfy.example/t' }, hit, f), true);
    assert.equal(calls[1].Authorization, undefined);
    assert.ok(!logged.join('\n').includes(token), 'token must not be logged');
    assert.match(logged[0], /ntfy=ok \(authenticated\)/);
  } finally { console.log = origLog; }
});

test('rejected token and 429 are explained without leaking the token', async () => {
  const token = 'tk_' + 'FAKE'.repeat(7) + 'X'; // obviously fake; built in parts so secret scanners skip it
  const origErr = console.error; const logged: string[] = []; console.error = (...a) => { logged.push(a.join(' ')); };
  try {
    const env = { DECOYS: config, NTFY_URL: 'https://ntfy.example/secret-topic', NTFY_TOKEN: token };
    assert.equal(await sendAlerts(env, hit, (async () => new Response('', { status: 401 })) as typeof fetch), false);
    assert.equal(await sendAlerts(env, hit, (async () => new Response('', { status: 429 })) as typeof fetch), false);
    const all = logged.join('\n');
    assert.match(all, /NTFY_TOKEN secret was rejected/);
    assert.match(all, /paid tier/);
    assert.ok(!all.includes(token) && !all.includes('secret-topic'));
  } finally { console.error = origErr; }
});

test('log wording: "delivered via fallback" only when nothing but the fallback worked; the fallback names the decoy', async () => {
  const origErr = console.error, origLog = console.log; const err: string[] = [], out: string[] = [];
  console.error = (...a) => { err.push(a.join(' ')); }; console.log = (...a) => { out.push(a.join(' ')); };
  const agents: string[] = [];
  const f = (async (u: string, init?: RequestInit) => {
    if (String(u).includes('ntfy')) return new Response('limit', { status: 429 });
    agents.push(String((init?.headers as Record<string, string>)['User-Agent'])); return new Response('', { status: 302 });
  }) as typeof fetch;
  try {
    const d2 = { ...decoy, id: 'dev1-002', fallback_url: 'https://tokens.example/x/y' };
    assert.equal(await sendAlerts({ DECOYS: config, NTFY_URL: 'https://ntfy.example/t' }, { ...hit, decoy: d2 }, f), true);
    assert.match(out.join('\n'), /alert dev1-002 delivered via fallback.*ntfy=HTTP 429.*fallback=ok/);
    assert.match(agents[0], /curl\/8 \[dev1-002\]/, 'shared fallback alert still names the decoy');
    out.length = 0;
    assert.equal(await sendAlerts({ DECOYS: config, NTFY_URL: 'https://ntfy.example/t' }, hit, (async () => new Response('ok')) as typeof fetch), true);
    assert.match(out.join('\n'), /alert dev1-001 delivered: ntfy=ok/);
    assert.doesNotMatch(out.join('\n'), /fallback/);
  } finally { console.error = origErr; console.log = origLog; }
});

test('backup secret takes precedence and 4xx failures are not delivered', async () => {
  const url = 'https://tokens.example.com/backup';
  const env = { DECOYS: config, FALLBACK_URLS: JSON.stringify({ [hit.decoy.id]: url }) };
  const calls: string[] = [];
  for (const status of [401, 404, 429]) {
    const fail = (async (input, init) => {
      calls.push(String(input));
      assert.equal(init?.redirect, 'manual');
      assert.ok(init?.signal);
      return new Response(null, { status });
    }) as typeof fetch;
    assert.equal(await sendAlerts(env, hit, fail), false);
  }
  assert.deepEqual(calls, [url, url, url]);
});
