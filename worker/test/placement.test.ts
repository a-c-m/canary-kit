import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { artifactPath, targetPath, writeDecoy } from '../../scripts/placement-paths.ts';

test('placement resolves internal parents and rejects symlinks out of home and artifacts', () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'canary-placement-')));
  try {
    const home = join(base, 'home');
    const outside = join(base, 'outside');
    const privateDir = join(base, 'private');
    mkdirSync(join(home, 'internal'), { recursive: true });
    mkdirSync(outside);
    mkdirSync(join(privateDir, 'artifacts'), { recursive: true });
    symlinkSync(outside, join(home, 'escape'), 'dir');
    symlinkSync(join(home, 'internal'), join(home, 'allowed'), 'dir');
    const outsideFile = join(outside, 'example.txt');
    writeFileSync(outsideFile, 'fixture');
    writeFileSync(join(privateDir, 'artifacts', 'example.txt'), 'fixture');
    symlinkSync(outsideFile, join(privateDir, 'artifacts', 'escape.txt'));
    assert.equal(targetPath('~/allowed/example.txt', false, home), join(home, 'internal', 'example.txt'));
    assert.throws(() => targetPath('~/escape/example.txt', false, home), /inside your home/);
    assert.throws(() => targetPath(outsideFile, false, home), /under your home/);
    assert.equal(artifactPath(privateDir, 'artifacts/example.txt'), join(privateDir, 'artifacts', 'example.txt'));
    assert.throws(() => artifactPath(privateDir, 'artifacts/escape.txt'), /inside artifacts/);
    assert.throws(() => artifactPath(privateDir, '../outside/example.txt'), /inside the artifacts/);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('Unix decoys are private from creation and cannot clobber files or links', () => {
  const base = mkdtempSync(join(tmpdir(), 'canary-placement-'));
  try {
    const file = join(base, 'example.txt');
    const link = join(base, 'link.txt');
    writeDecoy(file, Buffer.from('first'));
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.throws(() => writeDecoy(file, Buffer.from('second')), { code: 'EEXIST' });
    symlinkSync(file, link);
    assert.throws(() => writeDecoy(link, Buffer.from('second')), { code: 'EEXIST' });
    assert.equal(readFileSync(file, 'utf8'), 'first');
  } finally { rmSync(base, { recursive: true, force: true }); }
});
