import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { artifactPath, targetPath } from '../../scripts/placement-paths.ts';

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
