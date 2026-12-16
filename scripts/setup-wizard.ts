// Guided setup: npm run decoys:setup   (macOS; also works on Linux). The one command a newcomer runs.
// First run (no household/ yet): asks for your domain, creates a private template (random decoy paths, ntfy topic), then goes on.
// Steps: 1 check config, 2 place decoy files here, 3 create a scoped short-lived Cloudflare token, 4 paste it + your ntfy token and
// deploy the Worker, 5 self-test, 6 delete the token. Each step prints one instruction, opens the exact dashboard page and copies what you must paste.
// Tokens are read at hidden prompts, cleaned, verified, kept in memory only (and in the deploy child's environment), never written anywhere.
// Ctrl-C at any point is safe: nothing is left half-done.
// Usage: npm run decoys:setup -- [--dry-run] [--from place|redeploy|token|selftest|cleanup] [--logs] [--dir HOUSEHOLD_DIR] [--config FILE]
//   --dry-run     print the steps and URLs; open nothing, copy nothing, ask nothing, deploy nothing (a first-run template is still written).
//   --from token  you already created a Cloudflare token: resume at the paste step.
//   --from redeploy  config changed (new decoys or paths): make a fresh short-lived token, then deploy.
//   --logs        live Worker logs (wrangler tail) to see why an alert did not arrive; needs a token too.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { args, householdDir, loadHousehold, repoRoot, today } from './lib.ts';
import { deployPermissions, preflight, wranglerPackage } from './cloudflare.ts';
import { PLACEHOLDER_ZONE, ntfyOrigin, apiTokensUrl, buildTemplate, describeNtfyAccount, describeVerify, fromSteps, isAccountId, isDnsLabel, suggestSubdomain, ntfyTokenProblem, sanitizeNtfyToken, sanitizeToken, tokenName, tokenProblem, tokenUrl, tomorrow, workersHomeUrl } from './wizard-lib.ts';
import { withLegacyHosts } from './worker-config.ts';

const usage = 'Usage: npm run decoys:setup -- [--dry-run] [--from place|redeploy|token|selftest|cleanup] [--logs] [--dir HOUSEHOLD_DIR] [--config FILE]';
const opt = args({ dir: 'value', config: 'value', from: 'value', logs: 'bool', 'dry-run': 'bool' }, usage);
const start = typeof opt.from === 'string' ? (fromSteps[opt.from] ?? 0) : 1;
if (!start) { console.error(`--from must be one of: ${Object.keys(fromSteps).join(', ')}`); process.exit(2); }
const dry = opt['dry-run'] === true;
const dir = householdDir(opt.dir);
const cfgPath = typeof opt.config === 'string' ? resolve(opt.config) : join(dir, 'worker.json');
const fail = (m: string): never => { console.error(m); process.exit(1); };
if (!dry && !process.stdin.isTTY) fail('decoys:setup is interactive and needs a terminal. Use --dry-run to just see the steps.');

const bye = (): never => { console.log('\nStopped. Nothing is half-done. If you already created an API token, delete it: ' + apiTokensUrl); process.exit(130); };
process.on('SIGINT', bye);

/** One line from the terminal. Ctrl-C exits cleanly. */
function line(prompt: string): Promise<string> {
  return new Promise(res => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    rl.on('SIGINT', () => { rl.close(); bye(); });
    rl.question(prompt, a => { rl.close(); res(a.trim()); });
  });
}

/** Hidden input: no echo; accepts paste; Backspace works; Ctrl-C exits cleanly. */
function hidden(prompt: string): Promise<string> {
  return new Promise(res => {
    process.stdout.write(prompt);
    let buf = '';
    const stdin = process.stdin;
    stdin.setRawMode(true); stdin.resume(); stdin.setEncoding('utf8');
    const done = (v?: string) => { stdin.setRawMode(false); stdin.pause(); stdin.off('data', on); process.stdout.write('\n'); if (v === undefined) bye(); else res(v); };
    const on = (chunk: string) => {
      for (const c of chunk) {
        if (c === '\u0003') return done();
        if (c === '\r' || c === '\n') return done(buf.trim());
        if (c === '\u007f' || c === '\b') buf = buf.slice(0, -1); else if (c >= ' ') buf += c;
      }
    };
    stdin.on('data', on);
  });
}


