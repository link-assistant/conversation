import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { parse } from 'yaml';
import { it } from 'test-anywhere';

const read = (file) => readFileSync(file, 'utf8');
const release = parse(read('.github/workflows/release.yml'));
it('assigns the root devEngines npm cache only to successful default branch Node tests', () => {
  assert.equal(
    JSON.parse(read('package.json')).devEngines.packageManager.name,
    'npm'
  );
  const writers = [];
  for (const [job, { steps = [] }] of Object.entries(release.jobs)) {
    for (const step of steps) {
      if (step.uses?.startsWith('actions/setup-node')) {
        assert.equal(step.with['package-manager-cache'], false);
      }
      if (step.uses?.startsWith('actions/cache/save')) {
        writers.push(job);
      }
      if (step.run?.endsWith('npm ci')) {
        assert.ok(steps.some((s) => s.id === 'root-cache'));
      }
    }
  }
  assert.deepEqual(writers, ['test']);
  const save = release.jobs.test.steps.at(-1);
  for (const guard of [
    "github.event_name == 'push'",
    'github.event.repository.default_branch',
    "matrix.runtime == 'node'",
    "outputs.hit != 'true'",
  ]) {
    assert.ok(save.if.includes(guard));
  }
  const cache = read('.github/actions/root-cache/action.yml');
  for (const key of [
    'npm config get cache',
    'runner.os',
    'runner.arch',
    "hashFiles('package-lock.json')",
  ]) {
    assert.ok(cache.includes(key));
  }
});
it('has just one example npm cache writer per OS', () => {
  const { jobs } = parse(read('.github/workflows/example-app.yml'));
  const writers = {};
  for (const [name, job] of Object.entries(jobs)) {
    for (const step of job.steps) {
      if (!step.uses?.startsWith('actions/setup-node')) {
        continue;
      }
      assert.equal(step.with['package-manager-cache'], false);
      if (step.with.cache) {
        writers[name] = step.with.cache;
      }
    }
  }
  assert.deepEqual(writers, {
    'web-build': 'npm',
    'desktop-package': "${{ runner.os != 'Linux' && 'npm' || '' }}",
  });
});
