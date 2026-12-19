import { checkDeprecatedPackages } from '../scripts/check-deprecated-packages.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'test-anywhere';

const roots = ['.', 'examples/universal-app'];

describe('CI audit regressions', () => {
  for (const root of roots) {
    it(`records a decision for every dependency install script in ${root}`, () => {
      const manifest = JSON.parse(readFileSync(`${root}/package.json`, 'utf8'));
      const lock = JSON.parse(
        readFileSync(`${root}/package-lock.json`, 'utf8')
      );
      for (const [path, dependency] of Object.entries(lock.packages)) {
        assert.ok(!dependency.deprecated, path);
        if (!path || !dependency.hasInstallScript) {
          continue;
        }
        const name = path.split('node_modules/').at(-1);
        const policy = manifest.allowScripts || {};
        assert.ok(
          policy[name] === false ||
            policy[`${name}@${dependency.version}`] === true,
          `${root}: review and pin ${name}@${dependency.version}`
        );
      }
    });
  }

  it('records Deno decisions separately from npm install-script decisions', () => {
    const { allowScripts } = JSON.parse(readFileSync('deno.json', 'utf8'));
    const { packages } = JSON.parse(readFileSync('package-lock.json', 'utf8'));
    const npmPolicy = JSON.parse(
      readFileSync('package.json', 'utf8')
    ).allowScripts;
    for (const [path, dependency] of Object.entries(packages)) {
      if (!dependency.hasInstallScript) {
        continue;
      }
      const name = path.split('node_modules/').at(-1);
      const decision = npmPolicy[name] === false ? 'deny' : 'allow';
      assert.ok(
        allowScripts?.[decision]?.includes(`npm:${name}@${dependency.version}`),
        `Deno must independently ${decision} ${name}@${dependency.version}`
      );
    }
  });
});

it('checks new registry deprecations, deduplicates versions and rejects mismatched evidence', async () => {
  const lock = {
    packages: {
      'node_modules/tool': { version: '1.0.0' },
      'node_modules/other/node_modules/tool': { version: '1.0.0' },
      'node_modules/local': { link: true },
      'node_modules/other': { version: '2.0.0' },
    },
  };
  const result = await checkDeprecatedPackages(lock, async () => ({
    ok: true,
    json: async () => ({
      name: 'tool',
      version: '1.0.0',
      deprecated: 'use v2',
    }),
  }));
  assert.equal(result.checked, 2);
  assert.deepEqual(result.deprecated, ['tool@1.0.0: use v2']);
  assert.match(
    result.errors[0],
    /other@2.0.0: registry returned an unexpected/
  );
});
