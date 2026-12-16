import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apiTokensUrl, isAccountId, tokenName, tokenUrl, tomorrow } from '../../scripts/wizard-lib.ts';

const acct = '0123456789abcdef0123456789abcdef';

test('dashboard page URLs', () => {
  assert.equal(apiTokensUrl, 'https://dash.cloudflare.com/profile/api-tokens');
});

test('token URL matches the documented template format', () => {
  const u = new URL(tokenUrl(acct, 'decoys deploy 2026-01-02'));
  assert.equal(u.origin + u.pathname, 'https://dash.cloudflare.com/profile/api-tokens');
  assert.deepEqual(JSON.parse(u.searchParams.get('permissionGroupKeys')!), [{ key: 'workers_scripts', type: 'edit' }]);
  assert.equal(u.searchParams.get('accountId'), acct);
  assert.equal(u.searchParams.get('zoneId'), 'all');
  assert.equal(u.searchParams.get('name'), 'decoys deploy 2026-01-02');
  assert.match(tokenUrl(acct, 'x'), /permissionGroupKeys=%5B%7B%22key%22%3A%22workers_scripts%22%2C%22type%22%3A%22edit%22%7D%5D&accountId=/);
  assert.equal(new URL(tokenUrl(undefined, 'x')).searchParams.get('accountId'), '*');
});

test('labels and helpers', () => {
  assert.equal(tokenName('2026-01-02'), 'decoys deploy 2026-01-02');
  assert.equal(tomorrow(new Date('2026-12-31T10:00:00Z')), '2027-01-01');
  assert.ok(isAccountId(acct)); assert.ok(!isAccountId('nope'));
});

import { sanitizeToken, tokenProblem, describeVerify, fromSteps } from '../../scripts/wizard-lib.ts';
const tok = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-ab';

test('sanitizeToken strips bracketed paste, CR/LF, spaces and quotes', () => {
  assert.equal(sanitizeToken(tok), tok);
  assert.equal(sanitizeToken(`\x1b[200~${tok}\x1b[201~\r`), tok);
  assert.equal(sanitizeToken(`[200~${tok}[201~`), tok);            // ESC already dropped by a naive reader
  assert.equal(sanitizeToken(`  ${tok}\n`), tok);
  assert.equal(sanitizeToken(`${tok.slice(0, 10)} ${tok.slice(10)}`), tok);
  assert.equal(sanitizeToken(`"${tok}"`), tok);
  assert.equal(sanitizeToken(`Bearer ${tok}`), tok);
  assert.equal(sanitizeToken(` ${tok}​﻿`), tok);
  assert.equal(sanitizeToken('\x1b[?2004h' + tok + '\x1b[?2004l'), tok);
});

test('tokenProblem flags bad tokens without echoing them', () => {
  assert.equal(tokenProblem(tok), null);
  assert.match(tokenProblem('short')!, /only 5 characters/);
  assert.match(tokenProblem(tok + '!')!, /cannot be in a token/);
  assert.doesNotMatch(tokenProblem(tok + '!')!, new RegExp(tok));
  assert.match(tokenProblem('a'.repeat(200))!, /far longer/);
});

