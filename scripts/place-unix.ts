import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, relative, sep } from 'node:path';
import { args, hostKey, householdDir, loadRegistry, osKinds, thisHost } from './lib.ts';
import { artifactPath, inside, targetPath } from './placement-paths.ts';

const opt = args({ 'dry-run': 'bool', remove: 'bool', host: 'value', dir: 'value', id: 'value' },
  'Usage: scripts/place-unix.sh [--dry-run] [--remove] [--host NAME] [--dir DIR] [--id ID]');
const dir = householdDir(opt.dir);
const host = hostKey(typeof opt.host === 'string' ? opt.host : thisHost());
const os = osKinds();
if (process.platform !== 'darwin' && process.platform !== 'linux') throw new Error('Unix placement needs macOS or Linux.');
const tokens = loadRegistry(dir).tokens.filter(t => hostKey(t.host) === host && os.includes(t.os) && (!opt.id || opt.id === t.id));
if (!tokens.length) {
  console.error(`No matching tokens for this host and OS. Check the registry or pass --host NAME.`);
  process.exit(1);
}

function readRegular(file: string): Buffer {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) throw new Error('Expected a regular file.');
    return readFileSync(fd);
  } finally { closeSync(fd); }
}

function sameFile(a: ReturnType<typeof lstatSync>, b: ReturnType<typeof lstatSync> | undefined) {
  return b?.isFile() && a.ino === b.ino && a.dev === b.dev;
}

let placed = 0, ok = 0, skipped = 0, removed = 0, errors = 0;
for (const token of tokens) {
  const { id, path, artifact, status, embedded_in, cloud } = token;
  try {
    if (embedded_in) { console.log(`INSIDE  ${id} (stored in the parent decoy)`); continue; }
    if (!opt.remove && status !== 'minted' && status !== 'placed') { console.log(`SKIP    ${id} (status=${status})`); skipped++; continue; }
    const target = targetPath(path);
    const existing = lstatSync(target, { throwIfNoEntry: false });
    if (opt.remove && !existing) { console.log(`ABSENT  ${id} ${target}`); continue; }
    if (!artifact) { console.log(`SKIP    ${id} (no artifact)`); skipped++; continue; }
    const contents = readRegular(artifactPath(dir, artifact));
    if (existing) {
      const equal = existing.isFile() && contents.equals(readRegular(target));
      if (!opt.remove) {
        if (equal) { console.log(`OK      ${id} ${target} (already placed)`); ok++; }
        else { console.log(`EXISTS  ${id} ${target} (left alone)`); skipped++; }
        continue;
      }
      if (!equal) { console.log(`KEPT    ${id} ${target} (differs from the decoy)`); continue; }
      if (opt['dry-run']) console.log(`WOULD REMOVE ${id} ${target}`);
      else {
        if (targetPath(path) !== target || !sameFile(existing, lstatSync(target, { throwIfNoEntry: false }))) {
          throw new Error('Target changed before removal.');
        }
        unlinkSync(target);
        console.log(`REMOVED ${id} ${target}`);
        const parent = dirname(target);
        const home = homedir();
        if (!cloud && inside(home, parent) && relative(home, parent).includes(sep)) {
          try { rmdirSync(parent); } catch { /* Only tidy empty nested directories. */ }
        }
      }
      removed++;
      continue;
    }
    if (opt['dry-run']) console.log(`WOULD PLACE ${id} -> ${target}`);
    else {
      if (targetPath(path, true) !== target) throw new Error('Target parent changed before placement.');
      const fd = openSync(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      try { writeFileSync(fd, contents); }
      catch (err) {
        if (sameFile(fstatSync(fd), lstatSync(target, { throwIfNoEntry: false }))) unlinkSync(target);
        throw err;
      } finally { closeSync(fd); }
      console.log(`PLACED  ${id} -> ${target}`);
    }
    placed++;
  } catch (err) {
    console.error(`ERROR   ${id}: ${(err as Error).message}`);
    errors++;
  }
}
console.log(opt.remove ? `removed=${removed} errors=${errors} dry_run=${Number(!!opt['dry-run'])}`
  : `placed=${placed} already_ok=${ok} skipped=${skipped} errors=${errors} dry_run=${Number(!!opt['dry-run'])}`);
process.exitCode = errors ? 1 : 0;
