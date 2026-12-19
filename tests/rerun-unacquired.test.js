import { it } from 'test-anywhere';
import assert from 'node:assert/strict';
import { recover } from '../scripts/rerun-unacquired.mjs';

const run = {
  id: 8,
  run_attempt: 1,
  workflow_id: 2,
  status: 'completed',
  conclusion: 'failure',
  head_branch: 'a/b',
  event: 'pull_request',
};
const stalled = {
  conclusion: 'cancelled',
  check_run_url: 'https://api.github.com/repos/a/b/check-runs/6',
  steps: [],
};
const gate = { name: 'Pipeline Status', conclusion: 'failure' };
const message =
  'The job was not acquired by Runner of type hosted even after multiple attempts';

async function check({
  jobs = [stalled, gate],
  annotation = message,
  current = run,
  event = run,
  expected = false,
} = {}) {
  const writes = [];
  const request = async (method, path) => {
    if (method === 'POST') {
      return writes.push(path);
    }
    if (path.endsWith('/jobs?per_page=100&page=1')) {
      return { jobs: Array(100).fill({ conclusion: 'success' }) };
    }
    if (path.endsWith('/jobs?per_page=100&page=2')) {
      return { jobs };
    }
    if (path.endsWith('/check-runs/6/annotations?per_page=100&page=1')) {
      return [{ message: annotation }];
    }
    assert.equal(
      path,
      '/repos/a/b/actions/workflows/2/runs?branch=a%2Fb&event=pull_request&per_page=1'
    );
    return { workflow_runs: [current] };
  };
  assert.equal(await recover(request, 'a/b', event), expected);
  assert.deepEqual(
    writes,
    expected ? ['/repos/a/b/actions/runs/8/rerun-failed-jobs'] : []
  );
}

it('retries only confirmed hosted runner shortages across all job pages', async () => {
  await check({ expected: true });
  await check({ annotation: 'cancelled by user' });
  await check({ jobs: [gate] });
  await check({ jobs: [stalled, { conclusion: 'failure', steps: [{}] }] });
  await check({ jobs: [{ ...stalled, runner_name: 'runner' }] });
});
it('leaves superseded, already running and exhausted attempts alone', async () => {
  await check({ current: { ...run, id: 9 } });
  await check({ current: { ...run, status: 'in_progress' } });
  await check({ current: { ...run, run_attempt: 2 } });
  await check({ event: { ...run, run_attempt: 3 } });
});
