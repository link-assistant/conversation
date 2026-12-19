# CI audit for issue 9

## Scope and comparison

I compared the complete Git trees at `506ea9d` (435 files) and the three
link-foundation pipeline templates. For each path in the union, I compared
the blob IDs from `git ls-tree -r` and reviewed differences in workflows,
actions, hooks, scripts and their supporting manifests, locks and tests.
The automation columns count paths under `.github/`, `.husky/` and `scripts/`.
There were 62 such paths here before the changes.

| Pipeline template and revision                            | Files | Shared paths | Identical files | Automation paths | Shared automation | Identical automation |
| --------------------------------------------------------- | ----: | -----------: | --------------: | ---------------: | ----------------: | -------------------: |
| js-ai-driven-development-pipeline-template `ad2664ed`     |   578 |          392 |             271 |              106 |                59 |                   12 |
| rust-ai-driven-development-pipeline-template `73cf342a`   |   385 |           23 |               2 |               92 |                14 |                    0 |
| python-ai-driven-development-pipeline-template `d22a817e` |   355 |           17 |               2 |               62 |                11 |                    0 |

The JavaScript template provides the closest match for the release, example,
workflow lint, security and link jobs. The Rust template contributes the
CodeQL evidence checks and Cargo audit policy. Both Rust and Python require
positive evidence of runner shortages before a retry. The Python component
here is a standard library SQLite adapter in the crate. It gets syntax,
CodeQL and interoperability checks. There is no Python distribution, PyPI
publisher, standalone Rust desktop release or template generator to test.
The two npm locks and one Cargo lock are the complete install inputs for
their respective package managers. Deno also uses its own frozen lock.

## Findings and checks

| Original main run                           | Finding                                                                                                                                                                                          | Check in this branch                                                                                                                                                                                                                  |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Checks and release `50463295454`            | A CDN probe could time out or bypass the actual loader assertions. Lint filtered warnings on unchanged lines.                                                                                    | Install from the lock, forbid fetch in the integration test and fail lint on warnings. Keep the 30-second per-test cap.                                                                                                               |
| Example app `50463295409`                   | Git rejected ownership, the shell rejected Bash syntax and the drift check reported success. Duplicate installs, deprecated dependencies, cache collisions and Pages warnings obscured failures. | Exercise the pinned container tools on PRs. Verify Git status, desktop compatibility and Pages API retries. Use one cache writer per OS and lock.                                                                                     |
| Security `50463295389`                      | Moderate npm advisories and four open CodeQL alerts survived successful jobs. The Rust lock had no audit.                                                                                        | Require zero npm advisories, run Cargo audit with warnings denied, check install-script decisions, and inspect analysis output for all four languages. Keep OpenSSF project scores in the summary separately from version advisories. |
| Conversation interoperability `50463295416` | Cargo reported yanked dependencies and redundant metadata. OIDC failed even though a token published the crate.                                                                                  | Check locked builds, YAML and cross-language archives, package dry runs and credentials. Use the bootstrap token when configured. Without it, require trusted publishing. Cargo's explicit dry-run upload cancellation is expected.   |
| Broken Link Checker `50463295429`           | The HTML glob matched no eligible files. Hidden documentation included a stale Changesets link.                                                                                                  | Walk Markdown and HTML together, including hidden directories. Require a completed scan and report. Retry unanswered links and keep archive suggestions informational.                                                                |
| Workflows `50463295400`                     | The second zizmor pass ran offline. Job coverage alone could miss required checks that were skipped.                                                                                             | Authenticate both passes, validate every gate's dependencies, and fail if required jobs did not succeed. Test the writer queue policy separately because actionlint 1.7.12 lacks the queue key.                                       |

The operating rules follow the [hive-mind CI/CD guide](https://github.com/link-assistant/hive-mind/blob/main/docs/CI-CD-BEST-PRACTICES.md).
Scope incremental work to relevant paths, verify fresh merges, run fast checks
before the matrix and run the complete checks when ready and on main. Keep
the pre-commit hooks, changeset release process, credential preflight, secret
scan, native container jobs and time budgets. Queue main writers together.
Only superseded synchronization checks may cancel in progress. Recovery runs
from default-branch code, never checks out a triggering PR and allows at most
two retries with a matching hosted runner annotation and no real job failure.

## Reproduction

After `npm ci`, run the offline test on Node and Bun. Blocking fetch on the
old loader exposes the network dependency without waiting for an outage.
The preview fixtures simulate a failed Git status read and missing tools.

```sh
node --test tests/use-module-integration.test.js tests/container-jobs.test.js tests/preview-tools.test.js
bun test --timeout 30000 tests/use-module-integration.test.js
node --test tests/check-codeql-results.test.js tests/pipeline-status.test.js tests/rerun-unacquired.test.js
node scripts/check-status-gate-covers-all-jobs.mjs .github/workflows/*.yml
npm audit --package-lock-only --audit-level=low
npm audit --prefix examples/universal-app --package-lock-only --audit-level=low
cargo audit --file rust/Cargo.lock --deny warnings
```

Weekly scans check registry deprecations, advisories and live links that can
change independently of the commit. PRs exercise release and deployment
logic with dry runs and fixtures. Only the main branch can publish packages.
