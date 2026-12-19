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
