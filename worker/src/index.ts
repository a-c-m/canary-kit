// Cloudflare Worker: serves believable decoy pages on your own domain and alerts when one is opened.
// No runtime dependencies. Config and secrets come from the environment (see worker/README in the tutorial).
import { alertMethods, dedupeKey, fallbackAgent, emailMime, loginPage, matchDecoy, notFoundBody, ntfyRequest, pageHeaders, parseConfig, type Hit } from './core.ts';

type CacheLike = { match(r: Request): Promise<Response | undefined>; put(r: Request, res: Response): Promise<void> };
type Env = {
  DECOYS: unknown;            // JSON: { decoys: [{host,path,id,device,file}], dedupe_seconds? }
  FALLBACK_URLS?: string;     // secret: JSON map of decoy ID to backup URL
  NTFY_URL?: string;          // secret: full ntfy topic URL
  NTFY_TOKEN?: string;        // secret (optional): ntfy access token, sent as a Bearer token; anonymous when unset
  ALERT_TO?: string;          // owner's Email Routing verified address (optional)
  ALERT_FROM?: string;        // sender on a domain with Email Routing (optional)
  EMAIL?: { send(m: unknown): Promise<void> };  // send_email binding (optional)
  DEDUPE?: { get(k: string): Promise<string | null>; put(k: string, v: string, o: { expirationTtl: number }): Promise<void> }; // KV (optional)
};
type Ctx = { waitUntil(p: Promise<unknown>): void };

const DEFAULT_DEDUPE = 600;
const notFound = () => new Response(notFoundBody, { status: 404, headers: pageHeaders });

export default {
  async fetch(req: Request, env: Env, ctx: Ctx): Promise<Response> {
    try {
      const url = new URL(req.url);
      // Only the exact decoy path alerts, and only for GET/HEAD/POST. Every other path or method is a bland 404.
      if (!alertMethods.includes(req.method)) return notFound();
      const decoy = matchDecoy(parseConfig(env.DECOYS).decoys, url);
      if (!decoy) return notFound();
      const hit: Hit = {
        time: new Date().toISOString(), host: url.hostname.toLowerCase(), path: decoy.path,
        ip: req.headers.get('CF-Connecting-IP') ?? 'unknown',
        country: req.headers.get('CF-IPCountry') ?? (req as { cf?: { country?: string } }).cf?.country ?? '??',
        userAgent: req.headers.get('User-Agent') ?? '', referrer: req.headers.get('Referer') ?? '', decoy,
      };
      ctx.waitUntil(alertOnce(env, hit).catch(() => console.error('alert failed')));
      return new Response(req.method === 'HEAD' ? null : loginPage, { status: 200, headers: pageHeaders });
    } catch {
      console.error('request failed');
      return notFound(); // never an error page
    }
  },
};

const alertTimeout = () => AbortSignal.timeout(5000);

export async function alertOnce(env: Env, hit: Hit, cache?: CacheLike): Promise<'sent' | 'duplicate' | 'failed'> {
  const ttl = parseConfig(env.DECOYS).dedupeSeconds ?? DEFAULT_DEDUPE;
  const key = dedupeKey(hit.ip, hit.host, hit.path);
  const store = makeDedupe(env, ttl, cache);
  if (await store.seen(key).catch(() => false)) return 'duplicate';
  const ok = await sendAlerts(env, hit);
  if (ok) await store.mark(key).catch(() => console.error('dedupe write failed'));
  return ok ? 'sent' : 'failed';
}

/** KV if bound, otherwise the Cache API (per data centre; no setup, free). */
function makeDedupe(env: Env, ttl: number, cache?: CacheLike) {
  if (env.DEDUPE) {
    return { seen: async (k: string) => (await env.DEDUPE!.get(k)) !== null, mark: (k: string) => env.DEDUPE!.put(k, '1', { expirationTtl: Math.max(60, ttl) }) };
  }
  const c = async () => cache ?? ((globalThis as unknown as { caches: { default: CacheLike } }).caches.default);
  const req = (k: string) => new Request(`https://dedupe.invalid/${encodeURIComponent(k)}`);
  return {
    seen: async (k: string) => !!(await (await c()).match(req(k))),
    mark: async (k: string) => (await c()).put(req(k), new Response('1', { headers: { 'Cache-Control': `max-age=${ttl}` } })),
  };
}

