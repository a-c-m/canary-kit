import test from 'node:test';
import assert from 'node:assert/strict';
import { preflight } from '../../scripts/cloudflare.ts';
import { buildTemplate, ntfyOrigin } from '../../scripts/wizard-lib.ts';
import { withLegacyHosts, type WorkerConfig } from '../../scripts/worker-config.ts';

const account = 'a'.repeat(32);
const cfg = buildTemplate({ zone: 'example.com', subdomain: 'access', device: 'example', os: 'linux', email: 'you@example.com' }).worker;

function mock(options: { script?: Record<string, unknown>; dns?: object[]; domain?: object[]; rejectDns?: boolean } = {}) {
  return (async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin, 'https://api.cloudflare.com');
    assert.equal(init?.redirect, 'error');
    const path = url.pathname;
    const reply = (result: unknown) => Response.json({ success: true, result });
    if (path.endsWith('/zones')) return reply([{ id: 'test-zone', name: 'example.com' }]);
    if (path.endsWith('/workers/routes')) return reply([]);
    if (path.endsWith('/workers/scripts')) return reply(options.script ? [{ id: cfg.worker_name }] : []);
    if (path.endsWith('/settings')) return options.script ? reply(options.script) : new Response(null, { status: 404 });
    if (path.endsWith('/workers/domains')) return reply(options.domain ?? []);
    if (path.endsWith('/dns_records')) {
      assert.equal(url.searchParams.get('name.exact'), 'access.example.com');
      return options.rejectDns ? new Response(null, { status: 403 }) : reply(options.dns ?? []);
    }
    throw new Error('Unexpected mock endpoint');
  }) as typeof fetch;
}

test('new deployments have unique names and allow only unused resources by default', async () => {
  assert.notEqual(cfg.worker_name, buildTemplate({ zone: cfg.zone, subdomain: 'access', device: 'example', os: 'linux', email: 'you@example.com' }).worker.worker_name);
  assert.deepEqual(await preflight('test', account, cfg, cfg.worker_name, mock()), []);
  const dns = [{ name: 'access.example.com', type: 'CNAME' }];
  assert.match((await preflight('test', account, cfg, cfg.worker_name, mock({ dns })))[0], /DNS records already exist/);
  assert.match((await preflight('test', account, cfg, cfg.worker_name, mock({ script: {} })))[0], /already exists/);
  await assert.rejects(preflight('test', account, cfg, cfg.worker_name, mock({ rejectDns: true })), /check DNS records/);
});

test('legacy redeploy can verify an existing Worker and its attached domain without changing names or paths', async () => {
  const { deployment_id: _marker, ...legacy } = cfg;
  assert.deepEqual(withLegacyHosts(legacy), legacy);
  const script = { bindings: [{ name: 'DECOYS', text: JSON.stringify({ decoys: legacy.decoys }) }] };
  const domain = [{ service: legacy.worker_name, zone_id: 'test-zone', hostname: 'access.example.com', environment: 'production' }];
  const dns = [{ type: 'Worker', name: 'access.example.com' }];
  assert.deepEqual(await preflight('test', account, legacy, legacy.worker_name, mock({ script, domain, dns })), []);
  const migrated = { ...cfg, decoys: cfg.decoys.slice(1) };
  const marked = { bindings: [{ name: 'KIT_DEPLOYMENT', text: cfg.deployment_id }] };
  assert.deepEqual(await preflight('test', account, migrated, cfg.worker_name, mock({ script: marked, domain, dns })), []);
  assert.equal((await preflight('test', account, legacy, legacy.worker_name, mock({ script, domain, dns: [...dns, { type: 'A', name: 'access.example.com' }] }))).length, 1);
});

test('legacy host fallback only applies when the per-decoy hostname is missing', () => {
  const { host: _host, ...hostless } = cfg.decoys[0];
  const source = { ...cfg, decoys: [hostless, cfg.decoys[1]] } as WorkerConfig;
  const resolved = withLegacyHosts(source);
  assert.equal(resolved.decoys[0].host, 'vault.example.com');
  assert.equal(resolved.decoys[0].path, hostless.path);
  assert.equal(resolved.decoys[1].host, 'access.example.com');
  assert.equal(source.decoys[0].host, undefined);
});

test('ntfy requires HTTPS with no embedded credentials or query', () => {
  assert.equal(ntfyOrigin('https://notify.example.com/base/'), 'https://notify.example.com/base');
  for (const url of ['http://notify.example.com', 'https://a@notify.example.com', 'https://notify.example.com?x=1']) {
    assert.throws(() => ntfyOrigin(url), /HTTPS/);
  }
});