async function cf(path: string, token: string): Promise<{ status: number; body: unknown }> {
  try {
    const r = await fetch(`https://api.cloudflare.com/client/v4${path}`, { headers: { Authorization: `Bearer ${token}` } });
    return { status: r.status, body: await r.json().catch(() => null) };
  } catch (e) { return { status: 0, body: { errors: [{ message: `could not reach Cloudflare (${(e as Error).message})` }] } }; }
}
/** GET /user/tokens/verify (user tokens), falling back to the account-token form. Shows no token text. */
async function verifyToken(token: string, account: string) {
  const u = await cf('/user/tokens/verify', token);
  const du = describeVerify(u.status, u.body);
  if (du.ok || !account) return du;
  const a = await cf(`/accounts/${account}/tokens/verify`, token);
  const da = describeVerify(a.status, a.body);
  return da.ok ? da : du;
}
/** Hidden paste -> clean -> verify with Cloudflare -> probe Workers access. Loops until the token is usable. */
async function acquireToken(checkDeploy = true): Promise<string> {
  let token = '';
  for (;;) {
    token = sanitizeToken(await hidden('  Paste the token (hidden), then Enter: '));
    const bad = tokenProblem(token);
    if (bad) { console.log(`  That is not a usable token: ${bad}. Try again (Ctrl-C to stop).`); continue; }
    console.log(`  Got ${token.length} characters. Checking with Cloudflare...`);
    const v = await verifyToken(token, accountId);
    if (!v.ok) { console.log('  Cloudflare could not verify the token. Check its scope and expiry, then paste again.'); continue; }
    if (checkDeploy) {
      try { await preflight(token, accountId, cfg, cfg.worker_name ?? 'edge-gateway'); }
      catch (e) { console.log(`  ${(e as Error).message}`); continue; }
      console.log('  Account, zone, Routes and DNS read checks passed. Wrangler checks write access when deploying.');
    }
    return token;
  }
}

/** Hidden paste of the ntfy access token -> clean -> check with ntfy. Blank = anonymous. Returns '' or the token. */
async function acquireNtfyToken(): Promise<string> {
  let server: string;
  try { server = ntfyOrigin(loadHousehold(dir)?.alerts?.ntfy_server || 'https://ntfy.sh'); }
  catch { return fail('Set alerts.ntfy_server to a verified HTTPS URL without credentials, a query or a fragment.'); }
  console.log(`  Verify this ntfy server before pasting a token: ${server}`);
  console.log('  ntfy access token (ntfy web app > Account > Access tokens; it starts with tk_). Press Enter to omit it from this upload.');
  for (;;) {
    const t = sanitizeNtfyToken(await hidden('  Paste the ntfy token (hidden), or just Enter to skip: '));
    if (!t) { console.log('  Skipped: an existing ntfy secret is retained. A fresh Worker publishes anonymously (ntfy.sh may rate-limit it).'); return ''; }
    const bad = ntfyTokenProblem(t);
    if (bad) { console.log(`  That is not a usable ntfy token: ${bad}. Try again, or Enter to skip.`); continue; }
    let status = 0, body: unknown = null;
    try { const r = await fetch(`${server}/v1/account`, { headers: { Authorization: `Bearer ${t}` }, redirect: 'error', signal: AbortSignal.timeout(5000) }); status = r.status; body = await r.json().catch(() => null); } catch { /* offline: describeNtfyAccount copes */ }
    const v = describeNtfyAccount(status, body);
    console.log(`  ${v.message}`);
    if (!v.ok) continue;
    return t;
  }
}

