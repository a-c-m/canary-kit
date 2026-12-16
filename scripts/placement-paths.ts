import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, relative, resolve, sep } from 'node:path';

export function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== '' && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
}

export function artifactPath(dir: string, artifact: string): string {
  const root = resolve(dir, 'artifacts');
  const path = resolve(dir, artifact);
  if (isAbsolute(artifact) || !inside(root, path)) throw new Error('Artifact must be inside the artifacts directory.');
  const realRoot = realpathSync(root);
  if (!inside(realpathSync(dir), realRoot)) throw new Error('Artifacts directory resolves outside the private directory.');
  const realPath = realpathSync(path);
  if (!inside(realRoot, realPath) || !lstatSync(realPath).isFile()) throw new Error('Artifact must resolve to a regular file inside artifacts.');
  return realPath;
}

export function targetPath(input: string, createParents = false, homeDirectory = homedir()): string {
  const home = resolve(homeDirectory);
  const root = realpathSync(home);
  const expanded = input.startsWith('~/') ? resolve(home, input.slice(2)) : resolve(input);
  const base = inside(home, expanded) ? home : root;
  if (!inside(base, expanded)) throw new Error('Target must be a file under your home directory.');

  const parts = relative(base, expanded).split(sep);
  const filename = parts.pop()!;
  let parent = root;
  for (const part of parts) {
    const next = resolve(parent, part);
    if (createParents) {
      try { mkdirSync(next, { mode: 0o700 }); }
      catch (err) { if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err; }
    }
    try {
      parent = realpathSync(next);
      if ((parent !== root && !inside(root, parent)) || !lstatSync(parent).isDirectory()) {
        throw new Error('Target parent is not a directory inside your home.');
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      // An unresolved link is different from a parent that will be created.
      if (lstatSync(next, { throwIfNoEntry: false })) throw new Error('Target has a dangling parent symlink.');
      parent = next;
    }
  }
  return resolve(parent, filename);
}

export function sameFile(a: ReturnType<typeof lstatSync>, b: ReturnType<typeof lstatSync> | undefined) {
  return b?.isFile() && a.ino === b.ino && a.dev === b.dev;
}

export function writeDecoy(path: string, contents: Buffer): void {
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { writeFileSync(fd, contents); }
  catch (err) {
    if (sameFile(fstatSync(fd), lstatSync(path, { throwIfNoEntry: false }))) unlinkSync(path);
    throw err;
  } finally { closeSync(fd); }
}
