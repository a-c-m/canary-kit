// Render household/HANDOVER.md from tokens.json + household.yaml using docs/handover-template.md.
// Refuses to write if the output would contain a manage_url, the ntfy topic or the email's local part.
// Usage: node scripts/handover.ts [--dir HOUSEHOLD_DIR] [--out FILE]
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { args, householdDir, loadHousehold, loadRegistry, repoRoot, today, type Token } from './lib.ts';

const opt = args({ dir: 'value', out: 'value' }, 'Usage: node scripts/handover.ts [--dir HOUSEHOLD_DIR] [--out FILE]');
const dir = householdDir(opt.dir);
const out = typeof opt.out === 'string' ? resolve(opt.out) : join(dir, 'HANDOVER.md');

const reg = loadRegistry(dir);
const hh = loadHousehold(dir);
if (!hh) { console.error(`household.yaml not found in ${dir}`); process.exit(1); }

const label: Record<string, string> = {
  'web': 'web link', 'dns': 'hidden web address', 'env-dns': 'fake database setting', 'aws-keys': 'fake cloud keys',
  'word': 'Word document', 'pdf': 'PDF document', 'excel': 'spreadsheet', 'windows-folder': 'folder',
  'sensitive-command': 'command', 'other': 'other',
};
const cloudName: Record<string, string> = { dropbox: 'Dropbox (all devices)', icloud: 'iCloud Drive (all devices)' };

// One row per placed file; tokens embedded in the same file are merged into its row.
const placed = reg.tokens.filter(t => t.status === 'placed');
const rows = new Map<string, { host: string; path: string; types: string[] }>();
for (const t of placed) {
  const ownerId = t.embedded_in ?? t.id;
  const owner = reg.tokens.find(x => x.id === ownerId) ?? t;
  const row = rows.get(ownerId) ?? { host: owner.cloud ? cloudName[owner.cloud] : owner.host, path: owner.path, types: [] };
  row.types.push(label[t.type] ?? t.type);
  rows.set(ownerId, row);
}

const selftests = reg.tokens.map((t: Token) => t.selftest?.match(/^passed:(\d{4}-\d{2}-\d{2})$/)?.[1]).filter(Boolean).sort();
const email = hh.alerts?.email ?? '';
const vars: Record<string, string> = {
  household: hh.household ?? 'this household',
  date: today(),
  email_domain: email.includes('@') ? email.split('@')[1] : 'your email provider',
  selftest_date: selftests.at(-1) ?? 'Not done yet. Ask whoever set this up to run one.',
};

const tpl = readFileSync(join(repoRoot, 'docs', 'handover-template.md'), 'utf8');
const cell = (s: string) => s.replace(/\|/g, '\\|');
let md = tpl.replace(/\{\{#tokens\}\}([\s\S]*?)\{\{\/tokens\}\}\n?/, (_, row: string) =>
  rows.size === 0 ? '| (nothing placed yet) | | |\n'
    : [...rows.values()].map(r => row
        .replace(/\{\{host\}\}/g, cell(r.host))
        .replace(/\{\{path\}\}/g, cell(r.path))
        .replace(/\{\{type\}\}/g, cell([...new Set(r.types)].join(' + ')))).join(''));
md = md.replace(/\{\{(\w+)\}\}/g, (m, k: string) => vars[k] ?? m);
const leftover = md.match(/\{\{[^}]*\}\}/g);
if (leftover) { console.error(`template has unknown placeholders: ${[...new Set(leftover)].join(', ')}`); process.exit(1); }

// Secret guard: never write manage URLs, the ntfy topic or the email local part.
const local = email.split('@')[0];
const leaks: string[] = [];
for (const t of reg.tokens) for (const u of [t.manage_url, t.retired_manage_url]) if (u && md.includes(u)) leaks.push(`manage_url of ${t.id}`);
if (hh.alerts?.ntfy_topic && md.includes(hh.alerts.ntfy_topic)) leaks.push('ntfy topic');
if (email && md.toLowerCase().includes(email.toLowerCase())) leaks.push('email address');
if (local.length >= 3 && new RegExp(`(^|[^\\w.])${local.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^\\w]|$)`, 'i').test(md)) leaks.push('email local part');
if (leaks.length) { console.error(`refusing to write ${out}: it would contain ${leaks.join(', ')}`); process.exit(1); }

writeFileSync(out, md);
console.log(`wrote ${out} (${rows.size} files listed, last self-test: ${selftests.at(-1) ?? 'none'})`);