const tool = (cmds: string[][]) => cmds.find(c => spawnSync('which', [c[0]], { stdio: 'ignore' }).status === 0);
function open(url: string) {
  const o = tool([['open'], ['xdg-open']]);
  if (o) spawnSync(o[0], [url], { stdio: 'ignore' });
  console.log(`  Page: ${url}${o ? '' : '   (could not open a browser; open this yourself)'}`);
}
function copy(text: string, what: string, secret = false) {
  const c = tool([['pbcopy'], ['wl-copy'], ['xclip', '-selection', 'clipboard']]);
  const ok = c && spawnSync(c[0], c.slice(1), { input: text }).status === 0;
  console.log(ok && secret ? `  ${what} copied to the clipboard.` : `  ${what}: ${text}${ok ? '   (copied to the clipboard)' : ''}`);
}
const enter = (msg = 'Press Enter when done') => line(`\n  [${msg}] `);

const date = today();
const steps = [
  'Check the config',
  'Place the decoy files on this computer',
  'Create a scoped, short-lived Cloudflare token',
  'Paste the tokens (hidden) and deploy the Worker',
  'Self-test from your phone',
  'Delete the Cloudflare token',
];
const name = tokenName(date);
const head = (k: number) => console.log(`\n=== Step ${k} of ${steps.length}: ${steps[k - 1]} ===`);
const node = (script: string, extra: string[] = []) => spawnSync(process.execPath, [join(repoRoot, 'scripts', script), '--dir', dir, ...extra], { stdio: 'inherit', cwd: repoRoot });

console.log('Decoy setup wizard' + (dry ? ' (dry run: nothing is opened, copied, asked or deployed)' : ''));

// ---- First run: no household/ yet -> ask two things and write a private template ----
const hasAny = ['worker.json', 'tokens.json', 'household.yaml'].some(f => existsSync(join(dir, f)));
if (!existsSync(cfgPath)) {
  if (typeof opt.config === 'string' || hasAny) fail(`worker config not found: ${cfgPath}\n(delete the other files in ${dir} to let the wizard create a fresh set, or see docs/TUTORIAL.md "Add a decoy")`);
  const os = process.platform === 'darwin' ? 'mac' : process.platform === 'linux' ? 'linux' : fail('The wizard runs on macOS or Linux. On Windows use WSL, or follow docs/TUTORIAL.md.');
  console.log(`\nFirst run: creating your private config in ${dir} (git-ignored).`);
  const proposal = suggestSubdomain();
  let subdomain = proposal;
  let zone = PLACEHOLDER_ZONE, email = 'you@example.com', fallbackUrl = '';
  if (!dry) {
    while (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(zone) || zone === PLACEHOLDER_ZONE) zone = (await line('  Your domain on Cloudflare (e.g. team.example.com): ')).toLowerCase();
    console.log('  Choose an unused subdomain that fits your domain. DNS is checked after you enter the Cloudflare token.');
    for (;;) {
      subdomain = await line(`  Subdomain label [${proposal}] (Enter to accept): `) || proposal;
      if (isDnsLabel(subdomain)) break;
      console.log('  Enter one label, 1–63 letters, digits or hyphens, starting and ending with a letter or digit.');
    }
    while (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email === 'you@example.com') email = await line('  Your email for the backup alert (canarytokens): ');
    console.log('  Backup alert (optional but recommended): a second, independent route if ntfy is ever down.');
    console.log('  On canarytokens.org choose "Web bug / URL", enter your email and any memo, create it, and paste the token URL here.');
    open('https://canarytokens.org/nest/');
    fallbackUrl = await hidden('  Paste the backup token URL (hidden), or press Enter to skip: ');
    if (fallbackUrl && !/^https:\/\/\S+$/.test(fallbackUrl)) { console.log('  Not a https:// URL: skipped (add "fallback_url" to household/worker.json later).'); fallbackUrl = ''; }
  } else console.log(`  [dry-run] would ask for your domain and email; using ${proposal}.${zone} and ${email} for the template.`);
  const t = buildTemplate({ zone, subdomain, device: hostname().split('.')[0].toLowerCase(), os, email, fallbackUrl: fallbackUrl || undefined });
  mkdirSync(join(dir, 'artifacts'), { recursive: true });
  const put = (f: string, body: string) => writeFileSync(join(dir, f), body, { mode: 0o600 });
  put('household.yaml', t.household);
  put('worker.json', JSON.stringify(t.worker, null, 2) + '\n');
  put('tokens.json', JSON.stringify(t.tokens, null, 2) + '\n');
  for (const a of t.artifacts) put(join('artifacts', a.name), a.text);
  console.log(`  Wrote household.yaml, worker.json, tokens.json and ${t.artifacts.length} decoy files with fresh random paths and a random ntfy topic.`);
  console.log('  The decoy file locations are samples. To use your own, press Ctrl-C now, edit "file" in worker.json and "path" in tokens.json, then run this again (docs/TUTORIAL.md).');
}

