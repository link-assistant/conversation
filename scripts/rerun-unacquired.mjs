// Adapted from the JS template, with the Rust template's requirement for a
// positive runner-acquisition annotation. A cancelled job alone proves nothing.
import { readFileSync } from 'node:fs';
import { pathToFileURL, URLSearchParams } from 'node:url';
import { githubApi } from './github-api.mjs';

async function* pages(request, path, field) {
  for (let page = 1; ; page++) {
    const data = await request('GET', `${path}?per_page=100&page=${page}`);
    const items = field ? data[field] : data;
    if (!Array.isArray(items)) {
      throw new Error('Invalid GitHub response');
    }
    yield* items;
    if (items.length < 100) {
      return;
    }
  }
}

async function neverAcquired(request, repo, job) {
  if (job.runner_name || job.steps?.length) {
    return false;
  }
  const id = job.check_run_url?.match(/\/check-runs\/(\d+)$/)?.[1];
  if (!id) {
    return false;
  }
  for await (const annotation of pages(
    request,
    `${repo}/check-runs/${id}/annotations`
  )) {
    if (
      annotation.message?.includes('was not acquired by Runner of type hosted')
    ) {
      return true;
    }
  }
  return false;
}

async function onlyRunnerShortages(request, repo, path, run) {
  let retry = false;
  for await (const job of pages(
    request,
    `${path}/attempts/${run.run_attempt}/jobs`,
    'jobs'
  )) {
    if (['success', 'skipped', 'neutral'].includes(job.conclusion)) {
      continue;
    }
    // The dependent status gate fails when the matrix is incomplete.
    if (job.name === 'Pipeline Status' && job.conclusion === 'failure') {
      continue;
    }
    if (
      !['failure', 'cancelled'].includes(job.conclusion) ||
      !(await neverAcquired(request, repo, job))
    ) {
      return false;
    }
    retry = true;
  }
  return retry;
}

export async function recover(request, repository, run) {
  if (run.conclusion !== 'failure' || ![1, 2].includes(run.run_attempt)) {
    return false;
  }
  if (!run.head_branch || !run.workflow_id || !Number.isSafeInteger(run.id)) {
    return false;
  }
  const repo = `/repos/${repository}`;
  const path = `${repo}/actions/runs/${run.id}`;
  if (!(await onlyRunnerShortages(request, repo, path, run))) {
    return false;
  }
  const query = new URLSearchParams({
    branch: run.head_branch,
    event: run.event,
    per_page: '1',
  });
  const latest = await request(
    'GET',
    `${repo}/actions/workflows/${run.workflow_id}/runs?${query}`
  );
  const current = latest.workflow_runs[0];
  if (
    current?.id !== run.id ||
    current.status !== 'completed' ||
    current.run_attempt !== run.run_attempt
  ) {
    return false;
  }

  await request('POST', `${path}/rerun-failed-jobs`);
  return true;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const request = githubApi({
    token: process.env.GITHUB_TOKEN,
    apiUrl: process.env.GITHUB_API_URL,
  });
  const retried = await recover(
    request,
    process.env.GITHUB_REPOSITORY,
    event.workflow_run
  );
  console.log(
    retried
      ? 'Requested a new runner for unacquired jobs.'
      : 'No eligible jobs to retry.'
  );
}
