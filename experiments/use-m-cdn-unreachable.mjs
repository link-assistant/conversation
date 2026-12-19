#!/usr/bin/env node
// Run after npm ci to simulate an unavailable CDN without a network request.
import assert from 'node:assert/strict';
import {
  loadCommandStream,
  loadLinoArguments,
} from '../scripts/use-module.mjs';

globalThis.fetch = () => {
  throw new Error('CDN unavailable');
};
const { $ } = await loadCommandStream();
const { makeConfig } = await loadLinoArguments();
assert.equal(typeof makeConfig, 'function');
assert.equal((await $`echo offline`).stdout.trim(), 'offline');
console.log('Release dependencies work offline.');