const cfg = withLegacyHosts(JSON.parse(readFileSync(cfgPath, 'utf8')));
const hosts = [...new Set((cfg.decoys ?? []).map(d => d.host.toLowerCase()))];
if (!cfg.zone || hosts.length === 0) fail('worker.json needs "zone" and at least one decoy');
if (cfg.zone === PLACEHOLDER_ZONE && !dry) fail(`Edit "zone" in ${cfgPath} (and the "host" of each decoy) to your own domain, then run this again.`);

// Account ID: from worker.json, else ask once and save (not a secret).
let accountId = cfg.account_id ?? '';
if (!accountId && !dry) {
  console.log('\nI need your Cloudflare account ID once (it is not secret; I save it in household/worker.json).');
  open(workersHomeUrl); console.log('  Copy "Account ID" from the Account Details panel, then paste it here.');
  while (!isAccountId(accountId)) { accountId = await line('  Account ID (32 characters): '); if (!isAccountId(accountId)) console.log('  That does not look like an account ID.'); }
  cfg.account_id = accountId;
  writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
  console.log('  Saved.');
} else if (!accountId) console.log('\n(no account_id in worker.json yet; a real run will ask for it once and save it)');

if (opt.logs) {
  console.log('\nLive Worker logs. Create a token as in step 3 (Account > Workers Scripts > Edit is enough) if you have none.');
  if (dry) { console.log('  [dry-run] would ask for the token (hidden), verify it, then run: wrangler tail ' + (cfg.worker_name ?? 'edge-gateway') + ' --format pretty'); process.exit(0); }
  if (!accountId) fail('no account_id in worker.json; run the normal setup once first');
  open(tokenUrl(accountId, name)); const tok = await acquireToken(false);
  console.log(`\nStreaming logs for "${cfg.worker_name ?? 'edge-gateway'}". Now open a decoy URL on your phone (mobile data). "alert ... delivered" or "ALERT FAILED" shows what happened. Ctrl-C to stop.\n`);
  const child = spawn('npx', ['--yes', wranglerPackage, 'tail', cfg.worker_name ?? 'edge-gateway', '--format', 'pretty'], {
    cwd: repoRoot, stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, CLOUDFLARE_API_TOKEN: tok, CLOUDFLARE_ACCOUNT_ID: accountId, WRANGLER_SEND_METRICS: 'false' },
  });
  const lines = createInterface({ input: child.stdout });
  lines.on('line', (value) => {
    // Strip request URLs and free-form log text from older Worker versions.
    const alert = value.match(/^\s*\((?:log|error)\) (alert [\w-]+ (?:delivered via fallback|delivered|NOT DELIVERED))[^:]*: (.*)$/);
    if (alert) {
      const channels = alert[2].match(/\b(?:ntfy|email|fallback)=(?:HTTP \d{3}|ok|error|not configured)\b/g);
      console.log([alert[1], ...(channels ?? [])].join(' '));
    }
  });
  const status = await new Promise<number>(done => {
    child.once('error', () => done(1));
    child.once('close', code => done(code ?? 1));
  });
  if (status) console.error('Could not stream Worker logs. Check Workers Scripts permissions and the Worker name.');
  console.log(`\nDelete the token when you are done: ${apiTokensUrl}`);
  process.exit(status);
}

