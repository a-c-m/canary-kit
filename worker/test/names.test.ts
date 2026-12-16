import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isRandomSegment, pathHasRandomSegment, randomSegment, randomTopic, webPathWarning } from '../../scripts/names.ts';
import { warnWorkerConfig } from '../../scripts/worker-config.ts';

test('generated segments pass their own check', () => {
  for (let i = 0; i < 200; i++) { const s = randomSegment(); assert.match(s, /^[a-z][a-z0-9]{11,}$/); assert.ok(isRandomSegment(s)); }
  assert.equal(randomSegment(5).length, 12); assert.match(randomTopic(), /^canary-[a-z][a-z0-9]{23}$/);
});
test('guessable segments are not random', () => {
  for (const w of ['login', 'q3-report', 'administrator', 'portal-login', 'abcdefghijkl', '123456789012']) assert.ok(!isRandomSegment(w), w);
});
test('webPathWarning / warnWorkerConfig', () => {
  assert.match(webPathWarning('/portal/login')!, /no random segment/);
  assert.equal(webPathWarning('/portal/s/k7m2qd9x4t1vbn/login'), undefined);
  assert.ok(pathHasRandomSegment('/a/k7m2qd9x4t1vbn'));
  const d = { host: 'files.example.com', id: 'x', device: 'd', file: 'f' };
  assert.equal(warnWorkerConfig({ zone: 'example.com', decoys: [{ ...d, path: '/share/q3-report' }] }).length, 1);
  assert.equal(warnWorkerConfig({ zone: 'example.com', decoys: [{ ...d, path: '/share/s/k7m2qd9x4t1vbn/q3' }] }).length, 0);
});
