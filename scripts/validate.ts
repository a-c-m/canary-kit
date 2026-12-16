// Validate household/tokens.json before placing. Exit 1 on any error.
// Usage: node scripts/validate.ts [--dir HOUSEHOLD_DIR]
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { checkWorkerConfig, warnWorkerConfig } from './worker-config.ts';
import { DNS_CAVEAT, webPathWarning } from './names.ts';
import { args, householdDir, loadHousehold, loadRegistry, repoRoot, hostKey, type Token } from './lib.ts';

const opt = args({ dir: 'value' }, 'Usage: node scripts/validate.ts [--dir HOUSEHOLD_DIR]');
const dir = householdDir(opt.dir);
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
try { const w = JSON.parse(readFileSync(join(dir, 'worker.json'), 'utf8')); for (const d of w.decoys ?? []) workerIds.add(d.id); } catch { /* optional file */ }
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
    for (const p of personal) if (new RegExp(`(^|\\W)${escapeRe(p)}(\\W|$)`, 'i').test(values)) err(t.id, `memo contains a personal detail from household.yaml ("${p}")`);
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
    else if (!statSync(abs).isFile()) err(t.id, `artifact is not a file: ${t.artifact}`);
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
const workerFile = join(dir, 'worker.json');
if (existsSync(workerFile)) {
  try {
    const wc = JSON.parse(readFileSync(workerFile, 'utf8'));
    for (const p of checkWorkerConfig(wc, tokens)) err('worker.json', p);
    if ('old_redirect_rule' in wc) warn('worker.json', '"old_redirect_rule" is no longer used; delete that line');
    for (const p of warnWorkerConfig(wc)) warn('worker.json', p);
    if (wc.email_from && !household?.alerts?.email) warn('worker.json', 'email_from set but household.yaml has no alerts.email; email alerts will be off');
  } catch (e) { err('worker.json', `unreadable: ${(e as Error).message}`); }
}

// --- 3. Secrets must not leak outside tokens.json ---
// Only real-looking secrets (manage URLs) and the ntfy topic; scanned in the household folder and the repo.
const secrets = [
  ...tokens.flatMap(t => [t.manage_url, t.retired_manage_url]).filter((u): u is string => !!u && /^https?:\/\//.test(u)).map(v => ({ v, what: 'a manage_url' })),
  ...(household?.alerts?.ntfy_topic && household.alerts.ntfy_topic.length >= 12 ? [{ v: household.alerts.ntfy_topic, what: 'the ntfy topic' }] : []),
];
const registryFile = resolve(dir, 'tokens.json');
const skipDirs = new Set(['.git', 'node_modules']);
function* walk(d: string): Generator<string> {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    const p = join(d, e.name);
    if (e.isDirectory()) { if (!skipDirs.has(e.name)) yield* walk(p); }
    else if (e.isFile()) yield p;
  }
}
const shown = (f: string) => relative(dir, f).startsWith('..') ? relative(repoRoot, f) : `household/${relative(dir, f)}`;
if (secrets.length) {
  const roots = [...new Set([repoRoot, dir])];
  const seen = new Set<string>();
  for (const root of roots) for (const f of walk(root)) {
    if (seen.has(f)) continue; seen.add(f);
    const buf = readFileSync(f);
    for (const s of secrets) {
      if (s.what === 'a manage_url' && f === registryFile) continue;
      // The topic may live anywhere private in household/ (yaml, CHECKLIST.md) except the shareable handover.
      if (s.what === 'the ntfy topic' && !relative(dir, f).startsWith('..') && !/^HANDOVER/i.test(relative(dir, f))) continue;
      if (buf.includes(s.v)) err(shown(f), `contains ${s.what}; secrets belong only in tokens.json / household.yaml`);
    }
  }
}

// --- Report ---
for (const w of warnings) console.log(w);
for (const e of errors) console.log(e);
console.log('---');
console.log(`tokens=${tokens.length} errors=${errors.length} warnings=${warnings.length} dir=${dir}`);
process.exit(errors.length ? 1 : 0);
