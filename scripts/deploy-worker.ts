import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { args, householdDir, loadHousehold, loadRegistry, repoRoot } from './lib.ts';
import { deployPermissions, preflight, wranglerPackage } from './cloudflare.ts';
import { ntfyOrigin } from './wizard-lib.ts';
import { checkWorkerConfig, withLegacyHosts } from './worker-config.ts';

const usage = 'Usage: npm run decoys:deploy -- [--email] [--dry-run] [--dir HOUSEHOLD_DIR] [--config FILE]';
const opt = args({ dir: 'value', config: 'value', email: 'bool', 'dry-run': 'bool' }, usage);
const dir = householdDir(opt.dir);
const cfgPath = typeof opt.config === 'string' ? resolve(opt.config) : join(dir, 'worker.json');
const dry = opt['dry-run'] === true;
const fail = (m: string): never => { console.error(m); process.exit(1); };
const say = (m: string) => console.log(m);
if (!existsSync(cfgPath)) fail(`worker config not found: ${cfgPath}\n(run npm run decoys:setup to create household/worker.json for you)`);

const cfg = withLegacyHosts(JSON.parse(readFileSync(cfgPath, 'utf8')));
const hh = loadHousehold(dir);

// Ask only for what is missing (and only if a person is there to answer).
async function ask(what: string): Promise<string> {
  if (!process.stdin.isTTY) return fail(`${what} is missing and there is no terminal to ask in. Add it to household/ and run again.`);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const v = (await rl.question(`${what}: `)).trim();
  rl.close();
  return v || fail(`${what} is required`);
}
if (!cfg.zone) fail('Set zone in worker.json before deploying.');
let ntfyServer: string;
try { ntfyServer = ntfyOrigin(hh?.alerts?.ntfy_server || 'https://ntfy.sh'); }
catch { fail('Set alerts.ntfy_server to a verified HTTPS URL without credentials, a query or a fragment.'); }
const topic = hh?.alerts?.ntfy_topic;

const wantEmail = opt.email === true;
const to = hh?.alerts?.email;
if (wantEmail && (!cfg.email_from || !to)) fail('--email needs "email_from" in worker.json and alerts.email in household.yaml');

const problems = checkWorkerConfig(cfg, loadRegistry(dir).tokens);
if (problems.length) { for (const p of problems) console.error(`ERROR worker.json: ${p}`); fail('Fix the problems above; nothing written.'); }

const hosts = [...new Set(cfg.decoys.map(d => d.host.toLowerCase()))];
const name = cfg.worker_name ?? 'edge-gateway';
const makeWranglerConfig = () => ({
  name,
  main: join(repoRoot, 'worker', 'src', 'index.ts'),
  compatibility_date: '2025-09-01',
  workers_dev: false,
  preview_urls: false,
  observability: { enabled: false, logs: { enabled: false, invocation_logs: false } },
  routes: hosts.map(h => ({ pattern: h, custom_domain: true, zone_name: cfg.zone })),
  vars: {
    ...(cfg.deployment_id ? { KIT_DEPLOYMENT: cfg.deployment_id } : {}),
    ...(wantEmail ? { ALERT_FROM: cfg.email_from, ALERT_TO: to } : {}),
  },
  ...(wantEmail ? { send_email: [{ name: 'EMAIL', destination_address: to }] } : {}),
  ...(cfg.kv_namespace_id ? { kv_namespaces: [{ binding: 'DEDUPE', id: cfg.kv_namespace_id }] } : {}),
});

say(`decoys: ${cfg.decoys.length}   hosts: ${hosts.join(', ')}   alerts: ntfy${wantEmail ? ' + email' : ''}`);
if (dry) { say(`[dry-run] would check resource ownership and deploy ${name} to ${hosts.join(', ')}. No network calls or files written.`); process.exit(0); }

