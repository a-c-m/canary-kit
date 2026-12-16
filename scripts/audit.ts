// Read-only audit: compare tokens.json with the decoys on THIS machine and flag due rotations.
// Reads file bytes only (hashing never opens a decoy in an app, so it cannot fire a token).
// Exit 1 if anything needs attention.
// Usage: node scripts/audit.ts [--dir HOUSEHOLD_DIR] [--host NAME]
import { existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { args, expandPath, hostKey, householdDir, loadRegistry, osKinds, sha256, thisHost, today, type Token } from './lib.ts';

const opt = args({ dir: 'value', host: 'value' }, 'Usage: node scripts/audit.ts [--dir HOUSEHOLD_DIR] [--host NAME]');
const dir = householdDir(opt.dir);
const host = typeof opt.host === 'string' ? opt.host : thisHost();
const reg = loadRegistry(dir);
const kinds = osKinds();
const now = today();
const soon = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);

const mine = reg.tokens.filter(t => hostKey(t.host) === hostKey(host) && kinds.includes(t.os));
if (mine.length === 0) {
  console.error(`No tokens in the registry for host '${hostKey(host)}' (os=${kinds.join('/') || process.platform}).`);
  console.error(`Hosts in the registry: ${[...new Set(reg.tokens.map(t => t.host))].join(', ')}. Use --host NAME if needed.`);
  process.exit(1);
}

type Line = { id: string; state: string; detail: string; problem: boolean };
const lines: Line[] = [];
const add = (t: Token, state: string, detail: string, problem: boolean) => lines.push({ id: t.id, state, detail, problem });

/** Compare the decoy on disk with its artifact. */
function onDisk(t: Token): 'match' | 'missing' | 'changed' | 'no-artifact' | 'manual' {
  if (t.post === 'reg-import') return 'manual';
  const target = expandPath(t.path);
  const file = t.post === 'folder-token' ? join(target, 'desktop.ini') : target;
  if (!existsSync(file)) return 'missing';
  const src = t.artifact ? resolve(dir, t.artifact) : '';
  if (!src || !existsSync(src)) return 'no-artifact';
  return statSync(file).isFile() && sha256(file) === sha256(src) ? 'match' : 'changed';
}

for (const t of mine) {
  if (t.embedded_in) { add(t, 'INSIDE', `text lives in ${t.embedded_in}'s file`, false); }
  else {
    const where = expandPath(t.path);
    const d = onDisk(t);
    switch (t.status) {
      case 'placed':
        if (d === 'match') add(t, 'OK', where, false);
        else if (d === 'missing') add(t, 'MISSING', `${where} (registry says placed)`, true);
        else if (d === 'changed') add(t, 'CHANGED', `${where} differs from the decoy`, true);
        else if (d === 'no-artifact') add(t, 'NO-ARTIFACT', `cannot compare; ${t.artifact ?? 'no artifact'} missing`, true);
        else add(t, 'CHECK', 'registry token: check by hand (regedit)', false);
        break;
      case 'minted':
        if (d === 'match') add(t, 'STALE', `${where} is placed but registry says minted; set status: placed`, true);
        else add(t, 'NOT-PLACED', `${where} (minted, run the placement script)`, d === 'changed');
        break;
      case 'retired':
        if (d === 'match') add(t, 'LEFTOVER', `${where} is retired but still on disk; run --remove`, true);
        else add(t, 'RETIRED', where, false);
        break;
      default:
        add(t, 'PLANNED', `${where} (not minted yet)`, false);
    }
  }
  if (t.status === 'placed' || t.status === 'minted') {
    if (t.rotate_by && t.rotate_by < now) add(t, 'ROTATE', `overdue since ${t.rotate_by}`, true);
    else if (t.rotate_by && t.rotate_by <= soon) add(t, 'ROTATE-SOON', `due ${t.rotate_by}`, false);
  }
}
if (!mine.some(t => t.selftest?.startsWith('passed:'))) lines.push({ id: '-', state: 'NO-SELFTEST', detail: 'no passed self-test recorded for this host', problem: false });

for (const l of lines) console.log(`${l.state.padEnd(11)} ${l.id} ${l.detail}`);
const problems = lines.filter(l => l.problem).length;
console.log('---');
console.log(`host=${hostKey(host)} tokens=${mine.length} problems=${problems}`);
process.exit(problems ? 1 : 0);
