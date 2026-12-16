// Validate household/tokens.json before placing. Exit 1 on any error.
// Usage: node scripts/validate.ts [--dir HOUSEHOLD_DIR] [--config FILE]
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { artifactPath } from './placement-paths.ts';
import { ntfyOrigin } from './wizard-lib.ts';
import { checkWorkerConfig, warnWorkerConfig, withLegacyHosts, type WorkerConfig } from './worker-config.ts';
import { DNS_CAVEAT, webPathWarning } from './names.ts';
import { args, householdDir, loadHousehold, loadRegistry, repoRoot, hostKey, expandPath, osKinds, thisHost, type Token } from './lib.ts';

const opt = args({ dir: 'value', config: 'value' }, 'Usage: node scripts/validate.ts [--dir HOUSEHOLD_DIR] [--config FILE]');
const canonical = (path: string) => existsSync(path) ? realpathSync(path) : path;
const dir = canonical(householdDir(opt.dir));
const workerFile = typeof opt.config === 'string' ? canonical(resolve(opt.config)) : join(dir, 'worker.json');
const errors: string[] = [];
const warnings: string[] = [];
const err = (where: string, msg: string) => errors.push(`ERROR ${where}: ${msg}`);
const warn = (where: string, msg: string) => warnings.push(`WARN  ${where}: ${msg}`);

// --- 1. Schema (the subset of JSON Schema that tokens.schema.json uses) ---
type Schema = { type?: string; const?: unknown; enum?: unknown[]; required?: string[]; format?: string;
  properties?: Record<string, Schema>; items?: Schema; additionalProperties?: boolean };
function check(v: unknown, s: Schema, at: string) {
  if ('const' in s && v !== s.const) return err(at, `must be ${JSON.stringify(s.const)}`);
  if (s.enum && !s.enum.includes(v)) return err(at, `must be one of ${s.enum.map(e => JSON.stringify(e)).join(', ')} (got ${JSON.stringify(v)})`);
  if (s.type === 'string' && typeof v !== 'string') return err(at, 'must be a string');
  if (s.type === 'array' && !Array.isArray(v)) return err(at, 'must be an array');
  if (s.type === 'object' && (typeof v !== 'object' || v === null || Array.isArray(v))) return err(at, 'must be an object');
  if (s.format === 'date' && typeof v === 'string' && !/^\d{4}-\d{2}-\d{2}$/.test(v)) err(at, 'must be a date YYYY-MM-DD');
  if (Array.isArray(v) && s.items) v.forEach((x, i) => check(x, s.items!, `${at}[${i}]${x && typeof x === 'object' && 'id' in x ? ` (${String((x as { id: unknown }).id)})` : ''}`));
  if (s.type === 'object' && v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    for (const r of s.required ?? []) if (!(r in o)) err(at, `missing "${r}"`);
    for (const [k, x] of Object.entries(o)) {
      if (s.properties?.[k]) check(x, s.properties[k], `${at}.${k}`);
      else if (s.additionalProperties === false) err(at, `unknown field "${k}"`);
    }
  }
}

let reg;
try { reg = loadRegistry(dir); } catch (e) { console.error(`ERROR ${(e as Error).message}`); process.exit(1); }
const schema = JSON.parse(readFileSync(join(repoRoot, 'schema', 'tokens.schema.json'), 'utf8'));
check(reg, schema, 'tokens.json');
const tokens: Token[] = Array.isArray(reg.tokens) ? reg.tokens : [];

let household;
try { household = loadHousehold(dir); } catch (e) { err('household.yaml', (e as Error).message); }
if (household?.alerts?.ntfy_server) {
  try { ntfyOrigin(household.alerts.ntfy_server); }
  catch { err('household.yaml', 'ntfy_server must use HTTPS without credentials, a query or a fragment'); }
}
if (!household) warn('household.yaml', 'not found or unreadable; skipping device and personal-detail checks');

// --- 2. Cross-checks ---
const byId = new Map<string, Token>();
for (const t of tokens) {
  if (byId.has(t.id)) err(t.id, 'duplicate id'); else byId.set(t.id, t);
}

const personal = [household?.household, household?.alerts?.email, household?.alerts?.ntfy_topic,
  ...(household?.devices ?? []).map(d => d.owner)].filter((x): x is string => typeof x === 'string' && x.length >= 3);
const devices = new Map((household?.devices ?? []).map(d => [hostKey(String(d.name)), d]));
const escapeRe = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const workerIds = new Set<string>();   // tokens served by the Worker: no canarytokens manage page of their own
try { const w = JSON.parse(readFileSync(workerFile, 'utf8')); for (const d of w.decoys ?? []) workerIds.add(d.id); } catch { /* optional file */ }
let seenDnsCaveat = false;
const memoRe = /^HOST=(\S+) \| PATH=(.+) \| TYPE=(\S+) \| ID=(\S+)$/;

