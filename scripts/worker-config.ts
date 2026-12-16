// Shared checks for household/worker.json (used by validate.ts and deploy-worker.ts).
import type { Token } from './lib.ts';
import { pathHasRandomSegment, webPathWarning } from './names.ts';

export type WorkerDecoy = { host: string; path: string; id: string; device: string; file: string; fallback_url?: string };
export type WorkerConfig = { zone: string; account_id?: string; deployment_id?: string; worker_name?: string; email_from?: string; dedupe_seconds?: number; kv_namespace_id?: string; decoys: WorkerDecoy[] };

const hostRe = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const bad = /canary|trap|honey|token|alert/i;

/** Older configurations without a stored hostname used the original default. */
export function withLegacyHosts(cfg: WorkerConfig): WorkerConfig {
  if (typeof cfg?.zone !== 'string' || !Array.isArray(cfg.decoys)) return cfg;
  return {
    ...cfg,
    decoys: cfg.decoys.map(decoy => decoy && decoy.host === undefined ? { ...decoy, host: `vault.${cfg.zone}` } : decoy),
  };
}

/** Returns a list of problems (empty = fine). Pure, so it is easy to test. */
export function checkWorkerConfig(cfg: WorkerConfig, tokens: Token[]): string[] {
  const out: string[] = [];
  if (!cfg || typeof cfg !== 'object') return ['must be a JSON object'];
  if (typeof cfg.zone !== 'string' || !hostRe.test(cfg.zone)) out.push('"zone" must be your domain, e.g. example.com');
  if (cfg.deployment_id !== undefined && !/^[a-f0-9]{32}$/.test(cfg.deployment_id)) out.push("invalid deployment_id");
  if (cfg.email_from !== undefined && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(cfg.email_from)) out.push('"email_from" must be an email address');
  if (cfg.worker_name !== undefined && (!/^[a-z0-9-]+$/.test(cfg.worker_name) || bad.test(cfg.worker_name))) out.push('"worker_name" must be lowercase letters/digits/hyphens and boring');
  if (!Array.isArray(cfg.decoys) || cfg.decoys.length === 0) return [...out, '"decoys" must be a non-empty list'];
  const seen = new Set<string>();
  const ids = new Set<string>();
  cfg.decoys.forEach((d, i) => {
    const at = `decoys[${i}]`;
    for (const k of ['host', 'path', 'id', 'device', 'file'] as const) if (typeof d?.[k] !== 'string' || !d[k]) out.push(`${at}: missing "${k}"`);
    if (out.some(o => o.startsWith(at))) return;
    if (ids.has(d.id)) out.push(`${at}: duplicate decoy ID`);
    ids.add(d.id);
    const host = d.host.toLowerCase();
    if (!hostRe.test(host)) out.push(`${at}: host must be a hostname`);
    else if (typeof cfg.zone === 'string' && host !== cfg.zone && !host.endsWith(`.${cfg.zone}`)) out.push(`${at}: host is not inside zone ${cfg.zone}`);
    else if (host === cfg.zone || host.split('.').length <= cfg.zone.split('.').length) out.push(`${at}: use a spare subdomain, never the bare domain (it would catch your real site)`);
    if (!/^\/[A-Za-z0-9._~\/-]*$/.test(d.path) || d.path === '/') out.push(`${at}: path must start with / and name a specific page (not just "/")`);
    else if (d.path.startsWith('//') || new URL(d.path, 'https://example.com').pathname !== d.path) out.push(`${at}: path must already be canonical`);
    else if (!pathHasRandomSegment(d.path)) out.push(`${at}: path needs a random segment of 12+ letters/digits; a guessable path would alert on scanners`);
    if (d.fallback_url !== undefined && !/^https:\/\/[^\s]+$/.test(d.fallback_url)) out.push(`${at}: fallback_url must be an https:// URL`);
    if (bad.test(d.host + d.path)) out.push(`${at}: host/path hints at a canary/trap; pick a boring name`);
    const key = `${host}${d.path}`;
    if (seen.has(key)) out.push(`${at}: duplicate host+path`); seen.add(key);
    const t = tokens.find(x => x.id === d.id);
    if (!t) out.push(`${at}: id "${d.id}" is not in tokens.json`);
    else {
      if (t.type !== 'web') out.push(`${at}: token ${d.id} is type "${t.type}", expected "web"`);
      if (t.status === 'retired') out.push(`${at}: token ${d.id} is retired`);
      if (t.host.split('.')[0].toLowerCase() !== d.device.split('.')[0].toLowerCase()) out.push(`${at}: device "${d.device}" differs from token host "${t.host}"`);
      if (t.path !== d.file) out.push(`${at}: file "${d.file}" differs from token path "${t.path}"`);
      if (t.alias && t.alias.replace(/^https:\/\/[^/]+/i, value => value.toLowerCase()) !== `https://${key}`) out.push(`${at}: token alias differs from its configured URL`);
    }
  });
  return out;
}

/** Advice, not errors: decoy paths a scanner could guess. */
export function warnWorkerConfig(cfg: WorkerConfig): string[] {
  const out: string[] = [];
  (cfg?.decoys ?? []).forEach((d, i) => { const w = typeof d?.path === 'string' ? webPathWarning(d.path) : undefined; if (w) out.push(`decoys[${i}]: ${w}`); });
  return out;
}