// 1
if (start <= 1) {
head(1);
const v = node('validate.ts', ['--config', cfgPath]);
if (v.status !== 0) fail('Fix the errors above, then run this again. Nothing was deployed.');
const hh = loadHousehold(dir);
console.log('  Phone alerts: install the free ntfy app and subscribe to your private topic.');
if (dry) console.log('  [dry-run] the topic is copied in a real run.');
else { copy(hh?.alerts?.ntfy_topic ?? '', 'Your ntfy topic (keep it secret)', true); await enter('Press Enter once you are subscribed in the ntfy app'); }
}
// 2
if (start <= 2) {
head(2);
console.log('  Preview of what will be written (an existing file is never overwritten):');
const dryRun = node('place-unix.ts', ['--dry-run']);
if (dryRun.status !== 0) fail('The placement preview failed (see above).');
if (!dry) {
  await enter('Press Enter to place these files for real (Ctrl-C to skip)');
  if (node('place-unix.ts').status !== 0) fail('Placing failed (see above).');
}
}
// 3
if (start <= 3) {
head(3);
const turl = tokenUrl(accountId || undefined, name);
console.log('  The page pre-fills Workers Scripts Edit. Add the zone permissions before creating the token.');
console.log(`  Scope the token to this account and ${cfg.zone}: ${deployPermissions}.`);
console.log(`  Set the expiry (TTL end date) to tomorrow: ${tomorrow()}.`);
console.log('  Click Continue to summary > Create Token, then copy the token (shown once).');
if (dry) console.log(`  Page: ${turl}\n  Token name: ${name}`); else { copy(name, 'Token name'); open(turl); await enter('Press Enter once the token is copied'); }
}
// 4
if (start <= 4) {
head(4);
let token = '';
if (dry) console.log('  Paste the Cloudflare token at a hidden prompt (paste markers and whitespace are stripped); it is checked with Cloudflare before anything is deployed. Then paste your ntfy access token at a second hidden prompt (Enter = anonymous, which ntfy.sh may rate-limit); it is checked with ntfy. Both stay in memory only. Then runs: node scripts/deploy-worker.ts');
else {
  console.log('  ntfy: an account token avoids the anonymous per-IP limit that Cloudflare\'s shared addresses hit. Create a free account at ntfy.sh, then Account > Access tokens.');
  token = await acquireToken();
  const ntfyToken = await acquireNtfyToken();
  console.log('  Deploying...\n');
  const r = spawnSync(process.execPath, [join(repoRoot, 'scripts', 'deploy-worker.ts'), '--dir', dir, '--config', cfgPath], {
    stdio: 'inherit', cwd: repoRoot, env: { ...process.env, CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: accountId, NTFY_TOKEN: ntfyToken },
  });
  token = '';
  if (r.status !== 0) { console.log(`\nDeploy did not succeed. Fix the error above (docs/TROUBLESHOOTING.md), then delete the token (${apiTokensUrl}) and run this again.`); process.exit(r.status ?? 1); }
}
}
// 5
if (start <= 5) {
head(5);
console.log('  Confirm that the site is ready using the deploy output.');
console.log('  Open each decoy URL ONCE on your phone using MOBILE DATA, not your home wifi (a home resolver may still remember "no such host").');
console.log('  Each should show a plain sign-in page and buzz your phone within seconds, naming that decoy. Any other path stays a silent 404.');
for (const d of cfg.decoys) {
  const decoyUrl = `https://${d.host}${d.path}`;
  console.log(`\n  ${d.id} (${d.file})`);
  if (dry) console.log('  [dry-run] would copy the self-test link.'); else { copy(decoyUrl, 'Self-test URL', true); await enter(`Press Enter after ${d.id} buzzed (or to go on)`); }
}
console.log('\n  No buzz? Run: npm run decoys:setup -- --logs   and open the URL again (docs/TROUBLESHOOTING.md).');
}
// 6
if (start <= 6) {
head(6);
console.log(`  Delete the token named "${name}" (it expires on its own, but delete it anyway).`);
if (dry) console.log(`  Page: ${apiTokensUrl}`); else { open(apiTokensUrl); await enter('Press Enter when deleted'); }
}
console.log('\nDone. Never open the decoy files or their links yourself. See docs/WHAT-TO-DO-WHEN-IT-FIRES.md for what an alert means.');