for (const t of tokens) {
  const live = t.status === 'minted' || t.status === 'placed';

  // memo
  if (t.memo) {
    const m = t.memo.match(memoRe);
    if (!m) err(t.id, 'memo must look like "HOST=<device> | PATH=<file> | TYPE=<type> | ID=<id>"');
    else {
      if (m[4] !== t.id) err(t.id, `memo ID=${m[4]} does not match id`);
      if (m[3] !== t.type) err(t.id, `memo TYPE=${m[3]} does not match type "${t.type}"`);
      if (hostKey(m[1]) !== hostKey(t.host)) err(t.id, `memo HOST=${m[1]} does not match host "${t.host}"`);
    }
    if (t.memo.includes('@')) err(t.id, 'memo contains "@" (looks like an email address)');
    const values = t.memo.replace(/\b(HOST|PATH|TYPE|ID)=/g, ' ');
    for (const p of personal) if (new RegExp(`(^|\\W)${escapeRe(p)}(\\W|$)`, 'i').test(values)) err(t.id, 'memo contains a personal detail from household.yaml');
  } else if (live) err(t.id, 'minted token has no memo');

  // alias: the Worker URL of a decoy (https://<host>/<random path>)
  if (t.alias !== undefined) {
    if (!/^https:\/\/[a-z0-9.-]+\/\S+$/i.test(t.alias)) err(t.id, 'alias must be the decoy\'s full https:// URL on your Worker host (or removed)');
    else {
      if (/canary|canarytokens|trap|honey/i.test(t.alias)) err(t.id, 'alias hints at a canary/trap/honey; pick a plausible, boring name');
      const w = webPathWarning(t.alias.replace(/^https:\/\/[^/]+/i, '') || '/'); if (w) warn(t.id, w);
    }
  }

  // artifact / embedded_in
  if (t.embedded_in) {
    const parent = byId.get(t.embedded_in) ?? tokens.find(x => x.id === t.embedded_in);
    if (t.artifact) err(t.id, 'has both artifact and embedded_in; use one');
    if (!parent) err(t.id, `embedded_in "${t.embedded_in}" is not a token id`);
    else {
      if (parent.embedded_in) err(t.id, `embedded_in "${parent.id}" is itself embedded`);
      if (hostKey(parent.host) !== hostKey(t.host) || parent.path !== t.path) err(t.id, `embedded_in "${parent.id}" has a different host or path`);
    }
  } else if (t.artifact) {
    const abs = resolve(dir, t.artifact);
    const rel = relative(dir, abs);
    if (isAbsolute(t.artifact) || rel.startsWith('..')) err(t.id, 'artifact must be a path inside the household folder');
    else if (!existsSync(abs)) { if (live) err(t.id, `artifact missing: ${t.artifact}`); }
    else {
      try { artifactPath(dir, t.artifact); }
      catch { err(t.id, 'artifact must resolve to a regular file inside artifacts'); }
    }
  } else if (live) err(t.id, 'minted token has no artifact (or embedded_in)');

  if (live && !t.manage_url && !workerIds.has(t.id)) warn(t.id, 'no manage_url recorded; you will not be able to disable this token later');

  // os-specific fields
  if (live && (t.type === 'dns' || t.type === 'env-dns') && !seenDnsCaveat) { seenDnsCaveat = true; warn(t.id, DNS_CAVEAT); }
  if (t.post && t.os !== 'windows') err(t.id, `post "${t.post}" is only for windows tokens`);
  if (t.cloud && t.os === 'windows') warn(t.id, 'cloud decoys are normally placed from a Mac (see placements.md)');

  // household devices
  if (household?.devices) {
    const d = devices.get(hostKey(t.host));
    if (!d) err(t.id, `host "${t.host}" is not a device in household.yaml`);
    else if (d.os !== t.os) err(t.id, `os "${t.os}" differs from household.yaml device os "${d.os}"`);
  }
}

// --- 2b. Worker decoys (optional): household/worker.json ---
let workerConfig: WorkerConfig | undefined;
if (existsSync(workerFile)) {
  try {
    const wc = withLegacyHosts(JSON.parse(readFileSync(workerFile, 'utf8')));
    if (Array.isArray(wc?.decoys)) workerConfig = wc;
    for (const p of checkWorkerConfig(wc, tokens)) err('worker.json', p);
    if ('old_redirect_rule' in wc) warn('worker.json', '"old_redirect_rule" is no longer used; delete that line');
    for (const p of warnWorkerConfig(wc)) warn('worker.json', p);
    if (wc.email_from && !household?.alerts?.email) warn('worker.json', 'email_from set but household.yaml has no alerts.email; email alerts will be off');
  } catch (e) { err('worker.json', `unreadable: ${(e as Error).message}`); }
}

