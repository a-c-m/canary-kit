// Shared helpers for validate.ts, handover.ts and audit.ts. No dependencies; Node >= 22.18 runs .ts directly.
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir, hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export type Token = {
  id: string; host: string; os: 'mac' | 'windows' | 'pi' | 'linux'; type: string; path: string;
  artifact?: string; alias?: string; embedded_in?: string; post?: '' | 'folder-token' | 'reg-import'; cloud?: '' | 'dropbox' | 'icloud';
  memo?: string; manage_url?: string; retired_manage_url?: string; status: 'planned' | 'minted' | 'placed' | 'retired';
  placed_on?: string; rotate_by?: string; selftest?: string;
};
export type Registry = { version: 1; tokens: Token[] };
export type Household = {
  household?: string;
  alerts?: { email?: string; ntfy_server?: string; ntfy_topic?: string };
  devices?: { name: string; os: string; owner?: string; sensor?: boolean }[];
  cloud?: { service: string; placed_from: string; path: string }[];
  profile?: string; consent?: boolean;
};

/** Parse --flag value / --flag arguments. Unknown flags are an error. */
export function args(known: Record<string, 'value' | 'bool'>, usage: string): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') { console.log(usage); process.exit(0); }
    const name = a.replace(/^--/, '');
    if (!a.startsWith('--') || !(name in known)) { console.error(`unknown option: ${a}\n${usage}`); process.exit(2); }
    if (known[name] === 'bool') out[name] = true;
    else { const v = argv[++i]; if (v === undefined) { console.error(`${a} needs a value`); process.exit(2); } out[name] = v; }
  }
  return out;
}

export function householdDir(opt: string | boolean | undefined): string {
  return typeof opt === 'string' ? resolve(opt) : join(repoRoot, 'household');
}

export function loadRegistry(dir: string): Registry {
  const p = join(dir, 'tokens.json');
  if (!existsSync(p)) throw new Error(`registry not found: ${p}`);
  return JSON.parse(readFileSync(p, 'utf8'));
}

export function loadHousehold(dir: string): Household | undefined {
  const p = join(dir, 'household.yaml');
  return existsSync(p) ? (parseYaml(readFileSync(p, 'utf8')) as Household) : undefined;
}

/** Same host rule as the placement scripts: short name (before the first dot), case-insensitive. */
export const hostKey = (h: string) => h.split('.')[0].toLowerCase();
export const thisHost = () => hostname();

/** Registry os values that this platform's placement script handles. */
export function osKinds(platform = process.platform): string[] {
  return platform === 'darwin' ? ['mac'] : platform === 'win32' ? ['windows'] : platform === 'linux' ? ['pi', 'linux'] : [];
}

/** Expand ~ and %VAR% the way the placement scripts do. */
export function expandPath(p: string): string {
  let out = p.replace(/^~(?=[\\/]|$)/, homedir());
  out = out.replace(/%([^%]+)%/g, (m, name) => process.env[name] ?? (name.toUpperCase() === 'USERPROFILE' ? homedir() : m));
  return out;
}

export const sha256 = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
export const today = () => new Date().toISOString().slice(0, 10);

/**
 * Minimal YAML subset, enough for household.yaml as the skill writes it (see examples/household.example.yaml):
 * top-level `key: scalar`, `key:` + indented `k: v` map, `key:` + `- { k: v, ... }` or `- k: v` block items.
 * Scalars: quoted or bare strings, true/false, integers. `#` comments. Anything else is an error.
 */
export function parseYaml(text: string): Record<string, unknown> {
  const lines = text.split(/\r?\n/).map((raw, i) => ({ n: i + 1, raw: stripComment(raw) }))
    .filter(l => l.raw.trim() !== '').map(l => ({ ...l, indent: l.raw.length - l.raw.trimStart().length, text: l.raw.trim() }));
  const root: Record<string, unknown> = {};
  let i = 0;
  const fail = (l: { n: number; raw: string }, why: string): never => { throw new Error(`household.yaml line ${l.n}: ${why}: ${l.raw.trim()}`); };
  while (i < lines.length) {
    const l = lines[i];
    if (l.indent !== 0) fail(l, 'unexpected indent');
    const m = l.text.match(/^([\w-]+):\s*(.*)$/) ?? fail(l, 'expected key: value');
    i++;
    if (m[2] !== '') { root[m[1]] = scalar(m[2]); continue; }
    const kids: typeof lines = [];
    while (i < lines.length && lines[i].indent > 0) kids.push(lines[i++]);
    if (kids.length === 0) { root[m[1]] = null; continue; }
    if (kids[0].text.startsWith('- ')) {
      const list: unknown[] = [];
      for (let k = 0; k < kids.length; k++) {
        const item = kids[k].text.slice(2).trim();
        if (!kids[k].text.startsWith('- ')) fail(kids[k], 'expected list item');
        if (item.startsWith('{')) { list.push(flowMap(item, kids[k], fail)); continue; }
        const obj: Record<string, unknown> = {};
        const first = item.match(/^([\w-]+):\s*(.+)$/) ?? fail(kids[k], 'expected - key: value or - { ... }');
        obj[first[1]] = scalar(first[2]);
        while (k + 1 < kids.length && !kids[k + 1].text.startsWith('- ') && kids[k + 1].indent > kids[k].indent) {
          const c = kids[++k].text.match(/^([\w-]+):\s*(.+)$/) ?? fail(kids[k], 'expected key: value');
          obj[c[1]] = scalar(c[2]);
        }
        list.push(obj);
      }
      root[m[1]] = list;
    } else {
      const obj: Record<string, unknown> = {};
      for (const k of kids) { const c = k.text.match(/^([\w-]+):\s*(.+)$/) ?? fail(k, 'expected key: value'); obj[c[1]] = scalar(c[2]); }
      root[m[1]] = obj;
    }
  }
  return root;
}

function stripComment(line: string): string {
  let q: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === q) q = null; } else if (c === '"' || c === "'") q = c;
    else if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i).trimEnd();
  }
  return line.trimEnd();
}

function splitTop(s: string): string[] {
  const parts: string[] = []; let q: string | null = null; let cur = '';
  for (const c of s) {
    if (q) { if (c === q) q = null; } else if (c === '"' || c === "'") q = c;
    else if (c === ',') { parts.push(cur); cur = ''; continue; }
    cur += c;
  }
  if (cur.trim()) parts.push(cur);
  return parts;
}

function flowMap(s: string, l: { n: number; raw: string }, fail: (l: { n: number; raw: string }, why: string) => never) {
  if (!s.endsWith('}')) fail(l, 'unclosed {');
  const obj: Record<string, unknown> = {};
  for (const part of splitTop(s.slice(1, -1))) {
    const m = part.trim().match(/^([\w-]+):\s*(.+)$/) ?? fail(l, `bad entry "${part.trim()}"`);
    obj[m[1]] = scalar(m[2]);
  }
  return obj;
}

function scalar(v: string): unknown {
  v = v.trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) return v.slice(1, -1);
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (/^-?\d+$/.test(v)) return Number(v);
  return v;
}
