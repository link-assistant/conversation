# Desktop dependency compatibility

Use Node.js 24 for CI packaging. The example pins ASAR 4.3.1 for the ESM
import in app-builder-lib and the CommonJS consumer in electron-winstaller.
Run `node scripts/check-desktop-compat.mjs` from the repository root after
installing the example to check packed and unpacked bytes and temporary files.

Only temp 0.9.4 receives the local rimraf adapter. It passes literal paths and
a retry count. The adapter uses Node's recursive removal APIs and rejects
unsupported options. Run `node --test tests/temp-cleanup.test.js` for the
callback, sync, missing path and symlink cases. Remove each override when its
consumer supports a maintained dependency directly.