// --- 3. Known secrets and recognisable access tokens ---
const registryFile = resolve(dir, 'tokens.json');
const secrets: { value: string; label: string; allowed: Set<string> }[] = [];
function track(value: string | undefined, label: string, allowed: string[] = []) {
  if (value) secrets.push({ value, label, allowed: new Set(allowed) });
}

const placements = new Map<string, string[]>();
for (const token of tokens) {
  const paths: string[] = [];
  if (token.artifact) {
    try { paths.push(artifactPath(dir, token.artifact)); }
    catch { /* The config check handles missing and invalid artifacts. */ }
  }
  if (typeof token.path === 'string' && typeof token.host === 'string' &&
      hostKey(token.host) === hostKey(thisHost()) && osKinds().includes(token.os)) {
    const placed = resolve(expandPath(token.path));
    paths.push(token.post === 'folder-token' ? join(placed, 'desktop.ini') : placed);
  }
  placements.set(token.id, paths);
  for (const url of [token.manage_url, token.retired_manage_url]) {
    if (typeof url === 'string' && /^https?:\/\//.test(url)) track(url, 'a management URL', [registryFile]);
  }
}
const decoyLocations = new Map<string, Set<string>>();
function trackDecoy(id: string, url: string | undefined) {
  if (!url) return;
  const paths = decoyLocations.get(url) ?? new Set<string>();
  paths.add(registryFile);
  for (const path of placements.get(id) ?? []) paths.add(path);
  decoyLocations.set(url, paths);
}
for (const token of tokens) trackDecoy(token.id, typeof token.alias === 'string' ? token.alias : undefined);
for (const decoy of workerConfig?.decoys ?? []) {
  if (typeof decoy?.host === 'string' && typeof decoy.path === 'string') trackDecoy(decoy.id, `https://${decoy.host.toLowerCase()}${decoy.path}`);
  if (typeof decoy?.fallback_url === 'string') track(decoy.fallback_url, 'a fallback URL', [workerFile]);
}
for (const [url, allowed] of decoyLocations) track(url, 'a decoy URL', [...allowed]);
const topic = household?.alerts?.ntfy_topic;
if (typeof topic === 'string' && topic.length >= 12) track(topic, 'the ntfy topic', [join(dir, 'household.yaml')]);
for (const name of ['CLOUDFLARE_API_TOKEN', 'NTFY_TOKEN']) {
  const value = process.env[name]?.trim();
  if (value && value.length >= 20) track(value, 'an access token');
}
// Cloudflare values are unprefixed; look for the token next to its conventional label.
const tokenPatterns = [
  /\btk_[a-z0-9]{20,64}\b/i,
  /\bCLOUDFLARE_API_TOKEN['"\x60]?\s*[:=]\s*['"\x60]?[-_a-z0-9]{30,120}(?![-_a-z0-9])/i,
];
const skipDirs = new Set(['.git', 'node_modules']);
function* walk(d: string): Generator<string> {
  for (const entry of readdirSync(d, { withFileTypes: true })) {
    const path = join(d, entry.name);
    if (entry.isDirectory()) {
      if (!skipDirs.has(entry.name) && (path !== join(repoRoot, 'household') || path === dir)) yield* walk(path);
    }
    else if (entry.isFile()) yield path;
  }
}
const seen = new Set<string>();
const files: Iterable<string>[] = [...new Set([repoRoot, dir])].map(walk);
if (typeof opt.config === 'string' && existsSync(workerFile)) files.push([workerFile]);
for (const paths of files) for (const file of paths) {
  if (seen.has(file)) continue;
  seen.add(file);
  const buf = readFileSync(file);
  const display = relative(dir, file).startsWith('..') ? relative(repoRoot, file) : `household/${relative(dir, file)}`;
  const matches = new Set<string>();
  for (const secret of secrets) {
    if (secret.allowed.has(file)) continue;
    // Established private setup notes may contain the topic, except handovers.
    if (secret.label === 'the ntfy topic' && !relative(dir, file).startsWith('..') &&
        !/^HANDOVER/i.test(relative(dir, file))) continue;
    if (buf.includes(secret.value)) matches.add(secret.label);
  }
  if (tokenPatterns.some(pattern => pattern.test(buf.toString('utf8')))) matches.add('an access token');
  for (const what of matches) err(display, `contains ${what} outside its expected location`);
}

// --- Report ---
for (const w of warnings) console.log(w);
for (const e of errors) console.log(e);
console.log('---');
console.log(`tokens=${tokens.length} errors=${errors.length} warnings=${warnings.length} dir=${dir}`);
process.exit(errors.length ? 1 : 0);
