import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkWorkerConfig } from '../../scripts/worker-config.ts';
import type { Token } from '../../scripts/lib.ts';

const tok = { id: 'laptop-001', host: 'Laptop', os: 'mac', type: 'web', path: '~/Documents/Finance/bank-and-tax-logins.txt', status: 'placed', alias: 'https://files.example.com/share/s/p4x9k2m7q1zt8w/q3-report' } as Token;
const good = { zone: 'example.com', decoys: [{ host: 'files.example.com', path: '/share/s/p4x9k2m7q1zt8w/q3-report', id: 'laptop-001', device: 'Laptop', file: '~/Documents/Finance/bank-and-tax-logins.txt' }] };

test('good config passes', () => assert.deepEqual(checkWorkerConfig(good, [tok]), []));
test('bare domain, root path, outside zone, unknown id and mismatches are rejected', () => {
  const d = good.decoys[0];
  const run = (x: object) => checkWorkerConfig({ ...good, decoys: [{ ...d, ...x }] }, [tok]).join('|');
  assert.match(run({ host: 'example.com' }), /bare domain/);
  assert.match(run({ path: '/' }), /specific page/);
  assert.match(run({ host: 'files.other.org' }), /not inside zone/);
  assert.match(run({ id: 'nope' }), /not in tokens/);
  assert.match(run({ file: 'x' }), /differs from token path/);
  assert.match(run({ device: 'Other' }), /differs from token host/);
  assert.match(run({ path: '/trap/login' }), /canary\/trap/);
});

test('a guessable decoy path (no random segment) is an error, not just advice', () => {
  const d = good.decoys[0];
  const out = checkWorkerConfig({ ...good, decoys: [{ ...d, path: '/share/q3-report' }] }, [{ ...tok, alias: undefined }]).join('|');
  assert.match(out, /needs a random segment/);
  assert.match(checkWorkerConfig({ ...good, decoys: [{ ...d, path: '/nas/login' }] }, [tok]).join('|'), /needs a random segment/);
});

test('several decoys on one host need distinct random paths', () => {
  const t2 = { ...tok, id: 'laptop-002', alias: 'https://files.example.com/nas/k7m2qd9x4t1vbn/login' } as Token;
  const d1 = good.decoys[0], d2 = { ...d1, id: 'laptop-002', path: '/nas/k7m2qd9x4t1vbn/login' };
  assert.deepEqual(checkWorkerConfig({ ...good, decoys: [d1, d2] }, [tok, t2]), []);
  assert.match(checkWorkerConfig({ ...good, decoys: [d1, { ...d2, path: d1.path }] }, [tok, t2]).join('|'), /duplicate host\+path/);
});
