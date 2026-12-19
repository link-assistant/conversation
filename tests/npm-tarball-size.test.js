import assert from 'node:assert/strict';
import { describe, it } from 'test-anywhere';
import {
  validatePackReport,
  checkNpmTarballSize,
  MAX_TARBALL_BYTES,
  reportNpmTarballSizeError,
} from '../scripts/check-npm-tarball-size.mjs';
import {
  isNonRetryableFailure,
  buildPublishFailureGuidance,
} from '../scripts/publish-failure-classifier.mjs';
import { publishWithRetry } from '../scripts/publish-retry.mjs';
const pack = (size = 1) => [
  {
    name: 'fixture',
    size,
    files: [
      { path: 'small.js', size: 1 },
      { path: 'binary', size: 200 },
    ],
  },
];
describe('npm tarball size and permanent failures', () => {
  it('accepts the boundary and reports compressed size and largest unpacked files', () => {
    validatePackReport(pack(MAX_TARBALL_BYTES));
    assert.throws(
      () => validatePackReport(pack(MAX_TARBALL_BYTES + 1)),
      /Largest files: "binary" \(200 bytes unpacked\), "small.js"/
    );
  });
  it('accepts an npm 12 name-keyed report and rejects oversize files in it', () => {
    const [report] = pack(MAX_TARBALL_BYTES);
    assert.deepEqual(validatePackReport({ example: report }), [report]);
    assert.throws(
      () =>
        validatePackReport({
          example: { ...report, size: MAX_TARBALL_BYTES + 1 },
        }),
      /exceeds budget/
    );
  });
  for (const report of [
    null,
    [],
    [{}],
    pack(-1),
    pack(NaN),
    [{ ...pack()[0], files: [] }],
  ]) {
    it(`rejects missing or invalid npm evidence ${JSON.stringify(report)}`, () =>
      assert.throws(() => validatePackReport(report)));
  }
  it('uses npm dry-run without creating a tarball and honors package cwd', () => {
    checkNpmTarballSize({
      cwd: 'js',
      run: (command, args, options) => {
        assert.equal(command, 'npm');
        assert.deepEqual(args, ['pack', '--dry-run', '--json']);
        assert.equal(options.cwd, 'js');
        return JSON.stringify(pack());
      },
    });
  });
  for (const output of [
    'E413: 413 Payload Too Large',
    'npm error 413',
    'payload too large',
  ]) {
    it(`does not retry ${output} and gives size guidance`, async () => {
      assert.ok(isNonRetryableFailure(output));
      assert.match(
        buildPublishFailureGuidance('fixture', output),
        /tarball grew/
      );
      let calls = 0;
      const result = await publishWithRetry({
        publish: async () => {
          calls++;
          const error = new Error(output);
          error.nonRetryable = isNonRetryableFailure(output);
          return { success: false, error, output };
        },
        verify: async () => false,
        sleepFn: async () => {},
        log: () => {},
      });
      assert.equal(calls, 1);
      assert.equal(result.success, false);
    });
  }
  it('fails malformed npm output and emits a single escaped annotation', () => {
    assert.throws(() => checkNpmTarballSize({ run: () => 'not JSON' }));
    const lines = [];
    reportNpmTarballSizeError(
      new Error('oversize\n::error::forged\r100%'),
      (line) => lines.push(line)
    );
    assert.deepEqual(lines, [
      '::error title=npm tarball size gate::oversize%0A::error::forged%0D100%25',
    ]);
    assert.throws(
      () => validatePackReport([...pack(), ...pack(MAX_TARBALL_BYTES + 1)]),
      /Largest files/
    );
  });
  it('keeps authentication guidance separate', () =>
    assert.match(
      buildPublishFailureGuidance('fixture', 'E401'),
      /AUTHENTICATION/
    ));
});
