import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { itUnless, sandboxed } from './helpers/skip.js';
import { checkCodeqlResults } from '../scripts/check-codeql-results.mjs';

itUnless(sandboxed)(
  'requires complete CodeQL evidence and rejects findings in any run',
  () => {
    const dir = mkdtempSync(join(tmpdir(), 'conversation-codeql-'));
    const check = () => checkCodeqlResults(dir, dir);
    const invocation = { executionSuccessful: true };
    const run = {
      tool: { driver: { name: 'CodeQL' } },
      invocations: [invocation],
      results: [],
    };
    const report = () =>
      writeFileSync(
        join(dir, 'report.sarif'),
        JSON.stringify({ version: '2.1.0', runs: [run, run] })
      );
    const log = (text) => writeFileSync(join(dir, 'interpret.log'), text);
    try {
      assert.throws(check, /No SARIF/);
      report();
      assert.throws(check, /No CodeQL interpreter logs/);
      log('[INFO] Results exported');
      assert.equal(check(), 1);
      log('[ERROR] Failed export');
      assert.throws(check, /interpreter error/);
      log('[INFO] Results exported');
      invocation.toolExecutionNotifications = [
        { message: { text: 'Incomplete extraction' } },
      ];
      report();
      assert.throws(check, /Incomplete extraction/);
      invocation.toolExecutionNotifications = [];
      run.results.push({
        ruleId: 'example',
        message: { text: 'Unresolved alert' },
      });
      report();
      assert.throws(check, /Unresolved alert/);
      run.results[0].baselineState = 'absent';
      report();
      assert.equal(check(), 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
);
