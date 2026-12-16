import type { WorkerConfig } from './worker-config.ts';

export const wranglerPackage = 'wrangler@4.102.0';
export const deployPermissions = 'Account > Workers Scripts > Edit; Zone > Workers Routes > Edit, DNS > Read (only your zone)';

type Result<T> = { success?: boolean; result?: T; result_info?: { total_pages?: number; cursor?: string } };

export async function preflight(token: string, account: string, cfg: WorkerConfig, name: string, fetcher = fetch) {
  async function get<T>(label: string, path: string): Promise<Result<T>> {
    const response = await fetcher(`https://api.cloudflare.com/client/v4${path}`, {
      headers: { Authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(10000),
    }).catch(() => { throw new Error(`Could not reach Cloudflare to check ${label}.`); });
    const data = await response.json().catch(() => null) as Result<T> | null;
    if (!response.ok || !data?.success || !data.result) {
      throw new Error(`Cloudflare could not check ${label} (HTTP ${response.status}). Check account and zone scope and permissions: ${deployPermissions}.`);
    }
    return data;
  }

  async function list<T>(label: string, path: string): Promise<T[]> {
    const items: T[] = [];
    const cursors = new Set<string>();
    let cursor: string | undefined;
    for (let page = 1; ; page++) {
      const query = cursor ? `cursor=${encodeURIComponent(cursor)}` : `page=${page}`;
      const data = await get<T[]>(label, path + (path.includes('?') ? '&' : '?') + query);
      if (!Array.isArray(data.result)) throw new Error(`Unexpected Cloudflare response for ${label}.`);
      items.push(...data.result);
      cursor = data.result_info?.cursor;
      if (!cursor && page >= (data.result_info?.total_pages ?? 1)) return items;
      if (cursor && cursors.has(cursor)) throw new Error(`Cloudflare repeated a page for ${label}.`);
      if (cursor) cursors.add(cursor);
    }
  }

  const accountPath = `/accounts/${encodeURIComponent(account)}`;
  const zones = await list<{ id: string; name: string }>('zone access', `/zones?name=${encodeURIComponent(cfg.zone)}&account.id=${encodeURIComponent(account)}`);
  const zone = zones.find(z => z.name === cfg.zone);
  if (!zone) throw new Error('The configured zone is not readable in this account.');
  const zonePath = `/zones/${encodeURIComponent(zone.id)}`;
  await get('Workers Routes access', `${zonePath}/workers/routes`);
  // A scoped script listing distinguishes a free name from an API permission error.
  const scripts = await list<{ id: string }>('Workers Scripts access', `${accountPath}/workers/scripts`);
  const exists = scripts.some(script => script.id === name);
  const settings = exists ? await get<{ bindings?: { name: string; text?: string }[] }>(
    'Worker settings', `${accountPath}/workers/scripts/${encodeURIComponent(name)}/settings`,
  ) : undefined;
  const bindings = settings?.result?.bindings ?? [];
  const binding = (key: string) => bindings.find(b => b.name === key)?.text;
  const remoteId = binding('KIT_DEPLOYMENT');
  const owned = settings && (remoteId
    ? cfg.deployment_id === remoteId
    : sameDecoys(binding('DECOYS'), cfg));

  const conflicts: string[] = [];
  if (settings && !owned) conflicts.push(`Worker "${name}" already exists and its settings do not establish ownership by this household.`);
  for (const host of new Set(cfg.decoys.map(d => d.host.toLowerCase()))) {
    const domains = await list<{ hostname: string; service: string; zone_id: string; environment?: string }>(
      'Custom Domains', `${accountPath}/workers/domains?hostname=${encodeURIComponent(host)}`,
    );
    const atHost = domains.filter(d => d.hostname.toLowerCase() === host);
    const attached = owned && atHost.length === 1 && atHost[0].zone_id === zone.id &&
      atHost[0].service === name && (!atHost[0].environment || atHost[0].environment === 'production');
    if (atHost.length && !attached) conflicts.push(`Custom Domain "${host}" already exists and is not attached to a verified Worker for this household.`);

    const dns = await list<{ name: string; type: string; proxied?: boolean; meta?: { managed_by_workers?: boolean; read_only?: boolean } }>(
      'DNS records', `${zonePath}/dns_records?name.exact=${encodeURIComponent(host)}`,
    );
    if (dns.some(record => record.name.toLowerCase() === host &&
      !(attached && (record.type.toLowerCase() === 'worker' || record.meta?.managed_by_workers === true || (record.proxied === true && record.meta?.read_only === true))))) {
      conflicts.push(`DNS records already exist at "${host}" and could not be confirmed as managed by this Worker.`);
    }
  }
  return conflicts;
}

function sameDecoys(binding: string | undefined, cfg: WorkerConfig): boolean {
  if (!binding) return false;
  const identity = (decoys: WorkerConfig['decoys']) =>
    decoys.map(d => JSON.stringify([d.host.toLowerCase(), d.path, d.id])).sort();
  try {
    const remote = JSON.parse(binding);
    return JSON.stringify(identity(remote.decoys)) === JSON.stringify(identity(cfg.decoys));
  } catch { return false; }
}
