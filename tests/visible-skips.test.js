import { describe, it, expect } from 'test-anywhere';
import { readdirSync, readFileSync } from 'node:fs';
import { findConditionalRegistrations } from './helpers/conditional-registration.js';
import { itUnless, missingDenoPermissions } from './helpers/skip.js';

const lines = (...rows) => rows.join('\n');

describe('findConditionalRegistrations', () => {
  it('flags swapped registrars and skipped suites', () => {
    const source = lines(
      'const suite = canRun ? ' + 'describe : () => {};',
      'const suite = canRun ? () => {} : ' + 'describe;',
      'describe' + ".skip('fixture', () => {});"
    );
    expect(
      findConditionalRegistrations(source).map((finding) => finding.kind)
    ).toEqual(['swapped', 'swapped', 'swapped']);
  });

  it('flags tests registered inside an if block', () => {
    const source = lines(
      "describe('x', () => {",
      '  if (canRunBash) {',
      "    it('runs', () => {});",
      '  }',
      '});'
    );

    expect(findConditionalRegistrations(source)).toEqual([
      { line: 2, kind: 'wrapped', text: 'if (canRunBash) {' },
    ]);
  });

  it('flags a describe callback that returns before registering', () => {
    const source = lines(
      "describe('x', () => {",
      '  // Deno cannot spawn here.',
      "  if (typeof Deno !== 'undefined') {",
      '    return; // nothing below runs',
      '  }',
      "  it('runs', () => {});",
      '});'
    );

    expect(findConditionalRegistrations(source).map((f) => f.kind)).toEqual([
      'early-return',
    ]);
  });

  it('flags a test body that passes early on an environment check', () => {
    const source = lines(
      "it('spawns', () => {",
      '  if (readOnlyRuntime()) {',
      '    return;',
      '  }',
      '  expect(run()).toBe(0);',
      '});',
      "it('lists', () => {",
      "  if (process.platform === 'win32') return;",
      '});'
    );

    expect(findConditionalRegistrations(source).map((f) => f.line)).toEqual([
      2, 8,
    ]);
  });

  it('leaves early returns on data and helper functions alone', () => {
    const source = lines(
      'function parse(text) {',
      "  if (typeof Deno !== 'undefined') {",
      '    return;',
      '  }',
      '}',
      "it('reads', () => {",
      '  if (!match) {',
      '    return;',
      '  }',
      '});'
    );

    expect(findConditionalRegistrations(source)).toEqual([]);
  });
});

it('registers every test without silently passing or omitting unsupported fixtures', () => {
  const findings = readdirSync('tests')
    .filter((name) => name.endsWith('.test.js'))
    .flatMap((name) =>
      findConditionalRegistrations(readFileSync(`tests/${name}`, 'utf8')).map(
        (finding) => `${name}:${finding.line} ${finding.kind}`
      )
    );
  expect(findings).toEqual([]);
});

describe('skip helpers', () => {
  const fakeDeno = (granted) => ({
    permissions: {
      querySync: ({ name }) => ({
        state: granted.includes(name) ? 'granted' : 'prompt',
      }),
    },
  });

  it('lists the Deno permissions a run lacks', () => {
    expect(missingDenoPermissions(fakeDeno(['read', 'env']))).toEqual([
      'write',
      'run',
      'sys',
      'net',
      'ffi',
    ]);
    expect(
      missingDenoPermissions(
        fakeDeno(['read', 'write', 'run', 'env', 'sys', 'net', 'ffi'])
      )
    ).toEqual([]);
    expect(missingDenoPermissions(null)).toEqual([]);
  });

  it('returns the plain registrar when no reason applies', () => {
    expect(itUnless(null, false, undefined)).toBe(it);
  });

  it('returns a skipping registrar when a reason applies', () => {
    expect(itUnless(null, 'no shell')).not.toBe(it);
  });
});
