// One command: deploy the decoy Worker. Usage: npm run decoys:deploy   (or node scripts/deploy-worker.ts)
//   --email    also send email alerts from the Worker (needs Cloudflare Email Routing + "email_from" in worker.json). Off by default; the canarytokens backup needs none of this.
//   --dry-run  validate, write the private config, print the plan, deploy nothing (and never logs in).
//   --dir HOUSEHOLD_DIR   --config FILE   (defaults: household/, household/worker.json)
// ntfy access token (optional): if NTFY_TOKEN is in the environment (the setup wizard passes it from a hidden prompt) it is sent
// to Cloudflare with `wrangler secret put` through stdin. It is never written to a file. Without it the Worker alerts anonymously.
// Auth: if CLOUDFLARE_API_TOKEN is set it is used and `wrangler login` is never run (token steps in docs/TUTORIAL.md).
// It: checks `wrangler whoami` and runs `wrangler login` only if needed; reads the ntfy topic and settings from
// household/ and asks only for what is missing; deploys with the secret attached; then checks the live host
// WITHOUT firing an alert and prints the one manual step left.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { args, householdDir, loadHousehold, loadRegistry, repoRoot } from './lib.ts';
import { checkWorkerConfig, type WorkerConfig } from './worker-config.ts';

const usage = 'Usage: npm run decoys:deploy -- [--email] [--dry-run] [--dir HOUSEHOLD_DIR] [--config FILE]';
const opt = args({ dir: 'value', config: 'value', email: 'bool', 'dry-run': 'bool' }, usage);
const dir = householdDir(opt.dir);
const cfgPath = typeof opt.config === 'string' ? resolve(opt.config) : join(dir, 'worker.json');
const dry = opt['dry-run'] === true;
const fail = (m: string): never => { console.error(m); process.exit(1); };
const say = (m: string) => console.log(m);
if (!existsSync(cfgPath)) fail(`worker config not found: ${cfgPath}\n(run `npm run decoys:setup`; it creates household/worker.json for you)`);

const cfg: WorkerConfig = JSON.parse(readFileSync(cfgPath, 'utf8'));
const hh = loadHousehold(dir);

// Ask only for what is missing (and only if a person is there to answer).
async function ask(what: string): Promise<string> {
  if (!process.stdin.isTTY) return fail(`${what} is missing and there is no terminal to ask in. Add it to household/ and run again.`);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const v = (await rl.question(`${what}: `)).trim();
  rl.close();
  return v || fail(`${what} is required`);
}
if (!cfg.zone) cfg.zone = await ask('Your domain on Cloudflare (e.g. example.com)');
const ntfyServer = (hh?.alerts?.ntfy_server || 'https://ntfy.sh').replace(/\/$/, '');
const topic = hh?.alerts?.ntfy_topic || (dry ? '<asked at deploy time>' : await ask('ntfy topic (the secret part of your ntfy URL)'));

const wantEmail = opt.email === true;
const to = hh?.alerts?.email;
if (wantEmail && (!cfg.email_from || !to)) fail('--email needs "email_from" in worker.json and alerts.email in household.yaml');

const problems = checkWorkerConfig(cfg, loadRegistry(dir).tokens);
if (problems.length) { for (const p of problems) console.error(`ERROR worker.json: ${p}`); fail('Fix the problems above; nothing written.'); }

const out = join(dir, 'artifacts', 'wrangler.generated.json');
if (relative(dir, out).startsWith('..')) fail('refusing to write outside the household folder');
const hosts = [...new Set(cfg.decoys.map(d => d.host.toLowerCase()))];
const wrangler = {
  name: cfg.worker_name ?? 'edge-gateway',
  main: join(repoRoot, 'worker', 'src', 'index.ts'),
  compatibility_date: '2025-09-01',
  workers_dev: false,
  preview_urls: false,
  observability: { enabled: true },   // Workers Logs: alert failures are readable in the dashboard (Workers & Pages > Logs)
  // Custom Domains: Cloudflare creates the proxied DNS record and the certificate for each decoy host itself.
  // Only the decoy hosts are listed, so real sites are never touched.
  routes: hosts.map(h => ({ pattern: h, custom_domain: true, zone_name: cfg.zone })),
  vars: { DECOYS: JSON.stringify({ decoys: cfg.decoys, dedupe_seconds: cfg.dedupe_seconds }), ...(wantEmail ? { ALERT_FROM: cfg.email_from, ALERT_TO: to } : {}) },
  ...(wantEmail ? { send_email: [{ name: 'EMAIL', destination_address: to }] } : {}),
  ...(cfg.kv_namespace_id ? { kv_namespaces: [{ binding: 'DEDUPE', id: cfg.kv_namespace_id }] } : {}),
};
mkdirSync(join(dir, 'artifacts'), { recursive: true });
writeFileSync(out, JSON.stringify(wrangler, null, 2) + '\n', { mode: 0o600 });
say(`decoys: ${cfg.decoys.length}   hosts: ${hosts.join(', ')}   alerts: ntfy${wantEmail ? ' + email' : ''}`);
if (dry) { say(`[dry-run] wrote ${out}. Nothing deployed, no login.`); process.exit(0); }