test('describeVerify', () => {
  const now = new Date('2026-11-27T12:00:00Z');
  const ok = describeVerify(200, { success: true, result: { status: 'active', expires_on: '2026-11-28T00:00:00Z' } }, now);
  assert.equal(ok.ok, true); assert.match(ok.message, /token OK \(active, expires 2026-11-28/);
  assert.match(describeVerify(200, { success: true, result: { status: 'active' } }, now).message, /no expiry/);
  assert.equal(describeVerify(200, { success: true, result: { status: 'expired' } }, now).ok, false);
  assert.match(describeVerify(200, { success: true, result: { status: 'active', expires_on: '2026-11-01T00:00:00Z' } }, now).message, /expired/);
  const bad = describeVerify(401, { success: false, errors: [{ code: 1000, message: 'Invalid API Token' }] }, now);
  assert.equal(bad.ok, false); assert.match(bad.message, /Invalid API Token \[code 1000\].*not valid/);
  assert.equal(describeVerify(0, null).ok, false);
});

test('--from names', () => {
  assert.equal(fromSteps.place, 2); assert.equal(fromSteps.redeploy, 3); assert.equal(fromSteps.token, 4); assert.equal(fromSteps.cleanup, 6);
  assert.equal(fromSteps.dns, undefined); assert.equal(fromSteps.redirect, undefined);
});

import { describeNtfyAccount, ntfyTokenProblem, sanitizeNtfyToken } from '../../scripts/wizard-lib.ts';

test('ntfy token: pasted markers, whitespace and "Bearer " are stripped; only tk_ tokens pass', () => {
  const expected = 'tk_' + 'abcdefghijklmnopqrstuvwxy1234';
  const raw = `\u001b[200~Bearer ${expected} \n\u001b[201~`;
  const t = sanitizeNtfyToken(raw);
  assert.equal(t, expected);
  assert.equal(ntfyTokenProblem(t), null);
  assert.match(ntfyTokenProblem('mysecrettopicname')!, /starts with "tk_"/);
  assert.match(ntfyTokenProblem('tk_short')!, /do not look like/);
  assert.ok(!String(ntfyTokenProblem('tk_abc def'))?.includes('abc'));
});

test('ntfy account check: rejected token fails; no tier warns about per-IP limits; unreachable does not block', () => {
  assert.equal(describeNtfyAccount(401, null).ok, false);
  const free = describeNtfyAccount(200, { username: 'x', tier: null });
  assert.equal(free.ok, true);
  assert.match(free.message, /no paid tier.*per IP/);
  assert.match(describeNtfyAccount(200, { tier: { code: 'pro', name: 'Pro' } }).message, /tier: Pro/);
  const down = describeNtfyAccount(0, null);
  assert.equal(down.ok, true);
  assert.match(down.message, /could not check/);
});

import { buildTemplate, isDnsLabel, suggestSubdomain } from '../../scripts/wizard-lib.ts';
import { checkWorkerConfig } from '../../scripts/worker-config.ts';
import type { Token } from '../../scripts/lib.ts';

test('first-run template is valid, random per run, and uses only the given domain', () => {
  const t = buildTemplate({ zone: 'example.com', subdomain: 'connect', device: 'box', os: 'mac', email: 'me@example.com' });
  assert.equal(t.worker.decoys.length, 3);
  assert.deepEqual(checkWorkerConfig(t.worker, t.tokens.tokens as unknown as Token[]), []);
  assert.match(t.household, /ntfy_topic: "canary-[a-z0-9]{24}"/);
  const t2 = buildTemplate({ zone: 'example.com', subdomain: 'connect', device: 'box', os: 'mac', email: 'me@example.com' });
  assert.notEqual(t.worker.decoys[0].path, t2.worker.decoys[0].path);
  for (const a of t.artifacts) assert.match(a.text, /https:\/\/connect\.example\.com\/[a-z]+\/[a-z0-9]{14}\//);
  const f = buildTemplate({ zone: 'example.com', subdomain: 'connect', device: 'box', os: 'linux', email: 'me@example.com', fallbackUrl: 'https://alerts.example.com/a' });
  assert.ok(f.worker.decoys.every(d => d.fallback_url === 'https://alerts.example.com/a'));
});

test('suggestions cover at least fifteen different valid DNS labels', () => {
  let count = 0;
  suggestSubdomain(max => { count = max; return 0; });
  assert.ok(count >= 15);
  const options = Array.from({ length: count }, (_, index) => suggestSubdomain(() => index));
  assert.equal(new Set(options).size, count);
  assert.ok(options.every(isDnsLabel));
  assert.ok(options.includes(suggestSubdomain()));
});

test('custom subdomain is a single DNS label and is written into the config and links', () => {
  for (const invalid of ['', 'two.labels', '-foo', 'foo-', 'foo_bar', 'foo bar', 'a'.repeat(64)]) {
    assert.equal(isDnsLabel(invalid), false, invalid);
  }
  const options = { zone: 'example.com', device: 'box', os: 'mac' as const, email: 'me@example.com' };
  for (const valid of ['3', 'Remote-2', 'a'.repeat(63)]) assert.ok(isDnsLabel(valid));
  const custom = buildTemplate({ ...options, subdomain: 'Remote-2' });
  assert.ok(custom.worker.decoys.every(d => d.host === 'remote-2.example.com'));
  assert.ok(custom.tokens.tokens.every(t => t.alias.startsWith('https://remote-2.example.com/')));
  assert.throws(() => buildTemplate({ ...options, subdomain: 'two.labels' }), /Invalid subdomain/);
});