const token = process.env.CLOUDFLARE_API_TOKEN;
if (!token) fail(`Use npm run decoys:setup for a hidden token prompt, or set CLOUDFLARE_API_TOKEN with: ${deployPermissions}.`);
const account = process.env.CLOUDFLARE_ACCOUNT_ID || cfg.account_id || await ask('Cloudflare account ID');
if (!/^[a-f0-9]{32}$/i.test(account)) fail('Invalid Cloudflare account ID.');
let conflicts: string[];
try { conflicts = await preflight(token, account, cfg, name); }
catch (e) { fail((e as Error).message); }
if (conflicts.length) {
  for (const conflict of conflicts) console.error(conflict);
  if (!process.stdin.isTTY || await ask('Review the named resources in Cloudflare, then type REPLACE to continue') !== 'REPLACE') {
    fail('Deploy stopped before uploading. Choose unused resources or verify ownership before continuing.');
  }
}

const ntfyToken = (process.env.NTFY_TOKEN ?? '').trim();
if (!topic || !/^[A-Za-z0-9_-]+$/.test(topic)) fail('Set alerts.ntfy_topic to a single topic name.');
const secrets = {
  DECOYS: JSON.stringify({ decoys: cfg.decoys.map(({ fallback_url: _url, ...d }) => d), dedupe_seconds: cfg.dedupe_seconds }),
  NTFY_URL: `${ntfyServer}/${topic}`,
  ...(ntfyToken ? { NTFY_TOKEN: ntfyToken } : {}),
  FALLBACK_URLS: JSON.stringify(Object.fromEntries(cfg.decoys.filter(d => d.fallback_url).map(d => [d.id, d.fallback_url]))),
};
const env = { ...process.env, CLOUDFLARE_ACCOUNT_ID: account, WRANGLER_SEND_METRICS: 'false' };
delete env.NTFY_TOKEN;
const artifacts = join(dir, 'artifacts');
mkdirSync(artifacts, { recursive: true });
const temporary = mkdtempSync(join(artifacts, '.deploy-'));
let deployError: string | undefined;
try {
  if (!cfg.deployment_id) {
    cfg.deployment_id = randomBytes(16).toString('hex');
    const staging = mkdtempSync(join(dirname(cfgPath), '.worker-config-'));
    try {
      const updated = join(staging, 'worker.json');
      writeFileSync(updated, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
      renameSync(updated, cfgPath);
    } finally { rmSync(staging, { recursive: true, force: true }); }
  }
  const out = join(temporary, 'wrangler.json');
  const secretsFile = join(temporary, 'secrets.json');
  writeFileSync(out, JSON.stringify(makeWranglerConfig()), { mode: 0o600, flag: 'wx' });
  writeFileSync(secretsFile, JSON.stringify(secrets), { mode: 0o600, flag: 'wx' });
  const result = spawnSync('npx', ['--yes', wranglerPackage, 'deploy', '--strict', '--config', out, '--secrets-file', secretsFile], { cwd: repoRoot, env, stdio: 'inherit' });
  if (result.status !== 0) throw new Error('Deploy failed. Check Wrangler output and confirm the Worker and Custom Domain state before retrying.');
  // Erase files left by the old deploy path after this deployment has succeeded.
  for (const legacy of ['wrangler.generated.json', '.worker-secrets.json']) rmSync(join(artifacts, legacy), { force: true });
} catch (e) {
  deployError = (e as Error).message;
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
if (deployError) fail(deployError);

// 3. Check the live host without alerting: HEAD on a path that is not a decoy path. Certificates can take a minute.
async function check(host: string): Promise<string> {
  let last = 'no answer';
  for (let i = 0; i < 12; i++) {
    try {
      const r = await fetch(`https://${host}/`, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(5000) });
      const leak = [...r.headers.entries()].some(([k, v]) => /canary/i.test(k + v));
      if (r.status === 404 && !leak) return 'OK (bland 404, no alert fired)';
      last = `HTTP ${r.status}${leak ? ' with a revealing header' : ''}`;
    } catch { last = 'request failed'; }
    await new Promise(r => setTimeout(r, 5000));
  }
  return `NOT READY: ${last}. Wait a minute and run again, or check the host in Workers & Pages > ${name} > Settings > Domains.`;
}
say('\nChecking the live site (no alert is sent by this check)...');
for (const h of hosts) say(`  ${h}: ${await check(h)}`);

say('Self-test each decoy from its placed file or run npm run decoys:setup -- --from selftest.');