/** Why an ntfy publish failed, in words the owner can act on. Never includes the topic URL. */
export function explainNtfyFailure(status: number, hasToken = false): string {
  const hint = status === 429
    ? ' ntfy.sh limits publishers per IP address and Cloudflare Workers share egress IPs with many other users, so the daily quota can already be used up by strangers.' + (hasToken ? ' A token alone does not help unless the ntfy account has a paid tier (accounts without a tier are still counted per IP).' : ' Add an ntfy access token (NTFY_TOKEN), use email alerts, set a fallback_url, or self-host ntfy.')
    : status === 401 || status === 403 ? (hasToken ? ' The NTFY_TOKEN secret was rejected or has no access to this topic: create a new token and run the setup wizard again.' : ' The topic needs authentication: set the NTFY_TOKEN secret (run the setup wizard).') : '';
  return `ALERT FAILED (ntfy): HTTP ${status}.${hint}`;
}

/**
 * Try ntfy, then email regardless; if every channel failed, try the decoy's fallback_url (a second, independent
 * route such as a Canarytokens web token). True if at least one worked. Errors are logged loudly, never thrown.
 */
export async function sendAlerts(env: Env, hit: Hit, doFetch: typeof fetch = fetch): Promise<boolean> {
  const result: Record<string, string> = {};
  let ok = false, primary = false;
  if (env.NTFY_URL) {
    try {
      if (new URL(env.NTFY_URL).protocol !== 'https:') throw new Error('ntfy requires HTTPS');
      const r = ntfyRequest(env.NTFY_URL, hit, env.NTFY_TOKEN);
      const res = await doFetch(r.url, { ...r.init, signal: alertTimeout() });
      if (res.ok) { ok = primary = true; result.ntfy = env.NTFY_TOKEN?.trim() ? 'ok (authenticated)' : 'ok'; }
      else { result.ntfy = `HTTP ${res.status}`; console.error(explainNtfyFailure(res.status, !!env.NTFY_TOKEN?.trim())); }
    } catch { result.ntfy = 'error'; console.error('ALERT FAILED (ntfy): request error'); }
  } else { result.ntfy = 'not configured'; console.error('ALERT FAILED (ntfy): the NTFY_URL secret is not set on this Worker'); }
  if (env.EMAIL && env.ALERT_TO && env.ALERT_FROM) {
    try {
      const { EmailMessage } = await import('cloudflare:email');
      await env.EMAIL.send(new EmailMessage(env.ALERT_FROM, env.ALERT_TO, emailMime(env.ALERT_FROM, env.ALERT_TO, hit)));
      ok = primary = true; result.email = 'ok';
    } catch { result.email = 'error'; console.error('ALERT FAILED (email)'); }
  }
  let fallback = hit.decoy.fallback_url; // legacy Worker config
  if (env.FALLBACK_URLS !== undefined) {
    try { fallback = JSON.parse(env.FALLBACK_URLS)?.[hit.decoy.id]; }
    catch { fallback = undefined; console.error('ALERT FAILED (fallback): invalid secret config'); }
  }
  if (!ok && typeof fallback === 'string') {
    try {
      const res = await doFetch(fallback, {
        redirect: 'manual', signal: alertTimeout(),
        headers: { 'X-Forwarded-For': hit.ip, 'User-Agent': fallbackAgent(hit) },
      });
      // Canarytokens Web Bug returns 200. Its fast redirect token returns 302.
      if (res.status === 200 || res.status === 302) { ok = true; result.fallback = `ok (HTTP ${res.status})`; } else { result.fallback = `HTTP ${res.status}`; console.error(`ALERT FAILED (fallback): HTTP ${res.status}`); }
    } catch { result.fallback = 'error'; console.error('ALERT FAILED (fallback): request error'); }
  }
  // One summary line per hit, so Workers Logs / wrangler tail show exactly what happened.
  (ok ? console.log : console.error)(`alert ${hit.decoy.id} ${!ok ? 'NOT DELIVERED' : primary ? 'delivered' : 'delivered via fallback (ntfy and email did not work)'}: ${Object.entries(result).map(([k, v]) => `${k}=${v}`).join(' ')}`);
  return ok;
}
