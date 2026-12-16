import { randomBytes, randomInt } from 'node:crypto';
// Pure helpers for the decoys:setup wizard (URL building, labels). No I/O, so they are unit-tested.

const DASH = 'https://dash.cloudflare.com';

export const workersHomeUrl = `${DASH}/?to=/:account/workers-and-pages`;
export const apiTokensUrl = `${DASH}/profile/api-tokens`;

/**
 * Pre-filled "create token" URL (user token format from Cloudflare's "token template URL" docs):
 *   /profile/api-tokens?permissionGroupKeys=<url-encoded JSON>&accountId=<id|*>&zoneId=all&name=<name>
 * permissionGroupKeys is a JSON array of {key,type}; "workers_scripts"/"edit" = Account > Workers Scripts > Edit.
 * No zone permission is requested, so zoneId=all grants nothing. Account is limited to accountId.
 */
export function tokenUrl(accountId: string | undefined, name: string): string {
  const perms = encodeURIComponent(JSON.stringify([{ key: 'workers_scripts', type: 'edit' }]));
  return `${DASH}/profile/api-tokens?permissionGroupKeys=${perms}&accountId=${encodeURIComponent(accountId || '*')}&zoneId=all&name=${encodeURIComponent(name)}`;
}

export const tokenName = (date: string) => `decoys deploy ${date}`;

export const tomorrow = (now = new Date()) => new Date(now.getTime() + 864e5).toISOString().slice(0, 10);

export const isAccountId = (s: string) => /^[0-9a-f]{32}$/i.test(s);

/**
 * Clean a pasted API token: drop terminal escape sequences (bracketed paste ESC[200~ ... ESC[201~, also when the ESC
 * byte was already lost and only "[200~" remains), control characters, all whitespace (incl. non-breaking and
 * zero-width), wrapping quotes and a leading "Bearer ". Never logs the token.
 */
export function sanitizeToken(raw: string): string {
  const csi = new RegExp('\\u001b\\[[0-9;?]*[ -/]*[@-~]', 'g');                 // ANSI CSI, e.g. ESC[200~ and ESC[201~
  const marks = new RegExp('\\[20[01]~', 'g');                                    // same markers with the ESC already lost
  const junk = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u00a0\\u200b-\\u200f\\u2028\\u2029\\ufeff\\s]', 'g');
  let t = raw.replace(csi, '').replace(marks, '').replace(junk, '');
  t = t.replace(/^bearer/i, '').replace(/^["'`]+|["'`]+$/g, '');
  return t;
}

/** A Cloudflare API token is URL-safe base64-ish characters only. Returns null if fine, else a reason (no token text). */
export function tokenProblem(t: string): string | null {
  if (t.length < 30) return `only ${t.length} characters after cleaning (a Cloudflare token is about 40)`;
  if (t.length > 120) return `${t.length} characters after cleaning, far longer than a token; more than one thing was pasted?`;
  const bad = [...t].filter(c => !/[A-Za-z0-9_-]/.test(c));
  if (bad.length) return `${bad.length} character(s) that cannot be in a token (e.g. U+${bad[0].codePointAt(0)!.toString(16).padStart(4, '0')})`;
  return null;
}

export type Verify = { ok: boolean; message: string };
/** Turn the JSON from GET /user/tokens/verify (or /accounts/<id>/tokens/verify) into a one-line verdict. */
export function describeVerify(httpStatus: number, body: unknown, now = new Date()): Verify {
  const b = (body ?? {}) as { success?: boolean; result?: { status?: string; expires_on?: string; not_before?: string }; errors?: { code?: number; message?: string }[] };
  if (httpStatus === 200 && b.success && b.result) {
    const r = b.result;
    if (r.status !== 'active') return { ok: false, message: `token status is "${r.status}", not active` };
    if (r.not_before && new Date(r.not_before) > now) return { ok: false, message: `token is not valid until ${r.not_before}` };
    if (r.expires_on && new Date(r.expires_on) <= now) return { ok: false, message: `token expired ${r.expires_on}` };
    return { ok: true, message: `token OK (active, ${r.expires_on ? `expires ${r.expires_on}` : 'no expiry set: consider setting one'})` };
  }
  const e = b.errors?.[0];
  const why = e ? `Cloudflare says: ${e.message} [code ${e.code}]` : `HTTP ${httpStatus}`;
  const hint = [1000, 6003, 9109].includes(e?.code ?? 0) || httpStatus === 401 ? ' The token string is not valid: it was copied wrongly, already deleted, or expired. Create a fresh one.' : '';
  return { ok: false, message: `${why}.${hint}` };
}

/**
 * Wizard step names for --from. Values are the 1-based step to start at.
 *   place     decoy files on this device       redeploy  new short-lived token, then deploy (after a config change)
 *   token     you already have a token         selftest  open each decoy URL      cleanup  delete-the-token reminder
 */
export const fromSteps: Record<string, number> = { place: 2, redeploy: 3, token: 4, selftest: 5, cleanup: 6 };

/** ntfy access tokens look like "tk_" + 29 lowercase letters/digits. Same cleaning as the Cloudflare token (paste markers, whitespace, "Bearer "). */
export const sanitizeNtfyToken = sanitizeToken;
export function ntfyTokenProblem(t: string): string | null {
  if (!t.startsWith('tk_')) return 'an ntfy access token starts with "tk_" (create it under Account > Access tokens in the ntfy web app; a password or topic is not a token)';
  if (!/^tk_[A-Za-z0-9]{20,64}$/.test(t)) return `${t.length} characters that do not look like an ntfy token (expected tk_ plus about 29 letters/digits)`;
  return null;
}

/** Turn ntfy's GET /v1/account reply (sent with the token) into a verdict. Best effort: only a clear 401/403 is "not ok". Never includes token text. */
export function describeNtfyAccount(httpStatus: number, body: unknown): Verify {
  if (httpStatus === 401 || httpStatus === 403) return { ok: false, message: 'ntfy rejected the token (HTTP ' + httpStatus + '). It was copied wrongly or deleted; create a fresh one.' };
  const b = (body ?? {}) as { tier?: { code?: string; name?: string } | null };
  if (httpStatus === 200 && typeof body === 'object' && body !== null) {
    const tier = b.tier?.name || b.tier?.code;
    return tier
      ? { ok: true, message: `ntfy token OK (account tier: ${tier}; limits are counted per account, not per shared IP)` }
      : { ok: true, message: 'ntfy token OK, but this account has no paid tier: ntfy.sh still counts the Worker\'s alerts per IP address, so the token may not stop HTTP 429. Email alerts or a paid tier are the reliable fixes.' };
  }
  return { ok: true, message: `could not check the token with ntfy (HTTP ${httpStatus || 'no answer'}); continuing, the Worker log will show if it is rejected` };
}

// ---- First-run template (household/ does not exist yet) ----
import { randomSegment, randomTopic } from './names.ts';

export const PLACEHOLDER_ZONE = 'example.com';

const subdomainLabels = [
  'portal', 'sso', 'files', 'intranet', 'nas', 'backup', 'remote', 'myaccount',
  'docs', 'vpn', 'status', 'workspace', 'support', 'gateway', 'storage', 'access',
  'dashboard', 'connect',
];

export const suggestSubdomain = (pick = randomInt): string => subdomainLabels[pick(subdomainLabels.length)];

export function isDnsLabel(label: string): boolean {
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label);
}

