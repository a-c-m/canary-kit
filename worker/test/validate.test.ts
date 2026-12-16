import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildTemplate } from '../../scripts/wizard-lib.ts';
import { repoRoot } from '../../scripts/lib.ts';

test('validation permits intended decoy and fallback files and identifies leaked copies without echoing secrets', () => {
  const root = mkdtempSync(join(tmpdir(), 'canary-validation-'));
  try {
    for (const dir of ['scripts', 'schema', 'private/artifacts']) mkdirSync(join(root, dir), { recursive: true });
    for (const name of ['validate', 'lib', 'names', 'wizard-lib', 'worker-config', 'placement-paths']) {
      copyFileSync(join(repoRoot, 'scripts', name + '.ts'), join(root, 'scripts', name + '.ts'));
    }
    copyFileSync(join(repoRoot, 'schema', 'tokens.schema.json'), join(root, 'schema', 'tokens.schema.json'));
    const fallback = 'https://tokens.example.com/backup-fixture';
    const fixture = buildTemplate({ zone: 'example.com', email: 'you@example.com', os: 'linux', device: 'example', fallbackUrl: fallback });
    const cfg = join(root, 'private', 'custom-worker.json');
    writeFileSync(cfg, JSON.stringify(fixture.worker));
    writeFileSync(join(root, 'private', 'household.yaml'), fixture.household);
    writeFileSync(join(root, 'private', 'tokens.json'), JSON.stringify(fixture.tokens));
    for (const artifact of fixture.artifacts) writeFileSync(join(root, 'private', 'artifacts', artifact.name), artifact.text);

    const validate = () => spawnSync(process.execPath, [join(root, 'scripts', 'validate.ts'), '--dir', join(root, 'private'), '--config', cfg], { encoding: 'utf8' });
    const clean = validate();
    assert.equal(clean.status, 0, clean.stdout || clean.stderr);

    const token = ['tk_', 'a'.repeat(29)].join('');
    const alias = fixture.tokens.tokens[0].alias;
    writeFileSync(join(root, 'private', 'unexpected.txt'), [alias, fallback, token].join('\n'));
    const leaked = validate();
    assert.equal(leaked.status, 1, leaked.stdout || leaked.stderr);
    for (const label of ['a decoy URL', 'a fallback URL', 'an access token']) {
      assert.match(leaked.stdout, new RegExp('unexpected.txt: contains ' + label));
    }
    for (const secret of [alias, fallback, token]) assert.ok(!leaked.stdout.includes(secret));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