const ntfyToken = (process.env.NTFY_TOKEN ?? '').trim();
const env = { ...process.env };
delete env.NTFY_TOKEN;   // wrangler itself never needs it
const wr = (a: string[], o: { quiet?: boolean } = {}) =>
  spawnSync('npx', ['--yes', 'wrangler', ...a], { cwd: repoRoot, env, stdio: o.quiet ? 'ignore' : 'inherit' });

// 1. Authentication. A scoped API token in the environment wins: never run `wrangler login` (its OAuth grant is broad).
//    The token is read from the environment only and is never written to any file.
if (env.CLOUDFLARE_API_TOKEN) {
  say('Using CLOUDFLARE_API_TOKEN from the environment; not running wrangler login.');
  if (!env.CLOUDFLARE_ACCOUNT_ID) env.CLOUDFLARE_ACCOUNT_ID = await ask('Cloudflare account ID (dashboard > Workers & Pages, right-hand side; a token this narrow cannot look it up)');
} else if (wr(['whoami', '--json'], { quiet: true }).status !== 0) {
  // No token: log in only if needed.
  say('Not logged in to Cloudflare. Opening the login page (or set CLOUDFLARE_API_TOKEN for a scoped token instead)...');
  if (wr(['login']).status !== 0 || wr(['whoami', '--json'], { quiet: true }).status !== 0) fail('Login did not complete. Run again when ready.');
}

// 2. Deploy with the ntfy URL attached as a secret (via a temporary 0600 file that is deleted straight after).
const secretsFile = join(dir, 'artifacts', '.worker-secrets.json');
writeFileSync(secretsFile, JSON.stringify({ NTFY_URL: `${ntfyServer}/${topic}` }), { mode: 0o600 });
say('Deploying. If wrangler asks whether to replace an existing DNS record for a decoy host, answer yes.');
const dep = wr(['deploy', '--config', out, '--secrets-file', secretsFile]);
rmSync(secretsFile, { force: true });
if (dep.status === 0 && ntfyToken) {
  // Secret from stdin: no file, no command-line argument, nothing in the shell history.
  const put = spawnSync('npx', ['--yes', 'wrangler', 'secret', 'put', 'NTFY_TOKEN', '--config', out], { cwd: repoRoot, env, input: ntfyToken, stdio: ['pipe', 'inherit', 'inherit'] });
  if (put.status !== 0) fail('The Worker deployed, but setting the NTFY_TOKEN secret failed (see above). Alerts are anonymous until you run the wizard again.');
  say('ntfy access token set as the NTFY_TOKEN secret: alerts are sent authenticated.');
} else if (dep.status === 0) say('No ntfy access token given: alerts are sent anonymously (any NTFY_TOKEN secret from an earlier run is kept).');
if (dep.status !== 0) fail(`Deploy failed (see above). Nothing else was changed.${env.CLOUDFLARE_API_TOKEN ? ' With a scoped token, an authentication or permission error usually means the token lacks a permission or the wrong account/zone was selected; see the token steps in docs/TUTORIAL.md.' : ''}`);

// 3. Check the live host without alerting: HEAD on a path that is not a decoy path. Certificates can take a minute.
async function check(host: string): Promise<string> {
  let last = 'no answer';
  for (let i = 0; i < 12; i++) {
    try {
      const r = await fetch(`https://${host}/`, { method: 'HEAD', redirect: 'manual' });
      const leak = [...r.headers.entries()].some(([k, v]) => /canary/i.test(k + v));
      if (r.status === 404 && !leak) return 'OK (bland 404, no alert fired)';
      last = `HTTP ${r.status}${leak ? ' with a revealing header' : ''}`;
    } catch (e) { last = (e as Error).message; }
    await new Promise(r => setTimeout(r, 5000));
  }
  return `NOT READY: ${last}. Wait a minute and run again, or check the host in Workers & Pages > ${wrangler.name} > Settings > Domains.`;
}
say('\nChecking the live site (no alert is sent by this check)...');
for (const h of hosts) say(`  ${h}: ${await check(h)}`);

say('\nSelf-test: open each decoy URL ONCE on your phone, on mobile data (a bland 404 anywhere else is correct and sends nothing):');
for (const d of cfg.decoys) say(`  ${d.id}  https://${d.host}${d.path}`);
say('You should see a sign-in page and get an ntfy alert naming the decoy. No alert? See docs/TROUBLESHOOTING.md.');