const decoyKinds = [
  { prefix: 'nas', tail: 'login', file: '~/Documents/Finance/bank-and-tax-logins.txt', text: (u: string) => `Bank and tax logins (old, do not delete)\nNAS admin: ${u}\nuser: admin  password: Summer2019!\n` },
  { prefix: 'replica', tail: 'admin', file: '~/Downloads/prod-db-dump-2023/.env', text: (u: string) => `REPLICA_ADMIN_URL=${u}\nAPI_USER=admin\nAPI_PASSWORD=Summer2019!\n` },
  { prefix: 'backup', tail: 'console', file: '~/Documents/crypto/wallet-seed-backup.txt', text: (u: string) => `Wallet seed backup (old), recovery console: ${u}\nlogin: admin / Summer2019!\n` },
];

/** Everything the wizard writes on a first run: pure, so it is unit-tested. Paths and the topic are random each time. */
export function buildTemplate(o: { zone: string; subdomain?: string; device: string; os: 'mac' | 'linux'; email: string; ntfyServer?: string; fallbackUrl?: string }) {
  const label = o.subdomain ?? suggestSubdomain();
  if (!isDnsLabel(label)) throw new Error('Invalid subdomain label.');
  const host = `${label.toLowerCase()}.${o.zone}`;
  const decoys = decoyKinds.map((k, i) => {
    const id = `decoy-00${i + 1}`, path = `/${k.prefix}/${randomSegment()}/${k.tail}`;
    return { id, host, path, device: o.device, file: k.file, ...(o.fallbackUrl ? { fallback_url: o.fallbackUrl } : {}), text: k.text(`https://${host}${path}`) };
  });
  const household = `# Written by the setup wizard. Private (git-ignored). Edit the email; keep the topic secret.
household: "My household"
alerts:
  email: "${o.email}"                      # backup channel (canarytokens)
  ntfy_server: "${o.ntfyServer ?? 'https://ntfy.sh'}"
  ntfy_topic: "${randomTopic()}"   # generated; subscribe to this in the ntfy app; never share it
devices:
  - { name: "${o.device}", os: ${o.os}, owner: "me" }
profile: basic
consent: true                           # you own or administer these devices
`;
  const deployment_id = randomBytes(16).toString('hex');
  const worker = { zone: o.zone, worker_name: `edge-gateway-${deployment_id.slice(0, 12)}`, deployment_id, dedupe_seconds: 600, decoys: decoys.map(({ text: _t, ...d }) => d) };
  const tokens = { version: 1, tokens: decoys.map(d => ({
    id: d.id, host: o.device, os: o.os, type: 'web', path: d.file, artifact: `artifacts/${d.id}.txt`,
    alias: `https://${d.host}${d.path}`, memo: `HOST=${o.device} | PATH=${d.file} | TYPE=web | ID=${d.id}`, status: 'minted',
  })) };
  return { household, worker, tokens, artifacts: decoys.map(d => ({ name: `${d.id}.txt`, text: d.text })) };
}

/** A publish endpoint must use HTTPS and must not contain credentials, a query or a fragment. */
export function ntfyOrigin(server: string): string {
  const url = new URL(server);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('The ntfy server must be an HTTPS URL without credentials, a query or a fragment.');
  }
  return url.href.replace(/\/+$/, '');
}
