// Pure logic for the decoy Worker. No imports, no Cloudflare APIs, so it runs under plain node for tests.

export type Decoy = { host: string; path: string; id: string; device: string; file: string; fallback_url?: string };
export type Config = { decoys: Decoy[]; dedupeSeconds?: number };

export type Hit = {
  time: string; host: string; path: string; ip: string; country: string; userAgent: string; referrer: string;
  decoy: Decoy;
};

/** Parse the DECOYS var (a JSON string or already an object). Bad entries are dropped, never thrown on. */
export function parseConfig(raw: unknown): Config {
  let v: unknown = raw;
  if (typeof raw === 'string') { try { v = JSON.parse(raw); } catch { return { decoys: [] }; } }
  const list = Array.isArray(v) ? v : (v as { decoys?: unknown } | null)?.decoys;
  const decoys = (Array.isArray(list) ? list : []).filter((d): d is Decoy =>
    !!d && ['host', 'path', 'id', 'device', 'file'].every(k => typeof (d as Record<string, unknown>)[k] === 'string' && (d as Record<string, string>)[k] !== ''))
    .map(d => ({ ...d, host: d.host.toLowerCase() }));
  const s = (v as { dedupe_seconds?: unknown } | null)?.dedupe_seconds;
  return { decoys, dedupeSeconds: typeof s === 'number' && s >= 0 ? s : undefined };
}

/** Exact match on host (case-insensitive, port ignored) and path (case-sensitive; one trailing slash tolerated; query ignored). */
export function matchDecoy(decoys: Decoy[], url: URL): Decoy | undefined {
  const host = url.hostname.toLowerCase();
  const path = url.pathname.length > 1 ? url.pathname.replace(/\/$/, '') : url.pathname;
  return decoys.find(d => d.host === host && d.path.replace(/\/$/, '') === path);
}

/** The visitor's browser string with the decoy id appended, so a shared fallback alert still names the decoy. */
export const fallbackAgent = (h: Hit) => `${oneLine(h.userAgent) || 'Mozilla/5.0'} [${h.decoy.id}]`;

export const dedupeKey = (ip: string, host: string, path: string) => `${ip}|${host.toLowerCase()}|${path}`;

/** Header values must stay plain ASCII on one line. */
const oneLine = (s: string, max = 200) => s.replace(/[^\x20-\x7e]/g, '?').slice(0, max);

export function describeHit(h: Hit): string {
  return [
    `Decoy ${h.decoy.id} opened on ${h.decoy.device}`,
    `File: ${h.decoy.file}`,
    `Time: ${h.time}`,
    `URL: https://${h.host}${h.path}`,
    `IP: ${h.ip} (${h.country})`,
    `Browser: ${oneLine(h.userAgent) || '-'}`,
    `Referrer: ${oneLine(h.referrer) || '-'}`,
  ].join('\n');
}

/** Only these methods on an exact decoy path count as opening the decoy. OPTIONS and the rest get the bland 404, no alert. */
export const alertMethods = ['GET', 'HEAD', 'POST'];

/** ntfy publish request. With a token it sends `Authorization: Bearer <token>`; without one it stays anonymous. */
export function ntfyRequest(topicUrl: string, h: Hit, token?: string): { url: string; init: RequestInit } {
  const t = token?.trim();
  return {
    url: topicUrl,
    init: {
      method: 'POST',
      headers: { Title: oneLine(`Decoy opened: ${h.decoy.id}`), Priority: 'urgent', Tags: 'warning', ...(t ? { Authorization: `Bearer ${t}` } : {}) },
      body: describeHit(h),
    },
  };
}

/** Plain RFC 5322 message for the send_email binding. */
export function emailMime(from: string, to: string, h: Hit): string {
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  const domain = from.split('@')[1] ?? 'localhost';
  return [
    `From: ${from}`, `To: ${to}`, `Subject: Decoy opened: ${h.decoy.id} on ${h.decoy.device}`,
    `Message-ID: <${id}@${domain}>`, `Date: ${new Date(h.time).toUTCString()}`,
    'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', '', describeHit(h), '',
  ].join('\r\n');
}

/** Believable plain sign-in page. Nothing in it names this kit, a canary or a trap. */
export const loginPage = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sign in</title>
<style>
body{margin:0;font:15px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;background:#f1f3f5;color:#222}
main{max-width:340px;margin:12vh auto;background:#fff;border:1px solid #d9dde1;border-radius:6px;padding:28px}
h1{font-size:20px;margin:0 0 18px}label{display:block;font-size:13px;margin:12px 0 4px}
input{box-sizing:border-box;width:100%;padding:9px;border:1px solid #bbb;border-radius:4px;font-size:15px}
button{margin-top:18px;width:100%;padding:10px;border:0;border-radius:4px;background:#2b6cb0;color:#fff;font-size:15px}
p{font-size:12px;color:#777;margin:16px 0 0}
</style></head><body><main>
<h1>Sign in</h1>
<form method="post" autocomplete="off">
<label for="u">Username</label><input id="u" name="username" type="text" autofocus>
<label for="p">Password</label><input id="p" name="password" type="password">
<button type="submit">Sign in</button>
</form>
<p>Need help signing in? Contact your administrator.</p>
</main></body></html>
`;

export const notFoundBody = '<!doctype html><html><head><title>404 Not Found</title></head><body><h1>Not Found</h1><p>The requested URL was not found on this server.</p></body></html>\n';

export const pageHeaders = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' };
